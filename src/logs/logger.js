'use strict';

const { EmbedBuilder } = require('discord.js');
const { warn } = require('../utils/errors');

const ROUTE_KEYS = [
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
  'bulkDeleteLogs',
  'leaveLog',
];

// Every log goes to exactly one configured channel (DB override -> config.json).
async function sendLog(app, key, payload) {
  if (!ROUTE_KEYS.includes(key)) {
    warn('logs', `unknown log route "${key}"`);
    return null;
  }
  if (app.settings.logEnabled && !app.settings.logEnabled(key)) return null;
  const id = app.settings.logChannel(key);
  if (!id) {
    warn('logs', `no channel configured for ${key}`);
    return null;
  }
  try {
    const channel = app.client.channels.cache.get(id) || (await app.client.channels.fetch(id));
    if (!channel || typeof channel.send !== 'function') {
      warn('logs', `channel ${id} for ${key} is not text-based`);
      return null;
    }
    return await channel.send({ allowedMentions: { parse: [] }, ...payload });
  } catch (err) {
    warn('logs', `failed to send ${key} log to ${id}`, err);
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
  if (clean.length)
    embed.addFields({ name: '\u200b', value: require('../utils/embedStyle').quoteLines(clean) || '\u200b' });
  return embed;
}

module.exports = { sendLog, logEmbed, ROUTE_KEYS };
