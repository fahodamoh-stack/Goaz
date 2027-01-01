'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');

module.exports = {
  name: 'vote',
  aliases: [],
  description: 'Vote link',
  category: 'economy',
  async execute(message) {
    const embed = mainEmbed()
      .setTitle(`${e('vote')} Vote`)
      .setDescription('Thanks for the support! (put the vote link here once the bot is on top.gg)\n\nRight now: no vote link is set.');
    return message.reply({ embeds: [embed] });
  },
};
