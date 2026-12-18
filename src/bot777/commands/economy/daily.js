'use strict';
const { e } = require('../../utils/emojis');
const { successEmbed, errorEmbed } = require('../../utils/embed');
const lang = require('../../utils/lang');
const db = require('../../database/db');
const { DAILY_MIN, DAILY_MAX, DAILY_STREAK_BONUS } = require('../../config');

const DAY = 24 * 60 * 60 * 1000;

module.exports = {
  name: 'daily',
  aliases: [],
  description: 'المكافأة اليومية',
  category: 'economy',
  cooldown: 5000,
  async execute(message) {
    const u = db.getUser(message.author.id);
    const now = Date.now();
    const last = Number(u.last_daily || 0);
    if (now - last < DAY) {
      const next = Math.floor((last + DAY) / 1000);
      return message.reply({ embeds: [errorEmbed(lang.dailyAlready(next))] });
    }

    let streak = Number(u.daily_streak || 0);
    if (now - last < DAY * 2) streak += 1; else streak = 1;
    const base = Math.floor(Math.random() * (DAILY_MAX - DAILY_MIN + 1)) + DAILY_MIN;
    const bonus = Math.min(streak, 10) * DAILY_STREAK_BONUS;
    const amount = base + bonus;

    const updated = db.claimDaily(message.author.id, amount, streak);
    const embed = successEmbed('المكافأة اليومية', `${e('daily')} ${lang.dailyClaimed(amount, streak, updated.cowoncy)}`);
    return message.reply({ embeds: [embed] });
  },
};
