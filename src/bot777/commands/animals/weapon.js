'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed, errorEmbed, successEmbed } = require('../../utils/embed');
const db = require('../../database/db');

const WEAPONS = {
  weapon_sword: { id: 'weapon_sword', name: 'Sword', emoji: e('weapon_sword'), atk: 10, hp: 0, cost: 2000 },
  weapon_bow: { id: 'weapon_bow', name: 'Bow', emoji: e('weapon_bow'), atk: 8, hp: 2, cost: 2000 },
  weapon_staff: { id: 'weapon_staff', name: 'Staff', emoji: e('weapon_staff'), atk: 7, hp: 5, cost: 2000 },
  weapon_shield: { id: 'weapon_shield', name: 'Shield', emoji: e('weapon_shield'), atk: 2, hp: 12, cost: 2000 },
};

module.exports = {
  name: 'weapon',
  aliases: ['weapons'],
  description: 'عرض/شراء الأسلحة (777weapon buy weapon_sword)',
  category: 'animals',
  async execute(message, args) {
    const sub = (args[0] || 'list').toLowerCase();
    if (sub === 'buy') {
      const id = (args[1] || '').toLowerCase();
      const w = WEAPONS[id];
      if (!w)
        return message.reply({
          embeds: [errorEmbed('استخدم: `777weapon buy <weapon_sword|weapon_bow|weapon_staff|weapon_shield>`')],
        });
      const has = db.db.prepare('SELECT 1 FROM weapons WHERE user_id=? AND weapon_id=?').get(message.author.id, id);
      if (has) return message.reply({ embeds: [errorEmbed('عندك السلاح ده بالفعل.')] });
      // Ownership check, debit and insert are one transaction.
      const res = db.buyWeapon(message.author.id, id, w.cost);
      if (!res.ok) {
        if (res.reason === 'owned') return message.reply({ embeds: [errorEmbed('عندك السلاح ده بالفعل.')] });
        return message.reply({ embeds: [errorEmbed(`رصيدك مش كفاية. السعر: ${w.cost} ${e('cowoncy')}`)] });
      }
      return message.reply({
        embeds: [
          successEmbed(
            'تم الشراء',
            `${w.emoji} اشتريت **${w.name}** بـ ${w.cost} ${e('cowoncy')}. جهّزه بـ \`777equip ${id}\``,
          ),
        ],
      });
    }
    const owned = db.db.prepare('SELECT * FROM weapons WHERE user_id=?').all(message.author.id);
    const lines = Object.values(WEAPONS).map((w) => {
      const mine = owned.find((o) => o.weapon_id === w.id);
      const mark = mine ? (mine.equipped ? '✅ مجهّز' : '👜 عندك') : `${w.cost} ${e('cowoncy')}`;
      return `${w.emoji} **${w.name}** — ${e('attack')} ${w.atk} / ${e('hp')} ${w.hp} — ${mark}`;
    });
    const embed = mainEmbed()
      .setTitle(`${e('weapon_sword')} الأسلحة`)
      .setDescription(lines.join('\n') + '\n\nشراء: `777weapon buy <id>`');
    return message.reply({ embeds: [embed] });
  },
};
