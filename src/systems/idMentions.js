'use strict';

const { warn } = require('../utils/errors');
const { ChannelType } = require('discord.js');

// Raw-ID helper: when someone pastes a bare snowflake ID of a role, a channel
// (room) or a category in chat, the bot replies quoting their message with a
// real mention (<@&…> / <#…>) plus the name/type, so it is clickable instead
// of dead digits. IDs already written as mentions or inside URLs are ignored,
// command messages are ignored, and the role mention never actually pings
// (allowedMentions.parse stays empty — it only renders).

const ID_RE = /(?<![\d<@#&!])\d{17,20}(?!\d)/g;
const MAX_IDS_PER_MESSAGE = 10;
const COOLDOWN_MS = 10000;
const lastReplyAt = new Map();

// Extracts bare IDs from message text: strips existing <@…>/<@&…>/<#> mentions
// and URLs first, then returns the unique snowflakes in order of appearance.
function findIds(content) {
  const text = String(content || '');
  // Fast path: raw-ID extraction needs at least 17 consecutive digits.
  if (!/\d{17,20}/.test(text)) return [];
  const cleaned = text.replace(/https?:\/\/\S+/gi, ' ').replace(/<[@#][!&]?\d+>/g, ' ');
  const found = [...cleaned.matchAll(ID_RE)].map((m) => m[0]);
  return [...new Set(found)].slice(0, MAX_IDS_PER_MESSAGE);
}

const CHANNEL_KIND = new Map([
  [ChannelType.GuildText, 'text room'],
  [ChannelType.GuildVoice, 'voice room'],
  [ChannelType.GuildCategory, 'category'],
  [ChannelType.GuildAnnouncement, 'announcement room'],
  [ChannelType.AnnouncementThread, 'announcement thread'],
  [ChannelType.PublicThread, 'public thread'],
  [ChannelType.PrivateThread, 'private thread'],
  [ChannelType.GuildForum, 'forum room'],
]);

function channelKind(channel) {
  // Category channels are the common case the owner asked about.
  if (channel.type === ChannelType.GuildCategory || channel.isCategory?.()) return 'category';
  return CHANNEL_KIND.get(channel.type) || (channel.isVoiceBased?.() ? 'voice room' : 'روم');
}

// Resolves one ID to a display line, or null when it matches nothing here.
function describeId(app, guild, id) {
  const role = guild.roles?.cache?.get(id);
  if (role) {
    if (id === guild.id) return `@everyone — the default role for everyone`;
    return `<@&${id}> — role **${role.name}**`;
  }
  const channel = guild.channels?.cache?.get(id) || app.client?.channels?.cache?.get(id) || null;
  if (channel) {
    return `<#${id}> — ${channelKind(channel)} **${channel.name || id}**`;
  }
  return null;
}

function isCommandText(app, content) {
  const text = String(content || '').trim();
  const prefix = app.settings.prefix || '.';
  return text.startsWith(prefix) || text.startsWith(`\`${prefix}`) || text.startsWith('`');
}

// Replies (as a real Discord reply) with mentions for every resolvable raw ID.
async function handleIdMentions(app, message, now = Date.now()) {
  if (!message.guild || message.author?.bot || message.webhookId || message.system) return 0;
  const content = message.content || '';
  if (!content || isCommandText(app, content)) return 0;
  const ids = findIds(content);
  if (!ids.length) return 0;
  // Prune expired cooldown entries so the map cannot grow unbounded.
  if (lastReplyAt.size > 1000) {
    for (const [k, t] of lastReplyAt) {
      if (now - t >= COOLDOWN_MS) lastReplyAt.delete(k);
    }
  }

  const key = `${message.guild.id}:${message.author.id}`;
  const last = lastReplyAt.get(key) || 0;
  if (now - last < COOLDOWN_MS) return 0;

  const lines = [];
  for (const id of ids) {
    const line = describeId(app, message.guild, id);
    if (line) lines.push(line);
  }
  if (!lines.length) return 0;

  lastReplyAt.set(key, now);
  try {
    await message.channel.send({
      content: lines.join('\n'),
      reply: { messageReference: message.id, failIfNotExists: false },
      // Role/channel mentions render but never ping anybody; the reply itself
      // still mentions the author (repliedUser).
      allowedMentions: { parse: [], repliedUser: true },
    });
  } catch (err) {
    warn('idMentions', 'id mention reply failed', err);
    return 0;
  }
  return lines.length;
}

module.exports = { handleIdMentions, findIds, describeId, _lastReplyAt: lastReplyAt };
