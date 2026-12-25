'use strict';

const { EmbedBuilder } = require('discord.js');

// The owner's house style (the "rules" card): a quiet embed with the title on
// top, one short line, and every detail inside a blockquote list. The "> "
// prefix is what draws the left accent bar in Discord, so no image is needed.
const QUOTE_MAX = 1024;
const ZERO_WIDTH = '\u200b';

// Keep the raw serializer so restyling always starts from the real fields even
// after the global serialization hook below is installed.
const rawToJSON = EmbedBuilder.prototype.toJSON;

function quoteLines(items) {
  const body = (items || [])
    .filter(Boolean)
    .map((it) => (typeof it === 'string' ? it : `**${it.name}**\n${it.value}`))
    .join('\n');
  if (!body) return null;
  return `> ${body.split('\n').join('\n> ')}`.slice(0, QUOTE_MAX);
}

// The single quoted body that every house-styled embed carries.
function isQuoted(value) {
  const lines = String(value || '').split('\n').filter((l) => l.length);
  return lines.length > 0 && lines.every((l) => l.startsWith('> '));
}

function isHouseBody(data) {
  const fields = Array.isArray(data?.fields) ? data.fields : [];
  if (fields.length !== 1) return false;
  const field = fields[0];
  return field && (!field.name || field.name === ZERO_WIDTH) && isQuoted(field.value);
}

// Pure restyle on plain embed JSON: all fields become one quoted field, with
// the same names and values, and every other property is kept untouched.
function applyHouseStyleToData(data) {
  if (!data) return data;
  const fields = Array.isArray(data.fields) ? data.fields : [];
  if (!fields.length || isHouseBody(data)) return data;
  const items = fields
    .filter(Boolean)
    .map((f) => (f.name && f.name !== ZERO_WIDTH ? { name: f.name, value: f.value } : f.value));
  const quoted = quoteLines(items);
  if (!quoted) return data;
  return { ...data, fields: [{ name: ZERO_WIDTH, value: quoted }] };
}

/** Build the owner's card from scratch. */
function houseEmbed({ title, description, items = [], color = null, footer = null, thumbnail = null } = {}) {
  const embed = new EmbedBuilder();
  if (title) embed.setTitle(String(title).slice(0, 256));
  if (description) embed.setDescription(String(description).slice(0, 4096));
  const quoted = quoteLines(items);
  if (quoted) embed.addFields({ name: ZERO_WIDTH, value: quoted });
  if (color != null) embed.setColor(color);
  if (footer) embed.setFooter({ text: String(footer).slice(0, 2048) });
  if (thumbnail) embed.setThumbnail(thumbnail);
  return embed;
}

/**
 * Restyle an already-built embed: its fields become one quoted body with the
 * same names and values. Title, description, color, footer, thumbnail, image,
 * author, timestamp and url are kept, so nothing shown before disappears.
 */
function applyHouseStyle(embed) {
  if (!embed) return embed;
  let data;
  try {
    data = typeof embed.toJSON === 'function' ? rawToJSON.apply(embed) : embed;
  } catch (_) {
    return embed;
  }
  const styled = applyHouseStyleToData(data);
  if (styled === data) return embed;
  try {
    return new EmbedBuilder(styled);
  } catch (_) {
    return embed;
  }
}

/**
 * Make the house style the default for every EmbedBuilder in the process:
 * discord.js serializes embeds through toJSON() right before sending (channel
 * send, replies, interactions, edits, DMs, webhooks), so folding the fields
 * there covers every embed the bot sends — existing and future ones — without
 * touching message text, colors, titles or other embed parts.
 */
function installEmbedStyle() {
  if (installEmbedStyle.installed) return;
  installEmbedStyle.installed = true;
  EmbedBuilder.prototype.toJSON = function houseStyledToJSON(...args) {
    return applyHouseStyleToData(rawToJSON.apply(this, args));
  };
}

installEmbedStyle();

module.exports = { quoteLines, houseEmbed, applyHouseStyle, applyHouseStyleToData, installEmbedStyle };
