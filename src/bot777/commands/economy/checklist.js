'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');
const db = require('../../database/db');

module.exports = {
  name: 'checklist',
  aliases: ['tasks'],
  description: 'قائمة المهام اليومية',
  category: 'economy',
  async execute(message) {
    const u = db.getUser(message.author.id);
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const dailyDone = now - Number(u.last_daily || 0) < day;
    const embed = mainEmbed()
      .setTitle(`${e('checklist')} Checklist`)
      .setDescription(
        [
          `${dailyDone ? '✅' : '⬜'} Daily (\`777daily\`)`,
          `⬜ Hunt (\`777hunt\`)`,
          `⬜ Pray (\`777pray\`)`,
          `⬜ Wheel (\`777wheel\`)`,
        ].join('\n'),
      );
    return message.reply({ embeds: [embed] });
  },
};
