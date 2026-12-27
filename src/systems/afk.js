'use strict';

const { EmbedBuilder } = require('discord.js');
const { warn } = require('../utils/errors');
const { resolveEmojiText } = require('../utils/emoji');
const { resultEmbed, success } = require('../utils/reply');
const { parseMessage } = require('../commands');

// Gold accent — the AFK replies carry the same look as the bot's other cards.
const COLOR = 0xf0b232;

const keyOf = (guildId, userId) => `afk.${guildId}.${userId}`;

// Standalone "afk" anywhere in a message (never inside a word, URL path or id).
const AFK_WORD = /(?<![a-z0-9/_-])\.?afk(?![a-z0-9/_-])/i;
const AFK_WORD_G = /(?<![a-z0-9/_-])\.?afk(?![a-z0-9/_-])/gi;

function getAfk(app, guildId, userId) {
  return app.store.getPath(keyOf(guildId, userId)) || null;
}

function setAfk(app, guildId, userId, reason, channelId) {
  // One AFK session per person: re-issuing "afk" only updates the reason and
  // keeps the original start time, mention count and queued messages.
  const existing = getAfk(app, guildId, userId);
  if (existing) {
    if (reason) existing.reason = reason;
    if (channelId) existing.channelId = channelId;
    if (!Array.isArray(existing.queue)) existing.queue = [];
    app.store.setPath(keyOf(guildId, userId), existing);
    return existing;
  }
  const rec = { reason: reason || '', since: Date.now(), mentions: 0, queue: [], channelId: channelId || '' };
  app.store.setPath(keyOf(guildId, userId), rec);
  return rec;
}

function snippetOf(message) {
  const text = String(message.content || '')
    .replace(/\s+/g, ' ')
    .trim();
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

// Leading form only: "afk", "afk <reason>", ".afk <reason>".
function parseAfkCommand(content) {
  const m = /^\.?afk(?:\s+([\s\S]+))?$/i.exec(String(content || '').trim());
  if (!m) return null;
  return { reason: (m[1] || '').trim() };
}

// Full matcher used by the message flow: the leading form, plus "انا afk شوية"
// (afk anywhere in a plain chat message). Command text — prefixed or a known
// command word — never triggers the mid-message scan.
function parseAfkFor(app, content) {
  let text = String(content || '').trim();
  if (!text) return null;
  const prefix = app?.settings?.prefix;
  if (prefix && text.startsWith(prefix)) text = text.slice(prefix.length).trimStart();

  const lead = parseAfkCommand(text);
  if (lead) return lead;

  // Fast path: "afk" anywhere is required for the mid-message scan, so skip
  // the command parsing for the common (no-afk) messages.
  const cleaned = text.replace(/^<@!?\d{15,25}>\s*/, '');
  if (!AFK_WORD.test(cleaned)) return null;

  let parsed;
  try {
    parsed = parseMessage(app, String(content || '').trim(), app.registry);
  } catch {
    parsed = null;
  }
  if (parsed && (parsed.command || parsed.prefixed)) return null;
  const reason = cleaned
    .replace(AFK_WORD_G, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[,،.!?;:*\-–—]+|[,،.!?;:*\-–—]+$/g, '')
    .trim();
  return { reason };
}

// "afk <reason>" (or ".afk <reason>" / "انا afk"): mark the author AFK with the
// big gold mission card + the success reaction, like every other command.
async function handleAfkSet(app, message) {
  const parsed = parseAfkFor(app, message.content);
  if (!parsed) return false;
  const rec = setAfk(app, message.guild.id, message.author.id, parsed.reason, message.channelId || message.channel?.id);
  const name = message.member?.displayName || message.author.username || 'User';
  const text = rec.reason ? `**${name}** is AFK — ${rec.reason}` : `**${name}** is AFK`;
  await safeSend(message, resultEmbed(message, text, 'afk'));
  await success(app, message);
  return true;
}

// "You were AFK for …" + the messages missed while away.
function welcomeBackDescription(rec, now = Date.now()) {
  let description = `You were AFK for ${formatAfkDuration(now - (Number(rec.since) || now))}.`;
  const queue = Array.isArray(rec.queue) ? rec.queue : [];
  if (queue.length) {
    const shown = queue.slice(-10);
    const lines = shown.map(
      (entry) =>
        `• **${entry.fromName}** in <#${entry.channelId}> <t:${Math.floor(entry.at / 1000)}:R> — ${entry.content}`,
    );
    let section = `\n\n**While you were away (${queue.length} message${queue.length === 1 ? '' : 's'}):**\n${lines.join('\n')}`;
    if (queue.length > shown.length) section += `\n… and ${queue.length - shown.length} more`;
    description += section;
  }
  return description;
}

async function welcomeBackEmbed(app, { rec, guild, client, avatarUrl }) {
  const bunny = await resolveEmojiText(client, app.config.emojis?.bunnyHappy, guild);
  const embed = afkEmbed(bunny ? `${bunny} Welcome back!` : 'Welcome back!', welcomeBackDescription(rec));
  if (avatarUrl) {
    try {
      embed.setThumbnail(avatarUrl);
    } catch (_) {
      /* no avatar, the card still sends */
    }
  }
  return embed;
}

function avatarUrlOf(user) {
  try {
    return typeof user?.displayAvatarURL === 'function' ? user.displayAvatarURL({ size: 256 }) : null;
  } catch (_) {
    return null;
  }
}

// First message after being AFK: clear the record, welcome them back with the
// duration, and replay who messaged them (sender, channel, time, snippet) while away.
async function checkWelcomeBack(app, message) {
  const rec = getAfk(app, message.guild.id, message.author.id);
  if (!rec) return false;
  clearAfk(app, message.guild.id, message.author.id);
  const embed = await welcomeBackEmbed(app, {
    rec,
    guild: message.guild,
    client: message.client || app.client,
    avatarUrl: avatarUrlOf(message.author),
  });
  await safeSend(message, embed);
  return true;
}

function mentionedUserIds(message) {
  const ids = new Set();
  const add = (id) => {
    if (id && String(id) !== message.author.id) ids.add(String(id));
  };
  for (const m of String(message.content || '').matchAll(/<@!?(\d{15,25})>/g)) add(m[1]);
  for (const coll of [message.mentions?.users, message.mentions?.members]) {
    try {
      for (const [id] of coll || []) add(id);
    } catch (_) {
      /* partially built mentions */
    }
  }
  return ids;
}

function displayNameOf(message, userId) {
  try {
    const mem = message.guild?.members?.cache?.get?.(userId);
    if (mem?.displayName) return mem.displayName;
    const user = message.client?.users?.cache?.get?.(userId);
    if (user?.username) return user.username;
  } catch (_) {
    /* fall through */
  }
  return userId;
}

const timesLine = (n) => `mentioned ${n} time${n === 1 ? '' : 's'}`;

// Every AFK person mentioned or replied to in this message is counted and
// queued, and ALL of them go out in ONE combined notice (no spam).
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
  } catch (_) {
    /* reply target is best-effort */
  }

  const entries = [];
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
    entries.push({ name: displayNameOf(message, userId), rec });
  }
  if (!entries.length) return;

  const ghost = await resolveEmojiText(message.client || app.client, app.config.emojis?.ghostBunny, message.guild);
  const head = ghost ? `${ghost} ` : '';
  const forHowLong = (rec) => formatAfkDuration(Date.now() - (Number(rec.since) || Date.now()));
  let title;
  let description;
  if (entries.length === 1) {
    const e = entries[0];
    title = `${head}${e.name} is AFK`;
    description = `${e.rec.reason || 'AFK'} · ${timesLine(e.rec.mentions)} · AFK for ${forHowLong(e.rec)}`;
  } else {
    title = `${head}${entries.length} members are AFK`;
    description = entries
      .map(
        (e) =>
          `• **${e.name}** — ${e.rec.reason || 'AFK'} · ${timesLine(e.rec.mentions)} · AFK for ${forHowLong(e.rec)}`,
      )
      .join('\n');
  }
  await safeSend(message, afkEmbed(title, description));
}

// Any voice activity (join, move, mute, deaf, stream) ends the AFK session and
// posts the usual welcome-back into the channel the AFK was set in.
async function handleVoiceState(app, oldState, newState) {
  const member = newState?.member || oldState?.member;
  const guild = newState?.guild || oldState?.guild;
  if (!member || !guild || member.user?.bot) return;
  const rec = getAfk(app, guild.id, member.id);
  if (!rec) return;
  clearAfk(app, guild.id, member.id);

  const queue = Array.isArray(rec.queue) ? rec.queue : [];
  const channelId = rec.channelId || (queue.length ? queue[queue.length - 1].channelId : null);
  if (!channelId) return;
  try {
    const channel =
      app.client.channels.cache.get(channelId) || (await app.client.channels.fetch(channelId).catch(() => null));
    if (!channel?.send) return;
    const embed = await welcomeBackEmbed(app, {
      rec,
      guild,
      client: app.client,
      avatarUrl: avatarUrlOf(member),
    });
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (err) {
    warn('afk', 'voice welcome-back failed', err);
  }
}

module.exports = {
  handleAfkSet,
  checkWelcomeBack,
  notifyAfkMentions,
  handleVoiceState,
  getAfk,
  setAfk,
  clearAfk,
  formatAfkDuration,
  parseAfkCommand,
  parseAfkFor,
  welcomeBackDescription,
};
