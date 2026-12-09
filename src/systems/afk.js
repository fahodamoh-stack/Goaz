'use strict';

const { EmbedBuilder } = require('discord.js');
const { warn } = require('../utils/errors');
const { resolveEmojiText } = require('../utils/emoji');

const COLOR = 0x2b2d31;

const keyOf = (guildId, userId) => `afk.${guildId}.${userId}`;

function getAfk(app, guildId, userId) {
  return app.store.getPath(keyOf(guildId, userId)) || null;
}

function setAfk(app, guildId, userId, reason) {
  // One AFK session per person: re-issuing "afk" only updates the reason and
  // keeps the original start time, mention count and queued messages.
  const existing = getAfk(app, guildId, userId);
  if (existing) {
    if (reason) existing.reason = reason;
    if (!Array.isArray(existing.queue)) existing.queue = [];
    app.store.setPath(keyOf(guildId, userId), existing);
    return existing;
  }
  const rec = { reason: reason || '', since: Date.now(), mentions: 0, queue: [] };
  app.store.setPath(keyOf(guildId, userId), rec);
  return rec;
}

function snippetOf(message) {
  const text = String(message.content || '').replace(/\s+/g, ' ').trim();
  if (text) return text.length > 80 ? `${text.slice(0, 79)}…` : text;
  return message.attachments?.size ? '(attachment)' : '—';
}

function clearAfk(app, guildId, userId) {
  const rec = getAfk(app, guildId, userId);
  if (!rec) return null;
  if (typeof app.store.deletePath === 'function') app.store.deletePath(keyOf(guildId, userId));
  else app.store.setPath(keyOf(guildId, userId), undefined);
  return rec;
}

function formatAfkDuration(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m ${sec}s`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function afkEmbed(title, description) {
  return new EmbedBuilder().setColor(COLOR).setTitle(title).setDescription(description);
}

async function safeSend(message, embed) {
  try {
    await message.channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (err) {
    warn('afk', 'could not send afk embed', err);
  }
}

function parseAfkCommand(content) {
  const m = /^\.?afk(?:\s+([\s\S]+))?$/i.exec(String(content || '').trim());
  if (!m) return null;
  return { reason: (m[1] || '').trim() };
}

// "afk <reason>" (or ".afk <reason>"): mark the author AFK. Returns true when handled.
async function handleAfkSet(app, message) {
  const parsed = parseAfkCommand(message.content);
  if (!parsed) return false;
  const rec = setAfk(app, message.guild.id, message.author.id, parsed.reason);
  const name = message.member?.displayName || message.author.username || 'User';
  const ghost = await resolveEmojiText(message.client || app.client, app.config.emojis?.ghostBunny, message.guild);
  await safeSend(message, afkEmbed(`${ghost ? `${ghost} ` : ''}${name} is AFK`, rec.reason || 'AFK'));
  return true;
}

// First message after being AFK: clear the record, welcome them back with the
// duration, and replay who messaged them (sender, channel, time, snippet) while away.
async function checkWelcomeBack(app, message) {
  const rec = getAfk(app, message.guild.id, message.author.id);
  if (!rec) return false;
  clearAfk(app, message.guild.id, message.author.id);
  let description = `You were AFK for ${formatAfkDuration(Date.now() - rec.since)}.`;
  const queue = Array.isArray(rec.queue) ? rec.queue : [];
  if (queue.length) {
    const shown = queue.slice(-10);
    const lines = shown.map((entry) => `• **${entry.fromName}** in <#${entry.channelId}> <t:${Math.floor(entry.at / 1000)}:R> — ${entry.content}`);
    let section = `\n\n**While you were away (${queue.length} message${queue.length === 1 ? '' : 's'}):**\n${lines.join('\n')}`;
    if (queue.length > shown.length) section += `\n… and ${queue.length - shown.length} more`;
    description += section;
  }
  const bunny = await resolveEmojiText(message.client || app.client, app.config.emojis?.bunnyHappy, message.guild);
  await safeSend(message, afkEmbed(bunny ? `${bunny} Welcome back!` : 'Welcome back!', description));
  return true;
}

function mentionedUserIds(message) {
  const ids = new Set();
  const add = (id) => { if (id && String(id) !== message.author.id) ids.add(String(id)); };
  for (const m of String(message.content || '').matchAll(/<@!?(\d{15,25})>/g)) add(m[1]);
  for (const coll of [message.mentions?.users, message.mentions?.members]) {
    try { for (const [id] of coll || []) add(id); } catch (_) { /* partially built mentions */ }
  }
  return ids;
}

function displayNameOf(message, userId) {
  try {
    const mem = message.guild?.members?.cache?.get?.(userId);
    if (mem?.displayName) return mem.displayName;
    const user = message.client?.users?.cache?.get?.(userId);
    if (user?.username) return user.username;
  } catch (_) { /* fall through */ }
  return userId;
}

// Notify once per AFK person mentioned or replied to in this message, counting every mention.
async function notifyAfkMentions(app, message) {
  const guildId = message.guild.id;
  const targets = mentionedUserIds(message);

  try {
    const refId = message.reference?.messageId;
    if (refId && message.channel?.messages?.fetch) {
      const replied = await message.channel.messages.fetch(refId).catch(() => null);
      const rid = replied?.author?.id;
      if (rid && rid !== message.author.id) targets.add(String(rid));
    }
  } catch (_) { /* reply target is best-effort */ }

  for (const userId of targets) {
    const rec = getAfk(app, guildId, userId);
    if (!rec) continue;
    rec.mentions = (Number(rec.mentions) || 0) + 1;
    if (!Array.isArray(rec.queue)) rec.queue = [];
    rec.queue.push({
      fromId: message.author.id,
      fromName: message.member?.displayName || message.author.username || message.author.id,
      channelId: message.channelId || message.channel?.id,
      content: snippetOf(message),
      at: Date.now(),
    });
    if (rec.queue.length > 50) rec.queue = rec.queue.slice(-50);
    app.store.setPath(keyOf(guildId, userId), rec);
    const times = `mentioned ${rec.mentions} time${rec.mentions === 1 ? '' : 's'}`;
    const ghost = await resolveEmojiText(message.client || app.client, app.config.emojis?.ghostBunny, message.guild);
    await safeSend(message, afkEmbed(`${ghost ? `${ghost} ` : ''}${displayNameOf(message, userId)} is AFK`, `${rec.reason || 'AFK'} · ${times}`));
  }
}

module.exports = {
  handleAfkSet,
  checkWelcomeBack,
  notifyAfkMentions,
  getAfk,
  setAfk,
  clearAfk,
  formatAfkDuration,
  parseAfkCommand,
};
