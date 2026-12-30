'use strict';

const { EmbedBuilder } = require('discord.js');
const { config } = require('../config');
const { COLORS, LIMITS, truncateText } = require('../../utils/embedStyle');

function colorFromHex(hex, fallback = COLORS.neutral) {
  if (typeof hex !== 'string') return fallback;
  const normalized = hex.startsWith('#') ? hex.slice(1) : hex;
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) return fallback;
  return Number.parseInt(normalized, 16);
}

const BRAND_COLOR = colorFromHex(config.embedColor, COLORS.neutral);
const SUCCESS_COLOR = COLORS.success;
const ERROR_COLOR = COLORS.error;
const WARN_COLOR = COLORS.warning;

function baseEmbed(color = BRAND_COLOR) {
  return new EmbedBuilder()
    .setColor(color)
    .setFooter({ text: config.panel?.footer || 'Glory' })
    .setTimestamp();
}

function withText(embed, description, title = null) {
  if (title !== null && title !== undefined && String(title).trim()) {
    embed.setTitle(truncateText(String(title).trim(), LIMITS.title));
  }
  if (description !== null && description !== undefined && String(description).trim()) {
    embed.setDescription(truncateText(String(description).trim(), LIMITS.description));
  }
  return embed;
}

function successEmbed(description, title = 'Completed') {
  return withText(baseEmbed(SUCCESS_COLOR), description, title);
}

function errorEmbed(description, title = 'Error') {
  return withText(baseEmbed(ERROR_COLOR), description, title);
}

function warnEmbed(description, title = 'Warning') {
  return withText(baseEmbed(WARN_COLOR), description, title);
}

function infoEmbed(description, title) {
  return withText(baseEmbed(BRAND_COLOR), description, title);
}

module.exports = {
  baseEmbed,
  successEmbed,
  errorEmbed,
  warnEmbed,
  infoEmbed,
  colorFromHex,
  BRAND_COLOR,
  SUCCESS_COLOR,
  ERROR_COLOR,
  WARN_COLOR,
};
