'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');
const db = require('../../database/db');

const ITEM_NAMES = {
  lootbox: `${e('lootbox')} Lootbox`,
  crate: `${e('crate')} Crate`,
  essence: `${e('essence')} Essence`,
  ring: `${e('marry')} Ring`,
};

module.exports = {
  name: 'inv',
  aliases: ['inventory', 'bag'],
  description: 'يعرض الحقيبة',
  category: 'animals',
  async execute(message) {
    const items = db.db
      .prepare("SELECT item, count FROM items WHERE user_id=? AND count > 0 AND item NOT LIKE '\\_\\_%' ESCAPE '\\'")
      .all(message.author.id);
    const animals = db.getAnimals(message.author.id);
    const totalAnimals = animals.reduce((s, a) => s + a.count, 0);
    const embed = mainEmbed()
      .setAuthor({ name: `حقيبة ${message.author.username}`, iconURL: message.author.displayAvatarURL() })
      .addFields(
        {
          name: `${e('cowoncy')} الكوينز`,
          value: `${db.getBalance(message.author.id).toLocaleString()}`,
          inline: true,
        },
        { name: `${e('cat')} الحيوانات`, value: `${totalAnimals}`, inline: true },
      );
    const lines = items.length
      ? items.map((r) => `${ITEM_NAMES[r.item] || r.item}: **${r.count}**`).join('\n')
      : 'مفيش عناصر.';
    embed.addFields({ name: `${e('lootbox')} العناصر`, value: lines, inline: false });
    return message.reply({ embeds: [embed] });
  },
};
