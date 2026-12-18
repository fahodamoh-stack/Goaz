'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');
const db = require('../../database/db');

module.exports = {
  name: 'cowoncy',
  aliases: ['cash', 'balance', 'bal', 'money'],
  description: 'يعرض رصيدك',
  category: 'economy',
  async execute(message) {
    const bal = db.getBalance(message.author.id);
    const embed = mainEmbed()
      .setAuthor({ name: `${message.author.username}`, iconURL: message.author.displayAvatarURL() })
      .setDescription(`${e('cowoncy')} **رصيدك:** ${bal.toLocaleString()} كوين`);
    return message.reply({ embeds: [embed] });
  },
};
