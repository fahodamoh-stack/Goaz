'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { huntAnimals } = require('../../utils/animals');
const { HUNT_COST, HUNT_COOLDOWN_MS } = require('../../config');

module.exports = {
  name: 'hunt',
  aliases: ['h'],
  description: 'اصطياد حيوانات',
  category: 'animals',
  cooldown: HUNT_COOLDOWN_MS,
  async execute(message) {
    const bal = db.getBalance(message.author.id);
    if (bal < HUNT_COST) {
      return message.reply({
        embeds: [errorEmbed(`معندكش كوينز كفاية للصيد. تكلفة الصيد: **${HUNT_COST}** ${e('cowoncy')}`)],
      });
    }
    const luck = db.getLuck(message.author.id);
    const found = huntAnimals(luck);
    // Charge and all hunted animals commit together (no charge without the animals).
    const res = db.huntBatch(
      message.author.id,
      HUNT_COST,
      found.map((a) => a.id),
    );
    if (!res.ok) {
      return message.reply({
        embeds: [errorEmbed(`معندكش كوينز كفاية للصيد. تكلفة الصيد: **${HUNT_COST}** ${e('cowoncy')}`)],
      });
    }

    const lines = found.map((a) => `${a.rarityEmoji} ${a.emoji} **${a.name}** (${a.rarityName})`);
    const embed = mainEmbed()
      .setAuthor({ name: `${message.author.username} — صيد`, iconURL: message.author.displayAvatarURL() })
      .setDescription(`${e('battle')} خرجت تصيد ودفعت **${HUNT_COST}** ${e('cowoncy')}\n\n${lines.join('\n')}`)
      .setFooter({ text: `الحظ: ${luck}/100 | عدد الحيوانات: ${found.length}` });
    return message.reply({ embeds: [embed] });
  },
};
