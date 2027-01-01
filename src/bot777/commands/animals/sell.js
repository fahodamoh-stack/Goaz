'use strict';
const { e } = require('../../utils/emojis');
const { successEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { ANIMAL_INFO, rarityInfo } = require('../../utils/animals');

module.exports = {
  name: 'sell',
  aliases: [],
  description: 'Sell animals (777sell <animal> <count|all> | 777sell all)',
  category: 'animals',
  async execute(message, args) {
    if (!args.length)
      return message.reply({ embeds: [errorEmbed('Use: `777sell <animal> <count|all>` or `777sell all`')] });

    const rows = db.getAnimals(message.author.id);
    if (!rows.length) return message.reply({ embeds: [errorEmbed('You have no animals to sell.')] });

    if (args[0].toLowerCase() === 'all') {
      let total = 0;
      let count = 0;
      const batch = [];
      for (const r of rows) {
        const info = ANIMAL_INFO[r.animal_id];
        if (!info) continue;
        total += (rarityInfo(info.rarity).sell || 10) * r.count;
        count += r.count;
        batch.push({ animalId: r.animal_id, count: r.count });
      }
      if (count === 0) return message.reply({ embeds: [errorEmbed('You have no animals to sell.')] });
      // All-or-nothing: either every stack is taken and paid for, or nothing moves.
      const res = db.sellAnimals(message.author.id, batch, total);
      if (!res.ok) return message.reply({ embeds: [errorEmbed('You have no animals to sell.')] });
      return message.reply({
        embeds: [
          successEmbed('Sold', `${e('coins_pile')} Sold **${count}** animals for **${total.toLocaleString()}** coins.`),
        ],
      });
    }

    const name = args[0].toLowerCase();
    const info = ANIMAL_INFO[name];
    if (!info) return message.reply({ embeds: [errorEmbed('Write the animal name correctly (example: `777sell cat 2`).')] });
    const owned = rows.find((r) => r.animal_id === name);
    if (!owned || owned.count <= 0) return message.reply({ embeds: [errorEmbed('You do not have that animal.')] });

    let count = 1;
    if (args[1]) {
      if (args[1].toLowerCase() === 'all') count = owned.count;
      else count = Math.max(1, parseInt(args[1], 10) || 1);
    }
    count = Math.min(count, owned.count);
    const price = (rarityInfo(info.rarity).sell || 10) * count;
    const res = db.sellAnimals(message.author.id, [{ animalId: name, count }], price);
    if (!res.ok) return message.reply({ embeds: [errorEmbed('You do not have that many.')] });
    return message.reply({
      embeds: [
        successEmbed(
          'Sold',
          `${e('coins_pile')} Sold ${e(name)} **${name}** x${count} for **${price.toLocaleString()}** coins.`,
        ),
      ],
    });
  },
};
