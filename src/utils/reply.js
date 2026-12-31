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

// House style: a bold Arabic title, then the outcome as short lines. The
// command key stays the fallback, so a new command never posts an empty title.
const AR_TITLES = {
  afk: 'الغياب',
  color: 'اللون',
  games: 'الألعاب',
  lvl: 'المستوى',
  top: 'الليدر بورد',
  rank: 'الرانك',
  shop: 'المتجر',
  coins: 'المحفظة',
  daily: 'الديلي',
  ticket: 'التيكتس',
  tickets: 'التيكتس',
  warn: 'إنذار',
  warns: 'الإنذارات',
  ban: 'حظر',
  unban: 'فك الحظر',
  kick: 'طرد',
  timeout: 'تايم أوت',
  mute: 'كتم',
  unmute: 'فك الكتم',
  role: 'الرتب',
  channel: 'الرومات',
  welcome: 'الترحيب',
  logs: 'السجلات',
  rules: 'القوانين',
  dash: 'لوحة التحكم',
  panels: 'البانلات',
  setprefix: 'البريفكس',
  autorole: 'الرتب التلقائية',
  embed: 'الإمبد',
  say: 'رسالة',
  nick: 'الاسم',
  boost: 'البوست',
  bost: 'البوست',
  invite: 'الدعوات',
  invites: 'الدعوات',
  stats: 'الإحصائيات',
  help: 'الأوامر',
  info: 'الأوامر',
  music: 'الميوزك',
  m: 'الميوزك',
};

function titleFor(command) {
  if (!command) return 'تم';
  return AR_TITLES[String(command).toLowerCase()] || String(command);
}

// Neutral command completion card: concise Arabic title, clean outcome text,
// and consistent metadata footer without celebratory noise.
function resultEmbed(message, text, command) {
  const user = message.author || {};
  const title = truncateText(titleFor(command), LIMITS.title);
  const description = truncateText(String(text ?? '').trim() || 'Done.', LIMITS.description);
  const footerParts = ['Glory'];
  if (user.username) footerParts.push(user.username);
  return new EmbedBuilder()
    .setColor(COLORS.neutral)
    .setTitle(title)
    .setDescription(description)
    .setFooter({ text: truncateText(footerParts.join(' • '), LIMITS.footer) })
    .setTimestamp();
}

module.exports = { quick, adminReply, success, scheduleDelete, timings, resultEmbed, titleFor, AR_TITLES };
