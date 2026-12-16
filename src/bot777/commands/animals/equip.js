'use strict';
const { e } = require('../../utils/emojis');
const { errorEmbed, successEmbed, mainEmbed } = require('../../utils/embed');
const db = require('../../database/db');

const WEAPONS = {
  weapon_sword:  { id: 'weapon_sword',  name: 'Sword',  emoji: e('weapon_sword'),  atk: 10, hp: 0 },
  weapon_bow:    { id: 'weapon_bow',    name: 'Bow',    emoji: e('weapon_bow'),    atk: 8,  hp: 2 },
  weapon_staff:  { id: 'weapon_staff',  name: 'Staff',  emoji: e('weapon_staff'),  atk: 7,  hp: 5 },
  weapon_shield: { id: 'weapon_shield', name: 'Shield', emoji: e('weapon_shield'), atk: 2,  hp: 12 },
};

module.exports = {
  name: 'equip',
  aliases: [],
  description: 'جهّز سلاح (777equip weapon_sword)',
  category: 'animals',
  WEAPONS,
  async execute(message, args) {
    const id = (args[0] || '').toLowerCase();
    if (!id) return message.reply({ embeds: [errorEmbed('استخدم: `777equip <weapon_sword|weapon_bow|weapon_staff|weapon_shield>`')] });
    const w = WEAPONS[id];
    if (!w) return message.reply({ embeds: [errorEmbed('سلاح مش معروف.')] });
    const owned = db.db.prepare('SELECT * FROM weapons WHERE user_id=? AND weapon_id=?').get(message.author.id, id);
    if (!owned) return message.reply({ embeds: [errorEmbed('معندكش السلاح ده. اشتريه/اصنعه الأول.')] });
    db.db.prepare('UPDATE weapons SET equipped=0 WHERE user_id=?').run(message.author.id);
    db.db.prepare('UPDATE weapons SET equipped=1 WHERE user_id=? AND weapon_id=?').run(message.author.id, id);
    return message.reply({ embeds: [successEmbed('تم التجهيز', `${w.emoji} جهّزت **${w.name}**.`)] });
  },
};
