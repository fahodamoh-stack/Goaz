'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { RARITIES, ANIMALS } = require('../../utils/animals');

module.exports = {
  name: 'zoodex',
  aliases: ['owodex', 'dex'],
  description: 'Shows the animals you have discovered',
  category: 'animals',
  async execute(message) {
    const rows = db.getAnimals(message.author.id);
    const owned = new Set(rows.filter((r) => r.count > 0).map((r) => r.animal_id));
    const totalAll = Object.values(ANIMALS).flat().length;
    const embed = mainEmbed()
      .setAuthor({ name: `Zoodex — ${message.author.username}`, iconURL: message.author.displayAvatarURL() })
      .setDescription(`${e('checklist')} Discovered **${owned.size}/${totalAll}** animals`);

    for (const r of RARITIES) {
      const list = ANIMALS[r.key];
      const line = list.map((id) => (owned.has(id) ? e(id) : '❓')).join(' ');
      embed.addFields({ name: `${e(r.emojiKey)} ${r.name}`, value: line, inline: false });
    }
    return message.reply({ embeds: [embed] });
  },
};
