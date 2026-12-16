'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');

module.exports = {
  name: 'quest',
  aliases: [],
  description: 'المهام',
  category: 'economy',
  async execute(message) {
    const embed = mainEmbed()
      .setTitle(`${e('quest')} المهام`)
      .setDescription('نظام المهام الكامل هيتضاف قريب.\nحالياً شوف `777checklist` للمهام اليومية.');
    return message.reply({ embeds: [embed] });
  },
};
