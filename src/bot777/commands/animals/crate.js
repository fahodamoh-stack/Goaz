'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { huntAnimals } = require('../../utils/animals');

module.exports = {
  name: 'crate',
  aliases: [],
  description: 'افتح Crate (777crate open)',
  category: 'animals',
  async execute(message, args) {
    const sub = (args[0] || 'open').toLowerCase();
    if (sub !== 'open') return message.reply({ embeds: [errorEmbed('استخدم: `777crate open`')] });
    const item = db.getItem(message.author.id, 'crate');
    if (!item || item.count <= 0) return message.reply({ embeds: [errorEmbed(`معندكش Crate. ${e('crate')}`)] });

    db.db.prepare('UPDATE items SET count = count - 1 WHERE user_id=? AND item=?').run(message.author.id, 'crate');
    const luck = db.getLuck(message.author.id);
    // better than lootbox
    const animals = [...huntAnimals(Math.min(100, luck + 20)), ...huntAnimals(Math.min(100, luck + 20))];
    for (const a of animals) db.giveAnimal(message.author.id, a.id, 1);
    const essence = 2 + Math.floor(Math.random() * 4);
    db.addItem(message.author.id, 'essence', essence);
    const coins = 300 + Math.floor(Math.random() * 700);
    db.addCoins(message.author.id, coins);

    const lines = animals.map((a) => `${a.rarityEmoji} ${a.emoji} **${a.name}**`);
    const embed = mainEmbed()
      .setTitle(`${e('crate_legendary')} فتحت Crate!`)
      .setDescription(`${lines.join('\n')}\n\n${e('cowoncy')} +${coins.toLocaleString()} كوين\n${e('essence')} +${essence} Essence`);
    return message.reply({ embeds: [embed] });
  },
};
