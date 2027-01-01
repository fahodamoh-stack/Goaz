'use strict';
const { e } = require('../../utils/emojis');
const { successEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { CURSE_COOLDOWN_MS } = require('../../config');

const curseMap = new Map();

module.exports = {
  name: 'curse',
  aliases: ['لعن'],
  description: 'Curse someone and cut their luck (for fun)',
  category: 'economy',
  cooldown: 5000,
  async execute(message, args, client) {
    const target =
      message.mentions.users.first() ||
      (args[0] && /^\d{15,20}$/.test(args[0]) ? await client.users.fetch(args[0]).catch(() => null) : null);
    if (!target) return message.reply({ embeds: [errorEmbed('Mention the person you want to curse.')] });
    if (target.id === message.author.id) return message.reply({ embeds: [errorEmbed('You cannot curse yourself.')] });
    if (target.bot) return message.reply({ embeds: [errorEmbed('You cannot curse a bot.')] });

    const now = Date.now();
    const last = curseMap.get(message.author.id) || 0;
    const remain = CURSE_COOLDOWN_MS - (now - last);
    if (remain > 0) {
      const ts = Math.floor((last + CURSE_COOLDOWN_MS) / 1000);
      return message.reply({ embeds: [errorEmbed(`${e('cooldown')} Wait a bit before the next curse <t:${ts}:R>`)] });
    }

    const loss = Math.floor(Math.random() * 3) + 1; // 1-3
    const luck = db.addLuck(target.id, -loss);
    curseMap.set(message.author.id, now);
    return message.reply({
      embeds: [
        successEmbed('Curse', `${e('curse')} You cursed <@${target.id}> and cut their luck by **-${loss}**! Their luck now: **${luck}/100**`),
      ],
    });
  },
};
