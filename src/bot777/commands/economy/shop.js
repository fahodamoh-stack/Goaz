'use strict';
const { e } = require('../../utils/emojis');
const ui = require('../../../ui');

const SHOP = [
  { id: 'lootbox', name: 'Lootbox', price: 1000, emoji: e('lootbox'), desc: 'A box with animals and coins' },
  { id: 'crate', name: 'Crate', price: 3500, emoji: e('crate'), desc: 'A better box with animals and Essence' },
  { id: 'ring', name: 'Ring', price: 5000, emoji: e('marry'), desc: 'A wedding ring (777marry)' },
];

module.exports = {
  name: 'shop',
  aliases: ['store'],
  description: 'Shop',
  category: 'economy',
  async execute(message) {
    const embed = ui.card.single('info', {
      title: 'Shop',
      intro: 'All prices are in coins, buy with `777buy <item> [count]`.',
      sections: SHOP.map((it) => ({
        heading: `${it.name} — ${it.price.toLocaleString()} ${e('cowoncy')}`,
        text: it.desc,
      })),
    });
    return message.reply({ embeds: [embed] });
  },
  SHOP,
};
