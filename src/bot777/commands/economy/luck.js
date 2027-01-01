'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');
const db = require('../../database/db');

function bar(value, max = 100, size = 10) {
  const filled = Math.round((Math.max(0, Math.min(max, value)) / max) * size);
  return '█'.repeat(filled) + '░'.repeat(size - filled);
}

module.exports = {
  name: 'luck',
  aliases: ['حظ'],
  description: 'Shows your luck',
  category: 'economy',
  async execute(message) {
    const luck = db.getLuck(message.author.id);
    const embed = mainEmbed()
      .setAuthor({ name: `${message.author.username}`, iconURL: message.author.displayAvatarURL() })
      .setTitle(`${e('pray')} Luck`)
      .setDescription(`Your luck right now: **${luck}/100**\n\n\`${bar(luck)}\``)
      .setFooter({ text: 'Luck raises your hunt and prize chances (it drops slowly over time)' });
    return message.reply({ embeds: [embed] });
  },
};
