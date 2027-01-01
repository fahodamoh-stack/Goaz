'use strict';

// The boost thank-you, in text.
//
// Same rules as every other surface: Arabic, one alignment, one fact per line
// in a fixed order, one number format, emojis from the field resolver, and no
// image or arrow glyph anywhere. Values come from the guild at runtime; a
// value the guild does not have reads as not set.
const { MessageFlags } = require('discord.js');
const { emojiFor, label } = require('../ui/fieldEmoji');
const { card, statRow, detailRow } = require('../ui/cardMessage');

const NOT_SET = 'not set';

// Discord's own boost milestones. The next tier line only appears while there
// is a next tier to reach.
const TIER_REQUIREMENTS = [2, 7, 14];

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString('en-US') : NOT_SET;
}

function nextTierLine(currentBoosts) {
  const target = TIER_REQUIREMENTS.find((needed) => currentBoosts < needed);
  if (!target) return null;
  return `${target - currentBoosts} more boosts`;
}

function perkNames(app, guild) {
  // Perk names are the ones he configured, read from the guild where possible.
  const configured = app?.config?.boostPerks || app?.settings?.boostPerks || [];
  const names = configured
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      const roleId = entry?.roleId || entry?.id;
      if (roleId) {
        const role = guild?.roles?.cache?.get(String(roleId));
        return role?.name || null;
      }
      return entry?.name || null;
    })
    .filter(Boolean);
  return names.length ? names.join(' · ') : NOT_SET;
}

function buildBoostThanks(app, guild, member) {
  const boosts = Number(guild?.premiumSubscriptionCount || 0);
  const tier = Number(guild?.premiumTier || 0);
  const name = member?.displayName || member?.user?.username || NOT_SET;
  const next = nextTierLine(boosts);

  // The perks paragraph: one line per perk he configured, each with its own
  // emoji. Nothing invented; an empty config reads as not set.
  const perks = perkNames(app, guild);
  const perkLines =
    perks === NOT_SET
      ? [`${emojiFor(guild, 'status')} ${NOT_SET}`]
      : perks.split(' · ').map((perk, i) => `${emojiFor(guild, ['boosts', 'rank', 'level', 'status'][i % 4])} ${perk}`);

  const parts = [detailRow(perkLines.join('\n'))];
  parts.push(statRow(label(guild, 'level', 'Boost level'), tier ? String(tier) : NOT_SET));
  parts.push(statRow(label(guild, 'boosts', 'Total boosts'), num(boosts)));
  if (next) parts.push(statRow(label(guild, 'rank', 'Next level'), next));

  const container = card({
    accent: 0x8b7bff,
    title: 'Thanks for the boost',
    subtitle: `**${name}** boosted the server`,
    parts,
  });

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

module.exports = { buildBoostThanks, TIER_REQUIREMENTS, nextTierLine, perkNames };
