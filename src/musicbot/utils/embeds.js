'use strict';

const { EmbedBuilder } = require('discord.js');
const { config } = require('../config');

function colorFromHex(hex, fallback = 0x5865f2) {
  if (typeof hex !== 'string') return fallback;
  const normalized = hex.startsWith('#') ? hex.slice(1) : hex;
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) return fallback;
  return Number.parseInt(normalized, 16);
}

const BRAND_COLOR = colorFromHex(config.embedColor);
const SUCCESS_COLOR = 0x57f287;
const ERROR_COLOR = 0xed4245;
const WARN_COLOR = 0xfee75c;

function baseEmbed(color = BRAND_COLOR) {
  return new EmbedBuilder().setColor(color).setTimestamp();
}

const SUCCESS_EMOJI = '<a:success:1580923175489896448>';

function successEmbed(description, title = 'Done') {
  const t = String(title || 'Done');
  const withEmoji = t.includes('1580923175489896448') ? t : `${SUCCESS_EMOJI} ${t}`;
  return baseEmbed(SUCCESS_COLOR).setTitle(withEmoji).setDescription(description);
}

function errorEmbed(description, title = 'Error') {
  return baseEmbed(ERROR_COLOR).setTitle(title).setDescription(description);
}

function warnEmbed(description, title = 'Heads up') {
  return baseEmbed(WARN_COLOR).setTitle(title).setDescription(description);
}

function infoEmbed(description, title) {
  const embed = baseEmbed(BRAND_COLOR).setDescription(description);
  if (title) embed.setTitle(title);
  return embed;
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
