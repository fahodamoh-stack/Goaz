'use strict';

const { EmbedBuilder } = require('discord.js');
const { resolveEmoji } = require('./emoji');
const { applyHouseStyle, COLORS, LIMITS, truncateText } = require('./embedStyle');
const { warn } = require('./errors');

// Mutable so tests can shorten the delays. Defaults follow the product rules.
const timings = { quick: 5000, admin: 5 * 60 * 1000, menuClose: 3000, menuExpire: 10 * 60 * 1000 };

function scheduleDelete(message, ms) {
  const timer = setTimeout(() => {
    Promise.resolve(message.delete()).catch(() => {});
  }, ms);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

function normalize(payload) {
  const body = typeof payload === 'string' ? { content: payload } : { ...payload };
  if (!body.allowedMentions) body.allowedMentions = { parse: [] };
  // One house style for every embed sent through quick/admin replies.
  if (Array.isArray(body.embeds)) body.embeds = body.embeds.map((e) => applyHouseStyle(e));
  return body;
}

// Fast bot replies (errors / notices) disappear after 5 seconds. The user's command message is never touched.
async function quick(message, payload) {
  try {
    const sent = await message.channel.send(normalize(payload));
    if (sent) scheduleDelete(sent, timings.quick);
    return sent;
  } catch (err) {
    warn('reply', 'could not send quick reply', err);
    return null;
  }
}

// Administrative command output stays 5 minutes.
async function adminReply(message, payload) {
  try {
    const sent = await message.channel.send(normalize(payload));
    if (sent) scheduleDelete(sent, timings.admin);
    return sent;
  } catch (err) {
    warn('reply', 'could not send admin reply', err);
    return null;
  }
}

async function success(app, message) {
  try {
    const emoji = await resolveEmoji(app.client, app.config.commandSuccessEmoji, message.guild);
    await message.react(emoji);
    return true;
  } catch (err) {
    warn('reply', 'could not add success reaction', err);
    return false;
  }
}

// House style: a bold title, then the outcome as short lines. The command key
// stays the fallback, so a new command never posts an empty title.
const TITLES = {
  afk: 'Away',
  color: 'Colour',
  games: 'Games',
  lvl: 'Level',
  top: 'Leaderboard',
  rank: 'Rank',
  shop: 'Shop',
  coins: 'Wallet',
  daily: 'Daily',
  ticket: 'Tickets',
  tickets: 'Tickets',
  warn: 'Warning',
  warns: 'Warnings',
  ban: 'Ban',
  unban: 'Unban',
  kick: 'Kick',
  timeout: 'Timeout',
  mute: 'Mute',
  unmute: 'Unmute',
  role: 'Roles',
  clear: 'Clear',
  purge: 'Purge',
  slow: 'Slowmode',
  slowmode: 'Slowmode',
  lock: 'Lock',
  unlock: 'Unlock',
  channel: 'Channels',
  welcome: 'Welcome',
  logs: 'Logs',
  rules: 'Rules',
  dash: 'Dashboard',
  panels: 'Panels',
  setprefix: 'Prefix',
  autorole: 'Auto roles',
  embed: 'Embed',
  say: 'Message',
  nick: 'Nickname',
  boost: 'Boost',
  bost: 'Boost',
  invite: 'Invites',
  invites: 'Invites',
  stats: 'Stats',
  help: 'Commands',
  info: 'Commands',
  music: 'Music',
  m: 'Music',
};

function titleFor(command) {
  if (!command) return 'Done';
  return TITLES[String(command).toLowerCase()] || String(command);
}

// Neutral command completion card: concise Arabic title, clean outcome text,
// and consistent metadata footer without celebratory noise.
function resultEmbed(message, text, command) {
  const user = message.author || {};
  const title = truncateText(titleFor(command), LIMITS.title);
  const raw = String(text ?? '').trim();
  // One fact per line: a caller that passes several lines gets one field each,
  // so the card keeps the same rhythm as the rest of the bot.
  const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean);
  const description = truncateText(lines.length ? lines.join('\n') : 'Done.', LIMITS.description);
  const footerParts = ['Glory'];
  if (user.username) footerParts.push(user.username);
  return new EmbedBuilder()
    .setColor(COLORS.neutral)
    .setTitle(title)
    .setDescription(description)
    .setFooter({ text: truncateText(footerParts.join(' • '), LIMITS.footer) })
    .setTimestamp();
}

// The same result, as the row card: the Arabic title on top, then one row per
// fact with the label on one side and the value in a pill on the other. A line
// without a separator stays a plain line, so a sentence never becomes a row.
const SEPARATOR = /^(.{1,40}?)\s*(?:·|:)\s*(.+)$/;

function resultCard(message, text, command) {
  const { card, statRow, detailRow } = require('../ui/cardMessage');
  const { MessageFlags } = require('discord.js');
  const raw = String(text ?? '').trim();
  const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean);
  const parts = (lines.length ? lines : ['Done.']).map((line) => {
    const bare = line.replace(/\*\*/g, '');
    const match = bare.match(SEPARATOR);
    if (match && match[2].length <= 60) return statRow(match[1].trim(), match[2].trim());
    return detailRow(bare);
  });
  const container = card({ accent: COLORS.neutral, title: titleFor(command), parts });
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

module.exports = { quick, adminReply, success, scheduleDelete, timings, resultEmbed, resultCard, titleFor, TITLES, AR_TITLES: TITLES };
