'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { huntAnimals } = require('../../utils/animals');

module.exports = {
  name: 'lootbox',
  aliases: ['lb'],
  description: 'Open a Lootbox (777lootbox open)',
  category: 'animals',
  async execute(message, args) {
    const sub = (args[0] || 'open').toLowerCase();
    if (sub !== 'open') return message.reply({ embeds: [errorEmbed('Use: `777lootbox open`')] });
    const item = db.getItem(message.author.id, 'lootbox');
    if (!item || item.count <= 0) return message.reply({ embeds: [errorEmbed(`You have no Lootbox. ${e('lootbox')}`)] });

    const luck = db.getLuck(message.author.id);
    const animals = huntAnimals(Math.min(100, luck + 10)); // slight bonus
    const coins = 100 + Math.floor(Math.random() * 300);
    // Box consumption + reward delivery are atomic.
    const opened = db.openContainer(message.author.id, 'lootbox', { animals: animals.map((a) => a.id), coins });
    if (!opened.ok) return message.reply({ embeds: [errorEmbed(`You have no Lootbox. ${e('lootbox')}`)] });

    const lines = animals.map((a) => `${a.rarityEmoji} ${a.emoji} **${a.name}**`);
    const embed = mainEmbed()
      .setTitle(`${e('lootbox')} Opened a Lootbox!`)
      .setDescription(`${lines.join('\n')}\n\n${e('cowoncy')} +${coins.toLocaleString()} coins`);
    return message.reply({ embeds: [embed] });
  },
};
