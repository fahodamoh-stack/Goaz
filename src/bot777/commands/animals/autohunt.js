'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { huntAnimals } = require('../../utils/animals');
const { HUNT_COST } = require('../../config');

module.exports = {
  name: 'autohunt',
  aliases: ['ah'],
  description: 'صيد تلقائي لعدد من المرات (777autohunt 10)',
  category: 'animals',
  cooldown: 30000,
  async execute(message, args) {
    const count = Math.max(1, Math.min(25, parseInt(args[0], 10) || 10));
    const cost = count * HUNT_COST;
    const bal = db.getBalance(message.author.id);
    if (bal < cost)
      return message.reply({
        embeds: [errorEmbed(`محتاج **${cost}** ${e('cowoncy')} عشان ${count} صيدة. رصيدك: ${bal}.`)],
      });
    const luck = db.getLuck(message.author.id);
    let total = 0;
    const summary = {};
    const hunted = [];
    for (let i = 0; i < count; i++) {
      const found = huntAnimals(luck);
      for (const a of found) {
        hunted.push(a.id);
        summary[a.rarityKey] = (summary[a.rarityKey] || 0) + 1;
        total++;
      }
    }
    // One transaction: either the fee is charged and every animal is granted, or nothing.
    const res = db.huntBatch(message.author.id, cost, hunted);
    if (!res.ok)
      return message.reply({
        embeds: [errorEmbed(`محتاج **${cost}** ${e('cowoncy')} عشان ${count} صيدة. رصيدك: ${bal}.`)],
      });
    const lines =
      Object.entries(summary)
        .map(([k, v]) => `${e(k)} ${k}: **${v}**`)
        .join('\n') || 'ولا حاجة';
    const embed = mainEmbed()
      .setTitle(`${e('battle')} Auto Hunt ×${count}`)
      .setDescription(`صرفت **${cost}** ${e('cowoncy')} وصِدت **${total}** حيوان.\n\n${lines}`);
    return message.reply({ embeds: [embed] });
  },
};
