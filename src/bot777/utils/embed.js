'use strict';

const { EmbedBuilder } = require('discord.js');
const { COLOR_MAIN, COLOR_SUCCESS, COLOR_ERROR } = require('../config');
const { e } = require('./emojis');

function baseEmbed(color = COLOR_MAIN) {
  return new EmbedBuilder().setColor(color).setTimestamp();
}

function mainEmbed() {
  return baseEmbed(COLOR_MAIN);
}
function successEmbed(title, desc) {
  const em = baseEmbed(COLOR_SUCCESS);
  if (title) em.setTitle(`${e('success')} ${title}`);
  if (desc) em.setDescription(desc);
  return em;
}
function errorEmbed(desc) {
  return baseEmbed(COLOR_ERROR).setDescription(`${e('error')} ${desc}`);
}
function warnEmbed(desc) {
  return baseEmbed(COLOR_MAIN).setDescription(`${e('warning')} ${desc}`);
}

module.exports = { baseEmbed, mainEmbed, successEmbed, errorEmbed, warnEmbed };
