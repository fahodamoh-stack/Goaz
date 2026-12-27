'use strict';
const { e } = require('../../utils/emojis');
const { successEmbed, errorEmbed } = require('../../utils/embed');
const db = require('../../database/db');
const { PRAY_COOLDOWN_MS, PRAY_MIN, PRAY_MAX } = require('../../config');

const prayMap = new Map();

module.exports = {
  name: 'pray',
  aliases: ['صل'],
  description: 'صلّي عشان تزود حظك',
  category: 'economy',
  cooldown: 5000,
  async execute(message) {
    const now = Date.now();
    const last = prayMap.get(message.author.id) || 0;
    const remain = PRAY_COOLDOWN_MS - (now - last);
    if (remain > 0) {
      const ts = Math.floor((last + PRAY_COOLDOWN_MS) / 1000);
      return message.reply({ embeds: [errorEmbed(`${e('cooldown')} صليت قريب. تقدر تصلي تاني <t:${ts}:R>`)] });
    }
    const gain = Math.floor(Math.random() * (PRAY_MAX - PRAY_MIN + 1)) + PRAY_MIN;
    const luck = db.addLuck(message.author.id, gain);
    prayMap.set(message.author.id, now);
    return message.reply({
      embeds: [successEmbed('صلاة', `${e('pray')} صليت وكسبت **+${gain}** حظ! حظك دلوقتي: **${luck}/100**`)],
    });
  },
};
