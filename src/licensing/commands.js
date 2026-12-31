'use strict';

// /license - the in-Discord surface for plans, activation and the owner's
// licence tools. The same work is available to a dashboard through
// app.licensing (activate, deactivate, generate, revoke, extend, listKeys,
// listServers), so this file only formats answers.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const { isAdmin } = require('../utils/permissions');
const { infoEmbed, successEmbed, errorEmbed, warningEmbed } = require('../utils/embedStyle');
const { warn } = require('../utils/errors');
const keys = require('./keys');

const EPH = MessageFlags.Ephemeral;
const MAX_LINES = 12;

const REASONS = {
  'bad-format': 'That does not look like a licence key. Keys look like `GOAZ-XXXX-XXXX-XXXX-XXXX`.',
  'bad-checksum': 'That key has a typo in it. Check the last group of four characters and try again.',
  'unknown-key': 'That key does not exist. Check it against the key you were sent.',
  revoked: 'That key was revoked, so it cannot be activated.',
  'already-revoked': 'That key was already revoked.',
  'in-use-elsewhere': 'That key is already active on another server.',
  'no-licence': 'This server has no licence key.',
  'no-guild': 'Run this inside a server.',
  'bad-plan': 'Pick a paid plan (Pro).',
  'bad-days': 'Give a number of days greater than zero.',
  'too-many-days': 'That is more than ten years of days.',
  'no-target': 'Give either a key or a server id.',
  disabled: 'Licensing is turned off in this build, so every feature is open.',
  'no-provider': 'No payment provider is connected yet, so there is nothing to buy from here.',
  'provider-failed': 'The payment provider did not return a checkout link.',
  'provider-error': 'The payment provider failed. Try again later.',
};

/**
 * @param {unknown} ms
 * @returns {string}
 */
function when(ms) {
  const value = Number(ms) || 0;
  if (!value) return 'never';
  return `<t:${Math.floor(value / 1000)}:D> (<t:${Math.floor(value / 1000)}:R>)`;
}

/**
 * @param {any} interaction
 * @param {any} payload
 * @returns {Promise<any>}
 */
function reply(interaction, payload) {
  return interaction.reply({ allowedMentions: { parse: [] }, flags: EPH, ...payload });
}

/**
 * @param {any} interaction
 * @param {any} licensing
 * @returns {boolean}
 */
function canManageServer(interaction, licensing) {
  if (licensing.isOwnerMember(interaction.member)) return true;
  try {
    return isAdmin(interaction.member, { settings: { role: () => null }, config: {} });
  } catch (_err) {
    // isAdmin only needs settings.role(); a build without it still lets the
    // server owner through, which is the check that matters.
    return false;
  }
}

/**
 * @param {any} licensing
 * @param {string} guildId
 * @param {any} guild
 * @returns {string}
 */
function statusBody(licensing, guildId, guild) {
  const state = licensing.resolve(guildId, { guild });
  const plan = licensing.planInfo(state.plan);
  const lines = [`**Plan:** ${plan.label}`];

  if (state.status === 'owner' || state.status === 'disabled') {
    lines.push('Every feature is unlocked, with no expiry.');
  } else if (state.status === 'active') {
    lines.push(`**Renews/expires:** ${when(state.expiresAt)}`, `**Days left:** ${state.daysLeft}`);
  } else if (state.status === 'grace') {
    lines.push(
      `**Expired:** ${when(state.expiresAt)}`,
      `**Grace ends:** ${when(state.graceEndsAt)} - ${plan.label} features still work until then.`,
    );
  } else if (state.status === 'expired') {
    lines.push(`**Expired:** ${when(state.expiresAt)}`, 'This server is back on the Free plan.');
  } else if (state.status === 'revoked') {
    lines.push('**Licence:** revoked.', 'This server is back on the Free plan.');
  } else if (state.status === 'orphaned') {
    lines.push('**Licence:** the saved key no longer exists.', 'This server is back on the Free plan.');
  } else {
    lines.push('No licence key on this server.');
  }

  if (state.prefix && state.status !== 'free') {
    lines.push(`**Key:** \`${state.prefix}…\` (id \`${state.keyId}\`)`);
  }

  const included = licensing.featuresFor(state.valid ? state.plan : 'free');
  const locked = licensing.lockedFor(state.valid ? state.plan : 'free');
  if (included.length) lines.push('', `**Included:** ${included.map((f) => f.label).join(', ')}`);
  if (locked.length) {
    lines.push(
      `**Locked:** ${locked.map((f) => `${f.label} (${licensing.planInfo(f.tier).label})`).join(', ')}`,
      'Unlock with `/license activate key:<your key>` - see `/license plans`.',
    );
  }
  return lines.join('\n');
}

/**
 * @param {any} licensing
 * @returns {string}
 */
function plansBody(licensing) {
  const ids = ['free', 'pro'];
  const lines = [];
  ids.forEach((id, index) => {
    const plan = licensing.describePlan(id);
    const price = plan.priceLabel ? ` - ${plan.priceLabel}` : '';
    lines.push(`**${plan.label}**${price}`, plan.summary);
    const modules = plan.features.filter((f) => f.group === 'module').map((f) => f.label);
    const extras = plan.features.filter((f) => f.group !== 'module').map((f) => f.label);
    if (modules.length) lines.push(`Modules: ${modules.join(', ')}`);
    if (extras.length) lines.push(`Also: ${extras.join(', ')}`);
    if (index < ids.length - 1) lines.push('');
  });
  return lines.join('\n');
}

/**
 * @param {any} app
 * @param {any} interaction
 * @returns {Promise<any>}
 */
async function handleLicenseCommand(app, interaction) {
  const licensing = app && app.licensing;
  if (!licensing) return reply(interaction, { content: 'Licensing is not available in this build.' });

  const guildId = interaction.guildId || (interaction.guild && interaction.guild.id) || null;
  const guild = interaction.guild || null;
  const actorId = (interaction.user && interaction.user.id) || '';
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'status') {
    return reply(interaction, {
      embeds: [infoEmbed(statusBody(licensing, guildId, guild), 'Plan and licence')],
    });
  }

  if (sub === 'plans') {
    return reply(interaction, { embeds: [infoEmbed(plansBody(licensing), 'Plans')] });
  }

  if (sub === 'activate') {
    if (!canManageServer(interaction, licensing)) {
      return reply(interaction, { content: "You don't have permission!" });
    }
    const raw = interaction.options.getString('key', true);
    const result = licensing.activate(raw, { guildId, guild, actorId });
    if (!result.ok) {
      const extra =
        result.reason === 'in-use-elsewhere'
          ? `\nIt is active on ${result.guildIds.map((id) => `\`${id}\``).join(', ')}; a ${result.planLabel} key covers ${result.maxServers} server(s). Ask for it to be released there first, or ask for a key with more servers.`
          : '';
      return reply(interaction, {
        embeds: [
          errorEmbed(`${REASONS[result.reason] || 'That key could not be activated.'}${extra}`, 'Not activated'),
        ],
      });
    }
    const state = result.state || licensing.resolve(guildId, { guild });
    const lines = [`**${result.planLabel}** is now active on this server.`, `Expires: ${when(state.expiresAt)}`];
    if (result.replaced) lines.push(`Replaced the previous key (id \`${result.replaced.keyId}\`).`);
    if (result.already) lines.push('That key was already active here - nothing changed.');
    const unlocked = licensing.featuresFor(result.plan);
    if (unlocked.length) lines.push('', `Unlocked: ${unlocked.map((f) => f.label).join(', ')}`);
    return reply(interaction, { embeds: [successEmbed(lines.join('\n'), 'Licence activated')] });
  }

  if (sub === 'deactivate') {
    if (!canManageServer(interaction, licensing)) {
      return reply(interaction, { content: "You don't have permission!" });
    }
    const result = licensing.deactivate(guildId, { actorId });
    if (!result.ok) {
      return reply(interaction, {
        embeds: [errorEmbed(REASONS[result.reason] || 'Nothing to deactivate.', 'Not deactivated')],
      });
    }
    return reply(interaction, {
      embeds: [
        warningEmbed(
          [
            `The key ending \`…${result.prefix}\` is released from this server and can be activated on another one.`,
            'This server is back on the Free plan until a key is activated here again.',
          ].join('\n'),
          'Licence released',
        ),
      ],
    });
  }

  if (sub === 'purchase') {
    // Buying is a conversation with the owner, not a checkout: the button sends
    // him who asked, which server and which plan, and the buyer is told he will
    // be contacted.
    const chosen = interaction.options.getString('plan');
    if (chosen && app.sales) {
      return app.sales.handleBuyInteraction(app, interaction, chosen);
    }
    const lines = [
      '**Pro** - $5 / month. Every module, server backups, 24/7 voice, and the bot brand mark removed.',
      '',
      '**The whole bot** - $45 once. Fully programmed, set up on your server, yours to keep.',
      '',
      'Press a button and the owner gets your Discord, your server and the plan you picked. He sends the licence key himself.',
    ];
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('buy:pro').setLabel('Buy Pro - $5/month').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('buy:bot').setLabel('Buy the whole bot - $45').setStyle(ButtonStyle.Secondary),
    );
    return reply(interaction, { embeds: [infoEmbed(lines.join('\n'), 'Buy Goaz')], components: [row] });
  }

  // Everything below is owner-only: the bot owner, not the owner of the server
  // the bot sits in (on a customer's copy that person is the customer).
  if (!licensing.isBotOwner(interaction.member)) {
    return reply(interaction, { content: "You don't have permission!" });
  }

  if (sub === 'generate') {
    const plan = interaction.options.getString('plan', true);
    const days = interaction.options.getInteger('days');
    const count = interaction.options.getInteger('count');
    const note = interaction.options.getString('note');
    const result = licensing.generate({ plan, termDays: days || undefined, count: count || 1, note, actorId });
    if (!result.ok) {
      return reply(interaction, {
        embeds: [errorEmbed(REASONS[result.reason] || 'Could not create the key.', 'Not created')],
      });
    }
    const body = result.keys.map((k) => `\`${k.key}\``).join('\n');
    const lines = [
      `${result.keys.length} ${result.planLabel} key(s), ${result.termDays} days each:`,
      '',
      body,
      '',
      'Copy them now: keys are stored hashed, so this is the only time they are shown.',
    ];
    if (result.keys[0].note) lines.push('', `Note: ${result.keys[0].note}`);
    // A 64-character key is a pain to send by hand; when the site is set up,
    // print a claim link per key that carries it.
    const siteUrl = String((licensing.settings && licensing.settings.siteUrl) || '').replace(/\/+$/, '');
    if (siteUrl) {
      lines.push('', 'Claim links:');
      for (const k of result.keys) lines.push(`${siteUrl}/claim?key=${encodeURIComponent(k.key)}`);
    }
    return reply(interaction, {
      embeds: [successEmbed(lines.join('\n'), 'Keys created')],
    });
  }

  if (sub === 'revoke') {
    const raw = interaction.options.getString('key', true);
    const reason = interaction.options.getString('reason');
    const result = licensing.revoke(raw, { actorId, reason });
    if (!result.ok) {
      return reply(interaction, {
        embeds: [errorEmbed(REASONS[result.reason] || 'Could not revoke that key.', 'Not revoked')],
      });
    }
    const lines = [`The key ending \`…${result.prefix}\` (${result.planLabel}) is revoked.`];
    lines.push(
      result.affected.length
        ? `Dropped from ${result.affected.length} server(s): ${result.affected.map((id) => `\`${id}\``).join(', ')}.`
        : 'It was not active on any server.',
    );
    return reply(interaction, { embeds: [successEmbed(lines.join('\n'), 'Key revoked')] });
  }

  if (sub === 'list') {
    const all = licensing.listKeys();
    if (!all.length)
      return reply(interaction, { embeds: [infoEmbed('No keys yet. `/license generate` makes one.', 'Licence keys')] });
    const shown = all.slice(0, MAX_LINES);
    const lines = shown.map((k) => {
      const state = k.revoked ? 'revoked' : k.servers ? `${k.servers} server(s)` : 'unused';
      return `\`${k.prefix}…\` (\`${k.id}\`) - ${k.planLabel}, ${k.termDays}d, ${state}${k.note ? ` - ${k.note}` : ''}`;
    });
    if (all.length > shown.length) lines.push(`…and ${all.length - shown.length} more.`);
    return reply(interaction, { embeds: [infoEmbed(lines.join('\n'), `Licence keys (${all.length})`)] });
  }

  if (sub === 'servers') {
    const all = licensing.listServers();
    if (!all.length) return reply(interaction, { embeds: [infoEmbed('No server is on a paid plan yet.', 'Servers')] });
    const shown = all.slice(0, MAX_LINES);
    const lines = shown.map(
      (s) => `\`${s.guildId}\` - ${s.planLabel}, ${s.status}, key \`…${s.prefix || '?'}\`, ends ${when(s.expiresAt)}`,
    );
    if (all.length > shown.length) lines.push(`…and ${all.length - shown.length} more.`);
    return reply(interaction, { embeds: [infoEmbed(lines.join('\n'), `Servers on a plan (${all.length})`)] });
  }

  if (sub === 'extend') {
    const raw = interaction.options.getString('key');
    const server = interaction.options.getString('server');
    const days = interaction.options.getInteger('days', true);
    if (raw && !keys.parse(raw).ok) {
      return reply(interaction, { embeds: [errorEmbed(REASONS['bad-format'], 'Not extended')] });
    }
    const result = licensing.extend({ key: raw || undefined, guildId: server || undefined, days, actorId });
    if (!result.ok) {
      return reply(interaction, {
        embeds: [errorEmbed(REASONS[result.reason] || 'Could not extend.', 'Not extended')],
      });
    }
    const lines = [];
    if (result.extended === 0) {
      lines.push(`That key is not active anywhere yet; its term is now ${result.termDays} days.`);
    } else {
      lines.push(`Added ${days} day(s) to ${result.extended} server(s):`);
      for (const row of result.results) lines.push(`\`${row.guildId}\` now ends ${when(row.expiresAt)}`);
    }
    return reply(interaction, { embeds: [successEmbed(lines.join('\n'), 'Licence extended')] });
  }

  try {
    return reply(interaction, { content: 'Unknown subcommand.' });
  } catch (err) {
    warn('licensing', 'unknown /license subcommand', err);
    return undefined;
  }
}

module.exports = { handleLicenseCommand, statusBody, plansBody, REASONS };
