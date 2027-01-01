'use strict';
const { e } = require('../../utils/emojis');
const { successEmbed, errorEmbed } = require('../../utils/embed');
const { isCoinAdmin } = require('../../utils/permissions');
const lang = require('../../utils/lang');
const db = require('../../database/db');
const { parseTargetAmount, resolveTarget } = require('../../utils/coinAdmin');

module.exports = {
  name: 'removecoins',
  aliases: ['removecoin', 'takecoins'],
  description: 'Remove coins from a member (coin admins only)',
  category: 'economy',
  async execute(message, args, client) {
    if (!isCoinAdmin(message.member, message.author.id)) {
      return message.reply({ embeds: [errorEmbed(lang.coinAdminOnly)] });
    }
    const { target, amount } = parseTargetAmount(message, args);
    if (!target) return message.reply({ embeds: [errorEmbed(lang.invalidUser)] });
    if (!Number.isInteger(amount) || amount <= 0) return message.reply({ embeds: [errorEmbed(lang.invalidAmount)] });

    const user = await resolveTarget(client, target);
    if (!user) return message.reply({ embeds: [errorEmbed(lang.invalidUser)] });

    // Wallet change + audit-log row commit together.
    const res = db.atomic(() => {
      const out = db.removeCoins(user.id, amount);
      db.logCoin(message.author.id, user.id, out.taken, 'remove');
      return out;
    });

    const embed = successEmbed(
      'Removed',
      `${e('coins_pile')} ${lang.coinsRemoved(res.taken, user.id, res.balance)}\n\n${e('info')} by: <@${message.author.id}>`,
    ).addFields({ name: 'Time', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true });
    return message.reply({ embeds: [embed] });
  },
};
