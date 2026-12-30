'use strict';

const { EmbedBuilder } = require('discord.js');
const { COLOR_MAIN, COLOR_SUCCESS, COLOR_ERROR } = require('../config');
const { LIMITS, truncateText } = require('../../utils/embedStyle');
const { e } = require('./emojis');

function baseEmbed(color = COLOR_MAIN) {
  return new EmbedBuilder().setColor(color).setFooter({ text: 'Glory' }).setTimestamp();
}

function mainEmbed() {
  return baseEmbed(COLOR_MAIN);
}
function successEmbed(title, desc) {
  const em = baseEmbed(COLOR_SUCCESS);
  if (title) em.setTitle(truncateText(String(title).trim(), LIMITS.title));
  if (desc) em.setDescription(truncateText(String(desc), LIMITS.description));
  return em;
}
function errorEmbed(desc) {
  const text = String(desc ?? '')
    .replace(/^[❌\s]+/, '')
    .trim();
  const mark = e('error');
  const body = mark && !text.startsWith(mark) ? `${mark} ${text}` : text;
  return baseEmbed(COLOR_ERROR).setDescription(truncateText(body, LIMITS.description));
}
function warnEmbed(desc) {
  const text = String(desc ?? '').trim();
  const mark = e('warning');
  const body = mark && !text.startsWith(mark) ? `${mark} ${text}` : text;
  return baseEmbed(COLOR_MAIN).setDescription(truncateText(body, LIMITS.description));
}

module.exports = { baseEmbed, mainEmbed, successEmbed, errorEmbed, warnEmbed };
