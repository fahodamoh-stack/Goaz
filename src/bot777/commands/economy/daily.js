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
    const now = Date.now();
    // Cooldown re-check, streak update and reward credit run in one transaction,
    // so two concurrent "777daily" messages cannot both claim.
    const res = db.claimDailyIfReady(message.author.id, {
      dayMs: DAY,
      now,
      compute: ({ streak: prevStreak, last: prevLast }) => {
        const prev = Number(prevLast || 0);
        const streak = now - prev < DAY * 2 ? Number(prevStreak || 0) + 1 : 1;
        const base = Math.floor(Math.random() * (DAILY_MAX - DAILY_MIN + 1)) + DAILY_MIN;
        const bonus = Math.min(streak, 10) * DAILY_STREAK_BONUS;
        return { amount: base + bonus, streak };
      },
    });
    if (!res.ok) {
      const next = res.next || Math.floor((now + DAY) / 1000);
      return message.reply({ embeds: [errorEmbed(lang.dailyAlready(next))] });
    }

    const embed = successEmbed(
      'المكافأة اليومية',
      `${e('daily')} ${lang.dailyClaimed(res.amount, res.streak, res.balance)}`,
    );
    return message.reply({ embeds: [embed] });
  },
};
