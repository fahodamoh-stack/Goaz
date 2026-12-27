'use strict';
const { e } = require('../../utils/emojis');
const { mainEmbed } = require('../../utils/embed');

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
    const embed = mainEmbed()
      .setTitle(`${e('shop')} المتجر`)
      .setDescription(
        SHOP.map(
          (it, i) =>
            `**${i + 1}.** ${it.emoji} **${it.name}** — ${it.price.toLocaleString()} ${e('cowoncy')}\n${it.desc}\nشراء: \`777buy ${it.id} [عدد]\``,
        ).join('\n\n'),
      );
    return message.reply({ embeds: [embed] });
  },
  SHOP,
};
