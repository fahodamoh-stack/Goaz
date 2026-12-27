'use strict';
const { e } = require('../../utils/emojis');
const { successEmbed, errorEmbed } = require('../../utils/embed');
const { isCoinAdmin } = require('../../utils/permissions');
const lang = require('../../utils/lang');
const db = require('../../database/db');
const { parseTargetAmount, resolveTarget } = require('../../utils/coinAdmin');

module.exports = {
  name: 'setcoins',
  aliases: ['setcoin'],
  description: 'تعيين رصيد عضو (لإدارة الكوينز فقط)',
  category: 'economy',
  async execute(message, args, client) {
    if (!isCoinAdmin(message.member, message.author.id)) {
      return message.reply({ embeds: [errorEmbed(lang.coinAdminOnly)] });
    }
    const { target, amount } = parseTargetAmount(message, args);
    if (!target) return message.reply({ embeds: [errorEmbed(lang.invalidUser)] });
    if (!Number.isInteger(amount) || amount < 0) return message.reply({ embeds: [errorEmbed(lang.invalidAmount)] });

    const user = await resolveTarget(client, target);
    if (!user) return message.reply({ embeds: [errorEmbed(lang.invalidUser)] });

    // Wallet change + audit-log row commit together.
    const newBal = db.atomic(() => {
      const bal = db.setCoins(user.id, amount);
      db.logCoin(message.author.id, user.id, amount, 'set');
      return bal;
    });

    const embed = successEmbed('تم التعيين', `${e('coins_pile')} ${lang.coinsSet(amount, user.id)}\n\n${e('info')} بواسطة: <@${message.author.id}>`)
      .addFields({ name: 'الوقت', value: `<t:${Math.floor(Date.now()/1000)}:F>`, inline: true });
    return message.reply({ embeds: [embed] });
  },
};
