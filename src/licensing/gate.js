'use strict';

// The one place a paid feature is refused. A command that is sold calls
//
//   if (!(await requireFeature(app, interaction, 'games'))) return;
//
// and this module asks app.licensing what the server's plan includes. It never
// compares plans itself, so the tier a feature belongs to lives only in
// src/licensing/plans.js (or config.json -> licensing.featurePlans).

const { MessageFlags } = require('discord.js');
const { warningEmbed, errorEmbed } = require('../utils/embedStyle');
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
 * @param {any} interaction
 * @param {any} embed
 * @returns {Promise<void>}
 */
async function replyWith(interaction, embed) {
  const payload = { embeds: [embed], flags: EPH, allowedMentions: { parse: [] } };
  try {
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload);
    else await interaction.reply(payload);
  } catch (_err) {
    // the interaction expired; the command still does not run
  }
}

/**
 * Returns true when the server may use the feature. When it may not, it sends
 * the locked notice and returns false.
 *
 * Fails closed: if the licensing module is missing or throws, the paid feature
 * is refused with a plain message rather than unlocked by accident.
 *
 * @param {any} app
 * @param {any} interaction
 * @param {string} featureKey
 * @returns {Promise<boolean>}
 */
async function requireFeature(app, interaction, featureKey) {
  try {
    const licensing = app && app.licensing;
    if (!licensing || typeof licensing.check !== 'function') {
      // Without the licensing module there is no way to tell a paid server from
      // a free one. Refuse rather than hand out a paid feature by accident.
      warn('licensing', `no licensing module in this build: refusing "${featureKey}"`);
      await replyWith(
        interaction,
        errorEmbed('The licence check is not available in this build, so this feature is closed.', 'Not available'),
      );
      return false;
    }
    const guildId = interaction.guildId || (interaction.guild && interaction.guild.id) || null;
    const decision = licensing.check(guildId, featureKey, { guild: interaction.guild });
    if (decision.allowed) return true;
    const payload = lockedPayload(decision);
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload);
    else await interaction.reply(payload);
    return false;
  } catch (err) {
    // A broken licence check must not unlock what it is there to protect.
    warn('licensing', `the gate for "${featureKey}" failed - refusing it`, err);
    await replyWith(
      interaction,
      errorEmbed('The licence check failed, so this feature is closed for now.', 'Not available'),
    );
    return false;
  }
}

module.exports = { requireFeature, lockedPayload };
