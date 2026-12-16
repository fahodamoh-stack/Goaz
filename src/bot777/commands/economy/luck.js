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
  description: 'يعرض مستوى الحظ بتاعك',
  category: 'economy',
  async execute(message) {
    const luck = db.getLuck(message.author.id);
    const embed = mainEmbed()
      .setAuthor({ name: `${message.author.username}`, iconURL: message.author.displayAvatarURL() })
      .setTitle(`${e('pray')} الحظ`)
      .setDescription(`حظك الحالي: **${luck}/100**\n\n\`${bar(luck)}\``)
      .setFooter({ text: 'الحظ بيزود فرصك في الصيد والجوائز (وبيقل ببطء مع الوقت)' });
    return message.reply({ embeds: [embed] });
  },
};
