'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');

module.exports = {
  name: 'vote',
  aliases: [],
  description: 'لينك التصويت',
  category: 'economy',
  async execute(message) {
    const embed = mainEmbed()
      .setTitle(`${e('vote')} تصويت`)
      .setDescription('شكراً لدعمك! (حط لينك التصويت هنا لما البوت يبقى على top.gg)\n\nحالياً: مفيش لينك تصويت متسجل.');
    return message.reply({ embeds: [embed] });
  },
};
