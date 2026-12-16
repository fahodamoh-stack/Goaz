'use strict';
const { e } = require('../../utils/emojis');
const { errorEmbed, successEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { ANIMAL_INFO } = require('../../utils/animals');

module.exports = {
  name: 'rename',
  aliases: [],
  description: 'سمّي حيوانك (777rename cat ميشو)',
  category: 'animals',
  async execute(message, args) {
    const animal = (args[0] || '').toLowerCase();
    const nick = args.slice(1).join(' ').trim();
    if (!animal || !nick) return message.reply({ embeds: [errorEmbed('استخدم: `777rename <animal> <name>`')] });
    if (!ANIMAL_INFO[animal]) return message.reply({ embeds: [errorEmbed('الحيوان ده مش معروف.')] });
    const owned = db.getAnimals(message.author.id).find((r) => r.animal_id === animal && r.count > 0);
    if (!owned) return message.reply({ embeds: [errorEmbed('معندكش الحيوان ده.')] });
    const clean = nick.slice(0, 24).replace(/[<>@#:`]/g, '');
    db.db.prepare("INSERT INTO items(user_id,item,count) VALUES(?, ?, 1) ON CONFLICT(user_id,item) DO UPDATE SET count=1").run(message.author.id, `__nick_${animal}`);
    db.db.prepare("INSERT INTO items(user_id,item,count) VALUES(?, ?, 1) ON CONFLICT(user_id,item) DO UPDATE SET count=1").run(message.author.id, `__nickval_${animal}_${clean}`);
    // simple store: also keep in a meta item where count encodes nothing, we just store via a separate table-less hack not ideal.
    // Better: use a dedicated small table on the fly.
    db.db.exec("CREATE TABLE IF NOT EXISTS pet_names (user_id TEXT, animal_id TEXT, nick TEXT, PRIMARY KEY(user_id,animal_id))");
    db.db.prepare("INSERT INTO pet_names(user_id,animal_id,nick) VALUES(?,?,?) ON CONFLICT(user_id,animal_id) DO UPDATE SET nick=excluded.nick").run(message.author.id, animal, clean);
    return message.reply({ embeds: [successEmbed('تم', `${e(animal)} تم تسمية **${animal}** باسم **${clean}**.`)] });
  },
};
