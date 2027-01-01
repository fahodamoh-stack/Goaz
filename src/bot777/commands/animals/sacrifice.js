'use strict';
const { e } = require('../../utils/emojis');
const { successEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { ANIMAL_INFO, RARITIES } = require('../../utils/animals');

const ESSENCE_BY_RARITY = { common: 1, uncommon: 2, rare: 5, epic: 12, mythical: 30, legendary: 100 };

module.exports = {
  name: 'sacrifice',
  aliases: ['sac'],
  description: 'Sacrifice animals for Essence',
  category: 'animals',
  async execute(message, args) {
    if (!args.length)
      return message.reply({
        embeds: [
          errorEmbed(
            'Use: `777sacrifice <animal> <count|all>` or `777sacrifice common` (sacrifices every animal of that rarity)',
          ),
        ],
      });
    const rows = db.getAnimals(message.author.id);
    if (!rows.length) return message.reply({ embeds: [errorEmbed('You have no animals.')] });

    const first = args[0].toLowerCase();
    // sacrifice by rarity
    const rarity = RARITIES.find((r) => r.key === first);
    if (rarity) {
      let gained = 0;
      let count = 0;
      const batch = [];
      for (const r of rows) {
        const info = ANIMAL_INFO[r.animal_id];
        if (!info || info.rarity !== rarity.key) continue;
        gained += (ESSENCE_BY_RARITY[rarity.key] || 1) * r.count;
        count += r.count;
        batch.push({ animalId: r.animal_id, count: r.count });
      }
      if (count === 0) return message.reply({ embeds: [errorEmbed('You have no animals of that rarity.')] });
      // Animals + Essence move together or not at all.
      const res = db.sacrificeAnimals(message.author.id, batch, gained);
      if (!res.ok) return message.reply({ embeds: [errorEmbed('You have no animals of that rarity.')] });
      return message.reply({
        embeds: [
          successEmbed(
            'Sacrificed',
            `${e('essence')} Sacrificed **${count}** animals (${rarity.name}) and got **${gained}** Essence.`,
          ),
        ],
      });
    }

    const info = ANIMAL_INFO[first];
    if (!info) return message.reply({ embeds: [errorEmbed('That animal or rarity name is not right.')] });
    const owned = rows.find((r) => r.animal_id === first);
    if (!owned || owned.count <= 0) return message.reply({ embeds: [errorEmbed('You do not have that animal.')] });
    let count = 1;
    if (args[1]) count = args[1].toLowerCase() === 'all' ? owned.count : Math.max(1, parseInt(args[1], 10) || 1);
    count = Math.min(count, owned.count);
    const gained = (ESSENCE_BY_RARITY[info.rarity] || 1) * count;
    const res = db.sacrificeAnimals(message.author.id, [{ animalId: first, count }], gained);
    if (!res.ok) return message.reply({ embeds: [errorEmbed('You do not have that many.')] });
    return message.reply({
      embeds: [
        successEmbed(
          'Sacrificed',
          `${e('essence')} Sacrificed ${e(first)} **${first}** x${count} and got **${gained}** Essence.`,
        ),
      ],
    });
  },
};
