'use strict';
const { e } = require('../../utils/emojis');
const { successEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { ANIMAL_INFO, RARITIES } = require('../../utils/animals');

const ESSENCE_BY_RARITY = { common:1, uncommon:2, rare:5, epic:12, mythical:30, legendary:100 };

module.exports = {
  name: 'sacrifice',
  aliases: ['sac'],
  description: 'ضحّي بحيوانات عشان تاخد Essence',
  category: 'animals',
  async execute(message, args) {
    if (!args.length) return message.reply({ embeds: [errorEmbed('استخدم: `777sacrifice <animal> <count|all>` أو `777sacrifice common` (يضحّي بكل حيوانات الندرة دي)')] });
    const rows = db.getAnimals(message.author.id);
    if (!rows.length) return message.reply({ embeds: [errorEmbed('معندكش حيوانات.')] });

    const first = args[0].toLowerCase();
    // sacrifice by rarity
    const rarity = RARITIES.find((r) => r.key === first);
    if (rarity) {
      let gained = 0; let count = 0;
      for (const r of rows) {
        const info = ANIMAL_INFO[r.animal_id];
        if (!info || info.rarity !== rarity.key) continue;
        if (db.takeAnimal(message.author.id, r.animal_id, r.count)) {
          gained += (ESSENCE_BY_RARITY[rarity.key] || 1) * r.count;
          count += r.count;
        }
      }
      if (count === 0) return message.reply({ embeds: [errorEmbed('معندكش حيوانات من الندرة دي.')] });
      db.addItem(message.author.id, 'essence', gained);
      return message.reply({ embeds: [successEmbed('تمت التضحية', `${e('essence')} ضحّيت بـ **${count}** حيوان (${rarity.name}) وخدت **${gained}** Essence.`)] });
    }

    const info = ANIMAL_INFO[first];
    if (!info) return message.reply({ embeds: [errorEmbed('اسم الحيوان/الندرة مش صح.')] });
    const owned = rows.find((r) => r.animal_id === first);
    if (!owned || owned.count <= 0) return message.reply({ embeds: [errorEmbed('معندكش الحيوان ده.')] });
    let count = 1;
    if (args[1]) count = args[1].toLowerCase() === 'all' ? owned.count : Math.max(1, parseInt(args[1],10)||1);
    count = Math.min(count, owned.count);
    if (!db.takeAnimal(message.author.id, first, count)) return message.reply({ embeds: [errorEmbed('معندكش العدد ده.')] });
    const gained = (ESSENCE_BY_RARITY[info.rarity] || 1) * count;
    db.addItem(message.author.id, 'essence', gained);
    return message.reply({ embeds: [successEmbed('تمت التضحية', `${e('essence')} ضحّيت بـ ${e(first)} **${first}** x${count} وخدت **${gained}** Essence.`)] });
  },
};
