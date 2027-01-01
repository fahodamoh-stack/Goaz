'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');
const db = require('../../database/db');

module.exports = {
  name: 'cowoncy',
  aliases: ['cash', 'balance', 'bal', 'money'],
  description: 'Shows your balance',
  category: 'economy',
  async execute(message) {
    const bal = db.getBalance(message.author.id);
    const embed = mainEmbed()
      .setAuthor({ name: `${message.author.username}`, iconURL: message.author.displayAvatarURL() })
      .setDescription(`${e('cowoncy')} **Your balance:** ${bal.toLocaleString()} coins`);
    return message.reply({ embeds: [embed] });
  },
};
