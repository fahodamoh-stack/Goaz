'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { huntAnimals } = require('../../utils/animals');

module.exports = {
  name: 'crate',
  aliases: [],
  description: 'Open a Crate (777crate open)',
  category: 'animals',
  async execute(message, args) {
    const sub = (args[0] || 'open').toLowerCase();
    if (sub !== 'open') return message.reply({ embeds: [errorEmbed('Use: `777crate open`')] });
    const item = db.getItem(message.author.id, 'crate');
    if (!item || item.count <= 0) return message.reply({ embeds: [errorEmbed(`You have no Crate. ${e('crate')}`)] });

    const luck = db.getLuck(message.author.id);
    // better than lootbox
    const animals = [...huntAnimals(Math.min(100, luck + 20)), ...huntAnimals(Math.min(100, luck + 20))];
    const essence = 2 + Math.floor(Math.random() * 4);
    const coins = 300 + Math.floor(Math.random() * 700);
    // Box consumption + every reward land together (or nothing is consumed).
    const opened = db.openContainer(message.author.id, 'crate', { animals: animals.map((a) => a.id), essence, coins });
    if (!opened.ok) return message.reply({ embeds: [errorEmbed(`You have no Crate. ${e('crate')}`)] });

    const lines = animals.map((a) => `${a.rarityEmoji} ${a.emoji} **${a.name}**`);
    const embed = mainEmbed()
      .setTitle(`${e('crate_legendary')} Opened a Crate!`)
      .setDescription(
        `${lines.join('\n')}\n\n${e('cowoncy')} +${coins.toLocaleString()} coins\n${e('essence')} +${essence} Essence`,
      );
    return message.reply({ embeds: [embed] });
  },
};
