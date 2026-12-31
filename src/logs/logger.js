'use strict';

const { EmbedBuilder } = require('discord.js');
const { warn } = require('../utils/errors');
const { quoteLines } = require('../utils/embedStyle');

// Legacy per-type routes (kept: tickets, protection, bad words and the /logs
// keys still use them) plus the eight logging categories. Every log line -
// old route or new category - leaves through sendLog below.
const LEGACY_KEYS = [
  'logs',
  'moderationLogs',
  'deletedMessages',
  'editedMessages',
  'serverLogs',
  'ticketLogs',
  'memberLogs',
  'joinLogs',
  'inviteLogs',
  'roleLogs',
  'channelLogs',
  'voiceLogs',
  'protectionLogs',
  'securityLogs',
  'bulkDeleteLogs',
  'leaveLog',
];

const CATEGORY_KEYS = ['members', 'messages', 'voice', 'actions', 'channels', 'server', 'roles', 'mod'];

const ROUTE_KEYS = [...LEGACY_KEYS, ...CATEGORY_KEYS];

// Every log goes to exactly one channel: an explicit channel (the category the
// dispatcher resolved) -> DB override -> config.json.
async function sendLog(app, key, payload, channelId = null) {
  if (!ROUTE_KEYS.includes(key)) {
    warn('logs', `unknown log route "${key}"`);
    return null;
  }
  if (app.settings.logEnabled && !app.settings.logEnabled(key)) return null;
  // A route with nothing configured still logs: it falls back to the general log
  // room instead of dropping the line.
  const id = channelId || app.settings.logChannel(key) || generalRoomId(app);
  const send = async (channel) => {
    if (!channel || typeof channel.send !== 'function') return null;
    return channel.send({ allowedMentions: { parse: [] }, ...payload });
  };
  try {
    const channel = app.client.channels.cache.get(id) || (await app.client.channels.fetch(id));
    if (!channel || typeof channel.send !== 'function') {
      warn('logs', `channel ${id} for ${key} is not text-based`);
      return null;
    }
    return await send(channel);
  } catch (err) {
    // A saved id whose channel was deleted must not fail every event: rebuild
    // the route once, then send there. The warning is said once per route.
    if (isUnknownChannel(err)) {
      const healed = await healRoute(app, key, id);
      if (healed) {
        try {
          const channel = app.client.channels.cache.get(healed) || (await app.client.channels.fetch(healed));
          const sent = await send(channel);
          if (sent) return sent;
        } catch (retryErr) {
          warnOnce(app, key, `log channel ${healed} for ${key} is unreachable`, retryErr);
          return null;
        }
      }
      // The room could not be rebuilt: land in the general room rather than lose
      // the line. If that is the room that failed, give up quietly.
      const general = generalRoomId(app);
      if (general && general !== id) {
        try {
          const channel = app.client.channels.cache.get(general) || (await app.client.channels.fetch(general));
          const sent = await send(channel);
          if (sent) return sent;
        } catch (_) {
          /* fall through to the warning */
        }
      }
      warnOnce(app, key, `log channel ${id} for ${key} was deleted; rebuilt the room for it`, null);
      return null;
    }
    warnOnce(app, key, `failed to send ${key} log to ${id}`, err);
    return null;
  }
}

// The general log room: the configured logs channel, else the first category
// room that exists. Used when a route has no channel of its own, or its own room
// cannot be created.
function generalRoomId(app) {
  try {
    const configured = app.config?.channels?.logs || app.config?.channels?.logChannel || null;
    if (configured) return configured;
    const fromSettings = app.settings?.logChannel ? app.settings.logChannel('logs') : null;
    return fromSettings || null;
  } catch (_) {
    return null;
  }
}

const warned = new Set();

function warnOnce(app, key, message, err) {
  const token = `${key}:${message}`;
  if (warned.has(token)) return;
  warned.add(token);
  warn('logs', message, err);
}

function isUnknownChannel(err) {
  return Boolean(err && (err.code === 10003 || /Unknown Channel/i.test(String(err.message || ''))));
}

// Re-resolves a route whose channel is gone: run the room setup again (it only
// creates what is missing and re-points the category at the live room) and read
// the route back.
async function healRoute(app, key, staleId) {
  try {
    const guild = app.client?.guilds?.cache?.get(app.guildId);
    if (!guild) return null;
    const { ensureLogChannels } = require('./logChannels');
    await ensureLogChannels(app, guild);
    const healed = app.settings.logChannel(key);
    if (healed && healed !== staleId) return healed;
    // The key is not one of the category rooms: fall back to a room of the same
    // name anywhere in the guild before giving up.
    const named = guild.channels.cache.find((ch) => ch.name === key && typeof ch.send === 'function');
    if (named) {
      app.store.setPath(`settings.logChannels.${key}`, named.id);
      return named.id;
    }
    return null;
  } catch (err) {
    warnOnce(app, key, `could not rebuild the ${key} log route`, err);
    return null;
  }
}

function logEmbed(title, fields, color = 0x2b2d31, guild = null) {
  const embed = new EmbedBuilder().setTitle(title).setColor(color).setTimestamp(new Date());
  try {
    const icon =
      guild && typeof guild.iconURL === 'function' && guild.iconURL({ extension: 'png', size: 128, dynamic: false });
    if (icon) embed.setThumbnail(icon);
  } catch (_) {
    /* no guild icon: keep the plain style */
  }
  // One footer on every log embed, with the bot's own name.
  try {
    embed.setFooter({ text: guild?.client?.user?.username || 'Glory' });
  } catch (_) {
    /* footer is cosmetic */
  }
  const clean = fields
    .filter((f) => f && f.value !== undefined && f.value !== null && String(f.value).length)
    .slice(0, 25)
    .map((f) => ({ name: String(f.name).slice(0, 256), value: String(f.value).slice(0, 1024), inline: false }));
  if (clean.length) embed.addFields({ name: '\u200b', value: quoteLines(clean) || '\u200b' });
  return embed;
}

module.exports = { sendLog, logEmbed, ROUTE_KEYS, LEGACY_KEYS, CATEGORY_KEYS };
