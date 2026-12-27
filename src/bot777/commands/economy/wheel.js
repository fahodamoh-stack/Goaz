'use strict';
const { e } = require('../../utils/emojis');
const { errorEmbed, mainEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { WHEEL_COOLDOWN_MS, WHEEL_COST } = require('../../config');

const PRIZES = [
  {
    key: 'coins',
    label: '500 كوين',
    weight: 28,
    run: (id) => {
      db.addCoins(id, 500);
      return `+500 ${e('cowoncy')}`;
    },
  },
  {
    key: 'coins2',
    label: '1500 كوين',
    weight: 12,
    run: (id) => {
      db.addCoins(id, 1500);
      return `+1500 ${e('cowoncy')}`;
    },
  },
  {
    key: 'lootbox',
    label: 'صندوق Lootbox',
    weight: 15,
    run: (id) => {
      db.addItem(id, 'lootbox', 1);
      return `+1 ${e('lootbox')} Lootbox`;
    },
  },
  {
    key: 'crate',
    label: 'Crate',
    weight: 8,
    run: (id) => {
      db.addItem(id, 'crate', 1);
      return `+1 ${e('crate')} Crate`;
    },
  },
  {
    key: 'luck',
    label: 'دفعة حظ +10',
    weight: 12,
    run: (id) => {
      const l = db.addLuck(id, 10);
      return `+10 ${e('pray')} حظ (حظك ${l}/100)`;
    },
  },
  {
    key: 'essence',
    label: 'Essence',
    weight: 10,
    run: (id) => {
      db.addItem(id, 'essence', 3);
      return `+3 ${e('essence')} Essence`;
    },
  },
  { key: 'nothing', label: 'حظ أوفر المرة دي', weight: 15, run: () => `ولا حاجة ${e('warning')}` },
];

function pickPrize() {
  const total = PRIZES.reduce((s, p) => s + p.weight, 0);
  let r = Math.random() * total;
  for (const p of PRIZES) {
    r -= p.weight;
    if (r <= 0) return p;
  }
  return PRIZES[PRIZES.length - 1];
}

module.exports = {
  name: 'wheel',
  aliases: ['spin', 'عجلة'],
  description: 'لف عجلة الحظ (مرة يومياً مجاني، أو ادفع 1000 كوين)',
  category: 'economy',
  cooldown: 5000,
  async execute(message, args) {
    const id = message.author.id;
    const now = Date.now();
    const last = db.wheelLast(id);
    const free = now - last >= WHEEL_COOLDOWN_MS;
    const wantPaid = args[0] && ['spin', 'again', 'paid', 'لفة'].includes(args[0].toLowerCase());

    if (!free && !wantPaid) {
      const ts = Math.floor((last + WHEEL_COOLDOWN_MS) / 1000);
      return message.reply({
        embeds: [
          errorEmbed(
            `${e('cooldown')} لفّيت العجلة النهاردة. ارجع <t:${ts}:R>\nأو اكتب \`777wheel spin\` عشان تلف بـ **${WHEEL_COST}** ${e('cowoncy')}`,
          ),
        ],
      });
    }

    const prize = pickPrize();
    let result = '';
    if (!free && wantPaid) {
      // Paid spin: the debit and the prize grant commit in the same transaction.
      const paid = db.spendCoins(id, WHEEL_COST, () => {
        result = prize.run(id);
        return { ok: true };
      });
      if (!paid.ok) {
        return message.reply({
          embeds: [errorEmbed(`معندكش كوينز كفاية. اللفة الإضافية بتكلف **${WHEEL_COST}** ${e('cowoncy')}`)],
        });
      }
    } else {
      // Free daily spin: cooldown marker + prize are written atomically.
      try {
        db.atomic(() => {
          db.setWheelLast(id, now);
          result = prize.run(id);
        });
      } catch {
        return message.reply({ embeds: [errorEmbed('حصلت مشكلة في العجلة. جرّب تاني.')] });
      }
    }
    const embed = mainEmbed()
      .setTitle(`${e('lottery')} عجلة الحظ`)
      .setDescription(`🎡 العجلة بتلف...\n\n**وقفت على:** ${prize.label}\n**الجائزة:** ${result}`)
      .setFooter({ text: free ? 'لفة مجانية يومية' : `لفة مدفوعة (-${WHEEL_COST})` });
    return message.reply({ embeds: [embed] });
  },
};
