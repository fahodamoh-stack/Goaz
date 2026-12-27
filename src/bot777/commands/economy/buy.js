'use strict';
const { e } = require('../../utils/emojis');
const { errorEmbed, successEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { SHOP } = require('./shop');

module.exports = {
  name: 'buy',
  aliases: [],
  description: 'شراء من المتجر',
  category: 'economy',
  async execute(message, args) {
    const id = (args[0] || '').toLowerCase();
    if (!id) return message.reply({ embeds: [errorEmbed('استخدم: `777buy <item> [count]` (شوف `777shop`)')] });
    const item = SHOP.find((x) => x.id === id || x.name.toLowerCase() === id);
    if (!item) return message.reply({ embeds: [errorEmbed('العنصر ده مش موجود في المتجر.')] });
    const count = Math.max(1, Math.min(100, parseInt(args[1], 10) || 1));
    const total = item.price * count;
    // Debit + inventory grant happen in one transaction (no item without payment).
    const res = db.buyItem(message.author.id, item.id, count, total);
    if (!res.ok)
      return message.reply({
        embeds: [errorEmbed(`رصيدك مش كفاية. محتاج **${total.toLocaleString()}** ${e('cowoncy')}`)],
      });
    return message.reply({
      embeds: [
        successEmbed(
          'تم الشراء',
          `${item.emoji} اشتريت **${item.name}** x${count} بـ **${total.toLocaleString()}** ${e('cowoncy')}`,
        ),
      ],
    });
  },
};
