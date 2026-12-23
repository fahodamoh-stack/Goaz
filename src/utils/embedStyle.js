'use strict';

const { EmbedBuilder } = require('discord.js');

// The owner's house style (the "rules" card): a quiet embed with the title on
// top, one short line, and every detail inside a blockquote list. The "> "
// prefix is what draws the left accent bar in Discord, so no image is needed.
const QUOTE_MAX = 1024;

function quoteLines(items) {
  const body = (items || [])
    .filter(Boolean)
    .map((it) => (typeof it === 'string' ? it : `**${it.name}**\n${it.value}`))
    .join('\n');
  if (!body) return null;
  return `> ${body.split('\n').join('\n> ')}`.slice(0, QUOTE_MAX);
}

/** Build the owner's card from scratch. */
function houseEmbed({ title, description, items = [], color = null, footer = null, thumbnail = null } = {}) {
  const embed = new EmbedBuilder();
  if (title) embed.setTitle(String(title).slice(0, 256));
  if (description) embed.setDescription(String(description).slice(0, 4096));
  const quoted = quoteLines(items);
  if (quoted) embed.addFields({ name: '\u200b', value: quoted });
  if (color != null) embed.setColor(color);
  if (footer) embed.setFooter({ text: String(footer).slice(0, 2048) });
  if (thumbnail) embed.setThumbnail(thumbnail);
  return embed;
}

/**
 * Restyle an already-built embed: its fields become one quoted body with the
 * same names and values. Title, description, color, footer, thumbnail and
 * timestamp are kept, so nothing shown before disappears.
 */
function applyHouseStyle(embed) {
  if (!embed) return embed;
  let data;
  try {
    data = typeof embed.toJSON === 'function' ? embed.toJSON() : embed;
  } catch (_) {
    return embed;
  }
  const fields = Array.isArray(data.fields) ? data.fields : [];
  if (!fields.length) return embed;
  const items = fields.map((f) => (f.name && f.name !== '\u200b' ? { name: f.name, value: f.value } : f.value));
  const quoted = quoteLines(items);
  if (!quoted) return embed;
  try {
    const next = new EmbedBuilder();
    if (data.title) next.setTitle(data.title);
    if (data.description) next.setDescription(data.description);
    next.addFields({ name: '\u200b', value: quoted });
    if (data.color != null) next.setColor(data.color);
    if (data.footer?.text) next.setFooter({ text: data.footer.text, iconURL: data.footer.icon_url || undefined });
    if (data.thumbnail?.url) next.setThumbnail(data.thumbnail.url);
    if (data.image?.url) next.setImage(data.image.url);
    if (data.author?.name) next.setAuthor({ name: data.author.name, iconURL: data.author.icon_url || undefined });
    if (data.timestamp) next.setTimestamp(new Date(data.timestamp));
    if (data.url) next.setURL(data.url);
    return next;
  } catch (_) {
    return embed;
  }
}

module.exports = { quoteLines, houseEmbed, applyHouseStyle };
