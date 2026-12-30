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

// Neutral command completion card: concise title, clean outcome text, and
// consistent metadata footer without celebratory noise or decorative clutter.
function resultEmbed(message, text, command) {
  const user = message.author || {};
  const title = command ? truncateText(String(command), LIMITS.title) : 'Completed';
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

module.exports = { quick, adminReply, success, scheduleDelete, timings, resultEmbed };
