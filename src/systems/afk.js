'use strict';

const { EmbedBuilder } = require('discord.js');
const { warn } = require('../utils/errors');
const { resultEmbed, success } = require('../utils/reply');
const { parseMessage } = require('../commands');

// Neutral dark accent matching the bot's shared design system.
const COLOR = 0x2b2d31;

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

// One duration formatter for the whole bot: Arabic units with their own
// plurals, never "31m 15s" inside an Arabic sentence.
const { arabicDuration } = require('../utils/arabicDuration');

function formatAfkDuration(ms) {
  return arabicDuration(ms);
}

function afkEmbed(title, description) {
  return new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(String(title || '').slice(0, 256))
    .setDescription(String(description || '').slice(0, 4096))
    .setFooter({ text: 'Glory' });
}

// Sends any payload (embed or Components V2 card) and swallows the failure.
async function safeSendPayload(message, payload) {
  try {
    return await message.channel.send(payload);
  } catch (err) {
    warn('afk', 'could not send the afk card', err);
    return null;
  }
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
  const name = message.member?.displayName || message.author.username || 'Member';
  const text = rec.reason ? `**${name}** is away right now\nReason · ${rec.reason}` : `**${name}** is away right now`;
  await safeSend(message, resultEmbed(message, text, 'afk'));
  await success(app, message);
  return true;
}

// "You were AFK for …" + the messages missed while away.
function welcomeBackDescription(rec, now = Date.now()) {
  let description = `Away for · ${formatAfkDuration(now - (Number(rec.since) || now))}`;
  const queue = Array.isArray(rec.queue) ? rec.queue : [];
  if (queue.length) {
    const shown = queue.slice(-10);
    const lines = shown.map(
      (entry) =>
        `• **${entry.fromName}** in <#${entry.channelId}> <t:${Math.floor(entry.at / 1000)}:R> — ${entry.content}`,
    );
    const count = queue.length;
    const heading =
      count === 1 ? '1 message while you were away:' : count === 2 ? '2 messages while you were away:' : `${count} messages while you were away:`;
    let section = `\n\n**${heading}**\n${lines.join('\n')}`;
    if (queue.length > shown.length) section += `\nand ${queue.length - shown.length} more`;
    description += section;
  }
  return description;
}

// The return card, in the same layout as the rank card: title, a line under it,
// the facts with their emoji, the missed messages, then a jump button.
function welcomeBackCard(_app, { rec, guild, mention, seed }) {
  const { card, statRow, detailRow, buttonRow } = require('../ui/cardMessage');
  const { ButtonBuilder, ButtonStyle } = require('discord.js');
  const duration = formatAfkDuration(Date.now() - (Number(rec.since) || Date.now()));
  const queue = Array.isArray(rec.queue) ? rec.queue : [];
  const count = queue.length;

  // Every value pill carries the member id and the message id in its custom id,
  // so no two pills in one card can ever collide.
  const row = (labelText, value) => statRow(labelText, value, { seed });
  const parts = [row('Away for', duration)];
  if (rec.reason) parts.push(row('Reason', rec.reason));
  parts.push(row('Messages while away', count ? String(count) : 'None'));

  const shown = queue.slice(-5);
  for (const entry of shown) {
    const where = entry.channelId ? `<#${entry.channelId}> ` : '';
    const line = `**${entry.fromName || 'Member'}** — ${where}${entry.content || ''}`.trim();
    parts.push(detailRow(line));
  }
  if (count > shown.length) parts.push(detailRow(`and ${count - shown.length} more`));

  const last = [...queue].reverse().find((entry) => entry.messageId && entry.channelId);
  const actionRow = last
    ? buttonRow([
        new ButtonBuilder()
          .setLabel('Go to message')
          .setStyle(ButtonStyle.Link)
          .setURL(`https://discord.com/channels/${guild?.id || '@me'}/${last.channelId}/${last.messageId}`),
      ])
    : null;

  return {
    flags: 1 << 15, // MessageFlags.IsComponentsV2
    components: [
      card({
        accent: 0x2b2d31,
        title: 'Welcome back',
        subtitle: mention || '',
        parts,
        actionRow,
      }),
    ],
    allowedMentions: { parse: [] },
  };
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
  const payload = welcomeBackCard(app, {
    rec,
    guild: message.guild,
    avatarUrl: avatarUrlOf(message.author),
    mention: `<@${message.author.id}>`,
    seed: `afk:${message.author.id}:${message.id}`,
  });
  await safeSendPayload(message, payload);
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

const timesLine = (n) => {
  const count = Number(n) || 0;
  if (count === 1) return 'mentioned once';
  if (count === 2) return 'mentioned twice';
  if (count >= 3 && count <= 10) return `mentioned ${count} times`;
  return `mentioned ${count} times`;
};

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
      messageId: message.id,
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

  const forHowLong = (rec) => formatAfkDuration(Date.now() - (Number(rec.since) || Date.now()));
  let title;
  let description;
  if (entries.length === 1) {
    const e = entries[0];
    title = `${e.name} is away`;
    description = [
      `Reason · ${e.rec.reason || 'Not set'}`,
      `${timesLine(e.rec.mentions)}`,
      `Away for · ${forHowLong(e.rec)}`,
    ].join('\n');
  } else {
    title = `${entries.length} members away`;
    description = entries
      .map(
        (e) =>
          `• **${e.name}** · ${e.rec.reason || 'Not set'} · ${timesLine(e.rec.mentions)} · away for ${forHowLong(e.rec)}`,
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
    const payload = welcomeBackCard(app, {
      rec,
      guild,
      avatarUrl: avatarUrlOf(member),
      mention: `<@${member.id}>`,
      seed: `afk:${member.id}:${channelId}`,
    });
    await channel.send(payload);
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
  welcomeBackCard,
  parseAfkCommand,
  parseAfkFor,
  welcomeBackDescription,
};
