'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { huntAnimals, rarityInfo, ANIMAL_INFO } = require('../../utils/animals');

module.exports = {
  name: 'battle',
  aliases: ['b'],
  description: 'حارب بحيوانك',
  category: 'animals',
  cooldown: 15000,
  async execute(message) {
    const team = db.db.prepare('SELECT * FROM teams WHERE user_id=?').get(message.author.id);
    const animalId = team?.slot1 || team?.slot2 || team?.slot3;
    if (!animalId) return message.reply({ embeds: [errorEmbed('معندكش فريق. حط حيوان في فريقك: `777team set 1 <animal>`')] });
    const info = ANIMAL_INFO[animalId];
    if (!info) return message.reply({ embeds: [errorEmbed('حيوان الفريق مش معروف.')] });

    const luck = db.getLuck(message.author.id);
    const enemy = huntAnimals(luck)[0];
    const playerPower = (rarityInfo(info.rarity).points || 1) * 10 + Math.floor(Math.random() * 20) + Math.floor(luck / 5);
    const enemyPower = (rarityInfo(enemy.rarityKey).points || 1) * 10 + Math.floor(Math.random() * 20);
    const win = playerPower >= enemyPower;
    let rewardText = '';
    if (win) {
      const coins = 50 + (rarityInfo(enemy.rarityKey).sell || 25);
      db.addCoins(message.author.id, coins);
      db.db.prepare('UPDATE users SET xp = xp + 10 WHERE id=?').run(message.author.id);
      rewardText = `\n\n${e('success')} كسبت! +${coins} ${e('cowoncy')} +10 XP`;
    } else {
      rewardText = `\n\n${e('error')} خسرت المرة دي. جرّب تاني!`;
    }

    const embed = mainEmbed()
      .setTitle(`${e('battle')} معركة`)
      .setDescription(`${e(info.id)} **${info.name}** (قوتك: ${playerPower})\n⚔️ ضد\n${enemy.emoji} **${enemy.name}** (قوته: ${enemyPower})${rewardText}`);
    return message.reply({ embeds: [embed] });
  },
};
