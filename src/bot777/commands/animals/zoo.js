'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { ANIMALS, ANIMAL_INFO, RARITIES, rarityInfo } = require('../../utils/animals');

module.exports = {
  name: 'zoo',
  aliases: ['z'],
  description: 'Shows your zoo',
  category: 'animals',
  async execute(message) {
    const rows = db.getAnimals(message.author.id);
    if (!rows.length) {
      return message.reply({ embeds: [errorEmbed('You have no animals yet. Use `777hunt` to catch some!')] });
    }
    const byId = new Map(rows.map((r) => [r.animal_id, r.count]));
    const total = rows.reduce((s, r) => s + r.count, 0);
    const points = rows.reduce((s, r) => {
      const info = ANIMAL_INFO[r.animal_id];
      if (!info) return s;
      return s + r.count * (rarityInfo(info.rarity).points || 1);
    }, 0);

    const embed = mainEmbed()
      .setAuthor({ name: `${message.author.username}'s zoo`, iconURL: message.author.displayAvatarURL() })
      .setDescription(`${e('checklist')} Total animals: **${total}** | Points: **${points}**`);

    for (const r of RARITIES) {
      const list = ANIMALS[r.key];
      const parts = list
        .map((id) => {
          const count = byId.get(id) || 0;
          return count > 0 ? `${e(id)}\`${count}\`` : null;
        })
        .filter(Boolean);
      if (parts.length) {
        embed.addFields({ name: `${e(r.emojiKey)} ${r.name}`, value: parts.join(' '), inline: false });
      }
    }
    return message.reply({ embeds: [embed] });
  },
};
