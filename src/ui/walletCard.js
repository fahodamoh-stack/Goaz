'use strict';

// The wallet surface as the same row card as the rest of the bot: Arabic title,
// one fact per row with the value in a pill on the far side. Values come from
// the member's own profile; a value the profile does not hold reads as not set.
const { MessageFlags } = require('discord.js');
const { card, statRow } = require('./cardMessage');
const { label } = require('./fieldEmoji');

const NOT_SET = 'مش متظبط';

function num(value) {
  return Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-US') : NOT_SET;
}

function walletCard({ guild, name, profile }) {
  const container = card({
    accent: 0x2b2d31,
    title: 'المحفظة',
    subtitle: name || NOT_SET,
    parts: [
      statRow(label(guild, 'balance', 'الرصيد'), `${num(profile?.balance)} كوين`),
      statRow(label(guild, 'streak', 'سلسلة الديلي'), `${num(profile?.dailyStreak)} يوم`),
      statRow(label(guild, 'shifts', 'الشيفتات'), num(profile?.workCount)),
      statRow(label(guild, 'items', 'أصناف المتجر'), num(profile?.itemsCount)),
    ],
  });
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

module.exports = { walletCard };
