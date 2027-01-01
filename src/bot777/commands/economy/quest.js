'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');

module.exports = {
  name: 'quest',
  aliases: [],
  description: 'Quests',
  category: 'economy',
  async execute(message) {
    const embed = mainEmbed()
      .setTitle(`${e('quest')} Quests`)
      .setDescription('The full quest system is coming soon.\nFor now see `777checklist` for the daily quests.');
    return message.reply({ embeds: [embed] });
  },
};
