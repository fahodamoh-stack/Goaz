'use strict';

const { EmbedBuilder } = require('discord.js');
const { resolveEmoji } = require('./emoji');
const { applyHouseStyle } = require('./embedStyle');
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

// The big "Mission completed successfully!" card used for every successful
// command result: the outcome text in the middle, the invoker's avatar on the
// right and a congratulation footer underneath.
function resultEmbed(message, text, command, successEmoji) {
  const user = message.author || {};
  const heading = command ? `### ${command}\n` : '';
  // Default to the configured success emoji (animated) when not provided.
  const mark = `${successEmoji || '<a:success:1580923175489896448>'} `;
  const embed = new EmbedBuilder()
    .setColor(0xf0b232)
    .setTitle(`${mark}Mission completed successfully!`)
    .setDescription((heading + String(text ?? '')).slice(0, 4096))
    .setFooter({ text: `Congrats ${user.username || 'there'}!${command ? ` • ${command}` : ''}` })
    .setTimestamp();
  try {
    const url = typeof user.displayAvatarURL === 'function' ? user.displayAvatarURL({ size: 256 }) : null;
    if (url) embed.setThumbnail(url);
  } catch (_) {
    /* no avatar, the card still sends */
  }
  return embed;
}

module.exports = { quick, adminReply, success, scheduleDelete, timings, resultEmbed };
