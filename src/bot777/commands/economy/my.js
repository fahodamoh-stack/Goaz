'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');
const db = require('../../database/db');

module.exports = {
  name: 'my',
  aliases: ['profile', 'me'],
  description: 'Your profile',
  category: 'economy',
  async execute(message) {
    const u = db.getUser(message.author.id);
    const animals = db.getAnimals(message.author.id);
    const totalAnimals = animals.reduce((s, a) => s + a.count, 0);
    const embed = mainEmbed()
      .setAuthor({ name: `${message.author.username}`, iconURL: message.author.displayAvatarURL() })
      .setTitle(`${e('info')} Your profile`)
      .addFields(
        { name: `${e('cowoncy')} Coins`, value: `${Number(u.cowoncy).toLocaleString()}`, inline: true },
        { name: `${e('pray')} Luck`, value: `${u.luck}/100`, inline: true },
        { name: `${e('level')} Level`, value: `${u.level} (XP: ${u.xp})`, inline: true },
        { name: `${e('cat')} Animals`, value: `${totalAnimals}`, inline: true },
        { name: `${e('daily')} Daily streak`, value: `${u.daily_streak || 0}`, inline: true },
      );
    return message.reply({ embeds: [embed] });
  },
};
