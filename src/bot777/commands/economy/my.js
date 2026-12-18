'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');
const db = require('../../database/db');

module.exports = {
  name: 'my',
  aliases: ['profile', 'me'],
  description: 'ملفك الشخصي',
  category: 'economy',
  async execute(message) {
    const u = db.getUser(message.author.id);
    const animals = db.getAnimals(message.author.id);
    const totalAnimals = animals.reduce((s, a) => s + a.count, 0);
    const embed = mainEmbed()
      .setAuthor({ name: `${message.author.username}`, iconURL: message.author.displayAvatarURL() })
      .setTitle(`${e('info')} ملفك`)
      .addFields(
        { name: `${e('cowoncy')} الكوينز`, value: `${Number(u.cowoncy).toLocaleString()}`, inline: true },
        { name: `${e('pray')} الحظ`, value: `${u.luck}/100`, inline: true },
        { name: `${e('level')} اللفل`, value: `${u.level} (XP: ${u.xp})`, inline: true },
        { name: `${e('cat')} الحيوانات`, value: `${totalAnimals}`, inline: true },
        { name: `${e('daily')} ستريك daily`, value: `${u.daily_streak || 0}`, inline: true },
      );
    return message.reply({ embeds: [embed] });
  },
};
