'use strict';

const { EmbedBuilder } = require('discord.js');

const COLORS = {
  info: 0x5865f2,
  success: 0x2ecc71,
  warn: 0xf1c40f,
  error: 0xe74c3c,
  ticket: 0x9b59b6,
  moderation: 0xe67e22,
};

function base(title, color = COLORS.info) {
  return new EmbedBuilder().setTitle(title).setColor(color).setTimestamp();
}

function logEmbed(title, fields = [], color = COLORS.info, extra = {}) {
  const embed = base(title, color);
  for (const field of fields) {
    embed.addFields({
      name: String(field.name).slice(0, 256),
      value: String(field.value ?? '-').slice(0, 1024) || '-',
      inline: field.inline === true,
    });
  }
  if (extra.description) embed.setDescription(extra.description);
  if (extra.footer) embed.setFooter({ text: extra.footer });
  if (extra.thumbnail) embed.setThumbnail(extra.thumbnail);
  return embed;
}

function userFields(user, extraName = 'User') {
  return [
    { name: extraName, value: user ? `${user} (\`${user.id}\`)` : 'Unknown', inline: true },
    { name: 'ID', value: user ? String(user.id) : 'Unknown', inline: true },
  ];
}

module.exports = { COLORS, base, logEmbed, userFields };
