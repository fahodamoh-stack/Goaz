'use strict';

// The one place a paid feature is refused. A command that is sold calls
//
//   if (!(await requireFeature(app, interaction, 'games'))) return;
//
// and this module asks app.licensing what the server's plan includes. It never
// compares plans itself, so the tier a feature belongs to lives only in
// src/licensing/plans.js (or config.json -> licensing.featurePlans).

const { MessageFlags } = require('discord.js');
const { warningEmbed } = require('../utils/embedStyle');
const { warn } = require('../utils/errors');

const EPH = MessageFlags.Ephemeral;

/**
 * @param {number} ms
 * @returns {string}
 */
function timestamp(ms) {
  const seconds = Math.floor((Number(ms) || 0) / 1000);
  return seconds > 0 ? `<t:${seconds}:D>` : 'unknown';
}

/**
 * @param {any} decision result of app.licensing.check()
 * @returns {any}
 */
function lockedPayload(decision) {
  const feature = decision.feature || {};
  const required = decision.requiredPlan || {};
  const state = decision.state || {};
  const lines = [];
  if (feature.summary) lines.push(feature.summary);

  if (state.status === 'expired') {
    lines.push(`The ${state.planLabel} licence for this server ended on ${timestamp(state.expiresAt)}.`);
  } else if (state.status === 'revoked') {
    lines.push('The licence for this server was revoked.');
  } else if (state.status === 'orphaned') {
    lines.push('The licence key saved for this server no longer exists.');
  } else {
    lines.push('This server is on the Free plan.');
  }

  lines.push(
    '',
    `**${feature.label || 'This'}** is part of **${required.label || 'a paid'}**.`,
    'Nothing was changed: the free plan keeps working as it is, and nothing on this server is lost.',
    '',
    'To unlock it: `/license activate key:<your key>`',
    'See the plans: `/license plans`',
  );

  return {
    embeds: [warningEmbed(lines.join('\n'), `${feature.label || 'This feature'} is locked`)],
    flags: EPH,
    allowedMentions: { parse: [] },
  };
}

/**
 * Returns true when the server may use the feature. When it may not, it sends
 * the locked notice and returns false.
 *
 * Fails open: if licensing itself throws, the command runs rather than the bot
 * refusing a feature over a bug in the licence code.
 *
 * @param {any} app
 * @param {any} interaction
 * @param {string} featureKey
 * @returns {Promise<boolean>}
 */
async function requireFeature(app, interaction, featureKey) {
  try {
    const licensing = app && app.licensing;
    if (!licensing || typeof licensing.check !== 'function') return true;
    const guildId = interaction.guildId || (interaction.guild && interaction.guild.id) || null;
    const decision = licensing.check(guildId, featureKey, { guild: interaction.guild });
    if (decision.allowed) return true;
    const payload = lockedPayload(decision);
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload);
    else await interaction.reply(payload);
    return false;
  } catch (err) {
    warn('licensing', `the gate for "${featureKey}" failed - running the command anyway`, err);
    return true;
  }
}

module.exports = { requireFeature, lockedPayload };
