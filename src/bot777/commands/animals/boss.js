'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { ANIMAL_INFO, rarityInfo } = require('../../utils/animals');

module.exports = {
  name: 'boss',
  aliases: [],
  description: 'حارب البوس',
  category: 'animals',
  cooldown: 60000,
  async execute(message) {
    const team = db.db.prepare('SELECT * FROM teams WHERE user_id=?').get(message.author.id);
    const ids = [team?.slot1, team?.slot2, team?.slot3].filter(Boolean);
    if (!ids.length) return message.reply({ embeds: [errorEmbed('جهّز فريقك الأول: `777team set 1 <animal>`')] });
    let power = 0;
    for (const id of ids) {
      const info = ANIMAL_INFO[id];
      if (info) power += (rarityInfo(info.rarity).points || 1) * 10;
    }
    power += Math.floor(db.getLuck(message.author.id) / 2) + Math.floor(Math.random() * 30);
    const bossHp = 120 + Math.floor(Math.random() * 80);
    const win = power >= bossHp;
    if (win) {
      const coins = 1000 + Math.floor(Math.random() * 1500);
      // Coins + Crate drop are credited together.
      db.grantBattleReward(message.author.id, { coins, items: ['crate'] });
      return message.reply({
        embeds: [
          mainEmbed()
            .setTitle(`${e('boss')} Boss Fight`)
            .setDescription(
              `${e('battle')} قوة فريقك: **${power}**\n${e('boss')} HP البوس: **${bossHp}**\n\n${e('success')} كسبت!\n+${coins} ${e('cowoncy')}\n+1 ${e('crate')} Crate`,
            ),
        ],
      });
    }
    return message.reply({
      embeds: [
        mainEmbed()
          .setTitle(`${e('boss')} Boss Fight`)
          .setDescription(
            `${e('battle')} قوة فريقك: **${power}**\n${e('boss')} HP البوس: **${bossHp}**\n\n${e('error')} البوس غلبك. قوّي فريقك وجرّب تاني!`,
          ),
      ],
    });
  },
};
