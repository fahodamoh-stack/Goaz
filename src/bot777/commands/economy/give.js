'use strict';
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require('discord.js');
const { e } = require('../../utils/emojis');
const { errorEmbed, successEmbed, warnEmbed } = require('../../utils/embed');
const lang = require('../../utils/lang');
const db = require('../../database/db');

module.exports = {
  name: 'give',
  aliases: ['transfer'],
  description: 'Send coins to a member',
  category: 'economy',
  async execute(message, args, client) {
    const target =
      message.mentions.users.first() ||
      (args[0] && /^\d{15,20}$/.test(args[0]) ? await client.users.fetch(args[0]).catch(() => null) : null);
    const amount = Number(args.find((a) => /^\d+$/.test(a) && (!target || a !== target.id)));
    if (!target) return message.reply({ embeds: [errorEmbed(lang.invalidUser)] });
    if (target.id === message.author.id) return message.reply({ embeds: [errorEmbed('You cannot send coins to yourself.')] });
    if (target.bot) return message.reply({ embeds: [errorEmbed('You cannot send coins to a bot.')] });
    if (!Number.isInteger(amount) || amount <= 0) return message.reply({ embeds: [errorEmbed(lang.invalidAmount)] });

    const bal = db.getBalance(message.author.id);
    if (bal < amount) return message.reply({ embeds: [errorEmbed(lang.notEnoughCoins)] });

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('give_yes').setLabel('Confirm').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('give_no').setLabel('Cancel').setStyle(ButtonStyle.Danger),
    );
    const msg = await message.reply({
      embeds: [
        warnEmbed(`Are you sure you want to send **${amount.toLocaleString()}** ${e('cowoncy')} to <@${target.id}>?`),
      ],
      components: [row],
    });

    const collector = msg.createMessageComponentCollector({ componentType: ComponentType.Button, time: 30000 });
    let settled = false;
    collector.on('collect', async (i) => {
      if (i.user.id !== message.author.id)
        return i.reply({ content: `${e('warning')} That button is not yours.`, ephemeral: true });
      // A double-click on Confirm must never run two transfers.
      if (settled) return;
      settled = true;
      if (i.customId === 'give_no') {
        collector.stop('cancel');
        return i.update({ embeds: [errorEmbed('Transfer cancelled.')], components: [] });
      }
      const res = db.transferCoins(message.author.id, target.id, amount);
      collector.stop('done');
      if (!res.ok) return i.update({ embeds: [errorEmbed(lang.notEnoughCoins)], components: [] });
      return i.update({
        embeds: [successEmbed('Sent', lang.gave(message.author.id, target.id, amount))],
        components: [],
      });
    });
    collector.on('end', async (_, reason) => {
      if (reason === 'time') {
        try {
          await msg.edit({
            components: [
              new ActionRowBuilder().addComponents(row.components.map((b) => ButtonBuilder.from(b).setDisabled(true))),
            ],
          });
        } catch {
          /* best-effort button disable after timeout */
        }
      }
    });
  },
};
