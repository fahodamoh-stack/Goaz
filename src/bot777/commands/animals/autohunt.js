'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { huntAnimals } = require('../../utils/animals');
const { HUNT_COST } = require('../../config');

module.exports = {
  name: 'autohunt',
  aliases: ['ah'],
  description: 'Hunt automatically a number of times (777autohunt 10)',
  category: 'animals',
  cooldown: 30000,
  async execute(message, args) {
    const count = Math.max(1, Math.min(25, parseInt(args[0], 10) || 10));
    const cost = count * HUNT_COST;
    const bal = db.getBalance(message.author.id);
    if (bal < cost)
      return message.reply({
        embeds: [errorEmbed(`You need **${cost}** ${e('cowoncy')} for ${count} hunts. Your balance: ${bal}.`)],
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
        embeds: [errorEmbed(`You need **${cost}** ${e('cowoncy')} for ${count} hunts. Your balance: ${bal}.`)],
      });
    const lines =
      Object.entries(summary)
        .map(([k, v]) => `${e(k)} ${k}: **${v}**`)
        .join('\n') || 'Nothing';
    const embed = mainEmbed()
      .setTitle(`${e('battle')} Auto Hunt ×${count}`)
      .setDescription(`Spent **${cost}** ${e('cowoncy')} and caught **${total}** animals.\n\n${lines}`);
    return message.reply({ embeds: [embed] });
  },
};
