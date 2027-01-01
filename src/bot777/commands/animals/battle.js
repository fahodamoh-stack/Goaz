'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { huntAnimals, rarityInfo, ANIMAL_INFO } = require('../../utils/animals');

module.exports = {
  name: 'battle',
  aliases: ['b'],
  description: 'Battle with your animal',
  category: 'animals',
  cooldown: 15000,
  async execute(message) {
    const team = db.db.prepare('SELECT * FROM teams WHERE user_id=?').get(message.author.id);
    const animalId = team?.slot1 || team?.slot2 || team?.slot3;
    if (!animalId)
      return message.reply({ embeds: [errorEmbed('You have no team. Put an animal in it: `777team set 1 <animal>`')] });
    const info = ANIMAL_INFO[animalId];
    if (!info) return message.reply({ embeds: [errorEmbed('That team animal is not known.')] });

    const luck = db.getLuck(message.author.id);
    const enemy = huntAnimals(luck)[0];
    const playerPower =
      (rarityInfo(info.rarity).points || 1) * 10 + Math.floor(Math.random() * 20) + Math.floor(luck / 5);
    const enemyPower = (rarityInfo(enemy.rarityKey).points || 1) * 10 + Math.floor(Math.random() * 20);
    const win = playerPower >= enemyPower;
    let rewardText;
    if (win) {
      const coins = 50 + (rarityInfo(enemy.rarityKey).sell || 25);
      // Coins + XP are credited together.
      db.grantBattleReward(message.author.id, { coins, xp: 10 });
      rewardText = `\n\n${e('success')} You won! +${coins} ${e('cowoncy')} +10 XP`;
    } else {
      rewardText = `\n\n${e('error')} You lost this one. Try again!`;
    }

    const embed = mainEmbed()
      .setTitle(`${e('battle')} Battle`)
      .setDescription(
        `${e(info.id)} **${info.name}** (your power: ${playerPower})\n⚔️ vs\n${enemy.emoji} **${enemy.name}** (their power: ${enemyPower})${rewardText}`,
      );
    return message.reply({ embeds: [embed] });
  },
};
