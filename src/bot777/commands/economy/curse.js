'use strict';
const { e } = require('../../utils/emojis');
const { successEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { CURSE_COOLDOWN_MS } = require('../../config');

const curseMap = new Map();

module.exports = {
  name: 'curse',
  aliases: ['لعن'],
  description: 'العن حد وقلل حظه (مزاح)',
  category: 'economy',
  cooldown: 5000,
  async execute(message, args, client) {
    const target =
      message.mentions.users.first() ||
      (args[0] && /^\d{15,20}$/.test(args[0]) ? await client.users.fetch(args[0]).catch(() => null) : null);
    if (!target) return message.reply({ embeds: [errorEmbed('منشن الشخص اللي عايز تلعنه.')] });
    if (target.id === message.author.id) return message.reply({ embeds: [errorEmbed('متقدرش تلعن نفسك.')] });
    if (target.bot) return message.reply({ embeds: [errorEmbed('متقدرش تلعن بوت.')] });

    const now = Date.now();
    const last = curseMap.get(message.author.id) || 0;
    const remain = CURSE_COOLDOWN_MS - (now - last);
    if (remain > 0) {
      const ts = Math.floor((last + CURSE_COOLDOWN_MS) / 1000);
      return message.reply({ embeds: [errorEmbed(`${e('cooldown')} استنى شوية قبل اللعنة الجاية <t:${ts}:R>`)] });
    }

    const loss = Math.floor(Math.random() * 3) + 1; // 1-3
    const luck = db.addLuck(target.id, -loss);
    curseMap.set(message.author.id, now);
    return message.reply({
      embeds: [
        successEmbed('لعنة', `${e('curse')} لعنت <@${target.id}> وقللت حظه **-${loss}**! حظه دلوقتي: **${luck}/100**`),
      ],
    });
  },
};
