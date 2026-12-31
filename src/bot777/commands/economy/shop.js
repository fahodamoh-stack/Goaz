'use strict';
const { e } = require('../../utils/emojis');
const ui = require('../../../ui');

const SHOP = [
  { id: 'lootbox', name: 'Lootbox', price: 1000, emoji: e('lootbox'), desc: 'صندوق فيه حيوانات وكوينز' },
  { id: 'crate', name: 'Crate', price: 3500, emoji: e('crate'), desc: 'صندوق أحسن فيه حيوانات و Essence' },
  { id: 'ring', name: 'Ring', price: 5000, emoji: e('marry'), desc: 'خاتم للجواز (777marry)' },
];

module.exports = {
  name: 'shop',
  aliases: ['store'],
  description: 'المتجر',
  category: 'economy',
  async execute(message) {
    const embed = ui.card.single('info', {
      title: 'المتجر',
      intro: 'كل الأسعار بالكوينز، والشراء بـ `777buy <item> [count]`.',
      sections: SHOP.map((it) => ({
        heading: `${it.name} — ${it.price.toLocaleString()} ${e('cowoncy')}`,
        text: it.desc,
      })),
    });
    return message.reply({ embeds: [embed] });
  },
  SHOP,
};
