'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  LabelBuilder,
  ModalBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { quick, success, scheduleDelete, timings } = require('../utils/reply');
const { isAdmin } = require('../utils/permissions');
const { takeDuration, formatDuration, MAX_TIMEOUT_MS } = require('../utils/time');
const { needTarget, guardHierarchy, fail, finish } = require('./helpers');
const mod = require('../moderation/moderation');
const { sendModerationDm, recordTimeout, guildIconUrl } = require('../moderation/dmEmbeds');
const { resolveEmojiText } = require('../utils/emoji');
const { warnCard, warningsCard } = require('../ui/moderationCards');
const { warn } = require('../utils/errors');

const cat = 'Moderation';
const reasonOf = (args, from) => args.slice(from).join(' ') || 'No reason provided';
const audit = (message, reason) => `${message.author.id}: ${reason}`.slice(0, 500);

// Warn escalation (owner rules):
// - 1st warn: warning only; tell them next warn gives a timeout.
// - 2nd warn: timeout for 1 minute.
// - 3rd warn (and above): wipe member's levels/coins/inventory and remove admin/management roles.
const WARN_TIMEOUT_1M_MS = 60 * 1000;

function managementRoleIds(app) {
  const ids = new Set();
  const roles = app.config.roles || {};
  for (const k of [
    'admin',
    'support',
    'escalation',
    'levelManager',
    'staffManagerRole',
    'shopManagerRole',
    'coinsManagerRole',
  ]) {
    if (roles[k]) ids.add(String(roles[k]));
  }
  const perms = app.config.permissions || {};
  for (const arr of [perms.roleManagerRoles]) {
    if (Array.isArray(arr)) for (const id of arr) if (id) ids.add(String(id));
  }
  for (const k of ['coinsManagerRole', 'staffManagerRole', 'shopManagerRole']) {
    if (perms[k]) ids.add(String(perms[k]));
  }
  // also include any configured roleManagers from settings
  for (const id of app.settings.roleManagers || []) if (id) ids.add(String(id));
  return [...ids].filter(Boolean);
}

async function wipeMemberPunishment(app, { guild, member, moderator, channel, total }) {
  if (!guild || !member) return { coinsReset: 0, rolesRemoved: 0, levelsReset: false };

  // Reset coins
  const coinsBefore = app.coins.balance(guild.id, member.id);
  app.coins.set(guild.id, member.id, 0);

  // Reset levels/xp/messages/voice progress and remove level roles
  const levelRoleIds = new Set(
    Object.values(app.settings.levelSystem?.levelRoles || app.config.levelSystem?.levelRoles || {}).filter(Boolean),
  );
  for (const key of ['levelPermanent', 'max']) {
    const id = app.settings.role(key);
    if (id) levelRoleIds.add(id);
  }
  // delete level record
  if (typeof app.store.deletePath === 'function') {
    app.store.deletePath(`levels.${guild.id}.${member.id}`);
  } else {
    app.store.setPath(`levels.${guild.id}.${member.id}`, undefined);
  }
  // clear any voice session
  if (app.levels && app.levels.sessions) {
    app.levels.sessions.delete(`${guild.id}:${member.id}`);
  }

  // Reset inventory / other per-user stored data
  for (const root of ['inventories', 'shopPurchases', 'afk']) {
    if (typeof app.store.deletePath === 'function') app.store.deletePath(`${root}.${guild.id}.${member.id}`);
  }

  // Remove admin/management roles + level roles (anything manageable)
  const toRemove = new Set([...managementRoleIds(app), ...levelRoleIds]);
  let rolesRemoved = 0;
  for (const roleId of toRemove) {
    if (!roleId || !member.roles?.cache?.has(roleId)) continue;
    try {
      await member.roles.remove(roleId, `Warn #${total} punishment`);
      rolesRemoved += 1;
    } catch (err) {
      warn('moderation', `warn punishment could not remove role ${roleId} from ${member.id}`, err);
    }
  }

  await mod.logModeration(app, {
    guild,
    moderator,
    target: { id: member.id },
    command: 'warn',
    reason: `Automatic punishment on warning #${total}: reset coins/levels/data and removed management roles`,
    channel,
    extra: `Coins reset: ${coinsBefore} | Roles removed: ${rolesRemoved}`,
  });

  return { coinsReset: coinsBefore, rolesRemoved, levelsReset: true };
}

async function escalateWarn(app, { guild, member, total, moderator, channel }) {
  // 2nd warn: 1 minute timeout
  if (total === 2) {
    if (!member || typeof member.timeout !== 'function') return { action: 'warn2', timedOut: false };
    try {
      await member.timeout(WARN_TIMEOUT_1M_MS, `Automatic: ${total} warnings`);
      recordTimeout(app, guild.id, member.id);
      await sendModerationDm(app, {
        guild,
        member,
        kind: 'timeout',
        reason: `Reached ${total} warnings`,
        durationMs: WARN_TIMEOUT_1M_MS,
      });
      await mod.logModeration(app, {
        guild,
        moderator,
        target: { id: member.id },
        command: 'time out',
        reason: `Automatic: ${total} warnings (1 minute)`,
        channel,
      });
      return { action: 'warn2', timedOut: true };
    } catch (err) {
      warn('moderation', `automatic 1m timeout after ${total} warnings failed for ${member.id}`, err);
      return { action: 'warn2', timedOut: false };
    }
  }

  // 3rd warn: punishment (destructive wipe is disabled by default; enable via config.warnPunishment.wipeOnThird)
  if (total >= 3) {
    const wipeEnabled = app?.config?.warnPunishment?.wipeOnThird === true;
    if (!wipeEnabled) {
      await mod.logModeration(app, {
        guild,
        moderator,
        target: { id: member.id },
        command: 'warn',
        reason: `Automatic warning #${total}: limit reached (auto wipe/role removal disabled)`,
        channel,
      });
      return { action: 'warn3', wipe: { coinsReset: 0, rolesRemoved: 0, skipped: true } };
    }
    const wipe = await wipeMemberPunishment(app, { guild, member, moderator, channel, total });
    try {
      await sendModerationDm(app, {
        guild,
        user: member.user || { id: member.id },
        kind: 'warn',
        reason: `Reached ${total} warnings: your admin/management roles, levels, coins, and saved data were reset.`,
        total,
      });
    } catch {
      /* DM failure must not abort the punishment flow */
    }
    return { action: 'warn3', wipe };
  }

  return { action: 'warn1' };
}

const ban = {
  name: 'ban',
  category: cat,
  description: 'Ban a member (mention / reply / ID / name).',
  usage: 'ban <member> [reason]',
  userPerm: 'BanMembers',
  botPerms: ['BanMembers'],
  cooldown: 'moderation',
  async run(ctx) {
    const { message, args } = ctx;
    const t = await needTarget(ctx);
    if (!t || !(await guardHierarchy(ctx, t))) return;
    const reason = reasonOf(args, t.consumed);
    // DM first: a banned user may no longer be reachable through the guild.
    await sendModerationDm(ctx.app, { guild: message.guild, user: t.user, kind: 'ban', reason });
    try {
      await message.guild.members.ban(t.user, { reason: audit(message, reason) });
    } catch (err) {
      return fail(message, err, 'Ban');
    }
    await finish(ctx, { text: `Banned <@${t.id}> — ${reason}`, target: t, command: 'ban', reason });
  },
};

const unban = {
  name: 'unban',
  category: cat,
  description: 'Unban a user by ID, mention or name.',
  usage: 'unban <id|name> [reason]',
  userPerm: 'BanMembers',
  botPerms: ['BanMembers'],
  cooldown: 'moderation',
  async run(ctx) {
    const { message, args } = ctx;
    let id = null;
    let consumed = 1;
    const first = args[0] || '';
    const m = first.match(/^<@!?(\d+)>$/) || first.match(/^(\d{15,20})$/);
    if (m) id = m[1];
    else if (first) {
      const bans = await message.guild.bans.fetch().catch(() => null);
      const found =
        bans &&
        [...bans.values()].find(
          (b) =>
            b.user.username.toLowerCase() === first.toLowerCase() || b.user.tag?.toLowerCase() === first.toLowerCase(),
        );
      if (found) id = found.user.id;
    }
    if (!id) return quick(message, 'Give the banned user ID, mention or name.');
    const reason = reasonOf(args, consumed);
    try {
      await message.guild.bans.remove(id, audit(message, reason));
    } catch (err) {
      return fail(message, err, 'Unban');
    }
    await sendModerationDm(ctx.app, { guild: message.guild, user: { id }, kind: 'unban', reason });
    await finish(ctx, { text: `Unbanned <@${id}>`, target: { id, user: { id } }, command: 'unban', reason });
  },
};

const kick = {
  name: 'كيك',
  category: cat,
  description: 'Kick a member.',
  usage: 'كيك <member> [reason]',
  userPerm: 'KickMembers',
  botPerms: ['KickMembers'],
  cooldown: 'moderation',
  async run(ctx) {
    const { message, args } = ctx;
    const t = await needTarget(ctx, { requireMember: true });
    if (!t || !(await guardHierarchy(ctx, t))) return;
    const reason = reasonOf(args, t.consumed);
    // DM first: a kicked user leaves the guild immediately.
    await sendModerationDm(ctx.app, { guild: message.guild, member: t.member, kind: 'kick', reason });
    try {
      await t.member.kick(audit(message, reason));
    } catch (err) {
      return fail(message, err, 'Kick');
    }
    await finish(ctx, { text: `Kicked <@${t.id}> — ${reason}`, target: t, command: 'كيك', reason });
  },
};

const timeout = {
  name: 'تايم',
  category: cat,
  description:
    'Timeout a member (default 10 minutes). Duration: 30s, 10m, 10h, 2d, 1h30m — or a bare number = minutes (e.g. 10). Units: s/sec/ثانية, m/min/دقيقة, h/ساعة, d/يوم.',
  usage: 'تايم <member> [10m|10h|10|1h30m] [reason]',
  userPerm: 'ModerateMembers',
  botPerms: ['ModerateMembers'],
  cooldown: 'moderation',
  async run(ctx) {
    const { message, args } = ctx;
    const t = await needTarget(ctx, { requireMember: true });
    if (!t || !(await guardHierarchy(ctx, t))) return;
    const rest = args.slice(t.consumed);
    // Any normal duration works: 10m / 10h / 45 / 1.5h / 1h30m — a bare number means minutes.
    const { ms: given, consumed } = takeDuration(rest, { defaultUnit: 'm' });
    const ms = given || 10 * 60 * 1000;
    if (ms > MAX_TIMEOUT_MS) return quick(message, 'The maximum timeout is 28 days.');
    const reason = reasonOf(rest, consumed);
    try {
      await t.member.timeout(ms, audit(message, reason));
    } catch (err) {
      return fail(message, err, 'Time out');
    }
    recordTimeout(ctx.app, message.guild.id, t.id);
    await sendModerationDm(ctx.app, {
      guild: message.guild,
      member: t.member,
      kind: 'timeout',
      reason,
      durationMs: ms,
    });
    await finish(ctx, {
      text: `Timed out <@${t.id}> for ${formatDuration(ms)} - ${reason}`,
      target: t,
      command: 'time out',
      reason,
      extra: `Duration: ${formatDuration(ms)}`,
    });
  },
};

const untimeout = {
  name: 'انتايم',
  category: cat,
  description: 'Remove a member timeout.',
  usage: 'انتايم <member>',
  userPerm: 'ModerateMembers',
  botPerms: ['ModerateMembers'],
  cooldown: 'moderation',
  async run(ctx) {
    const { message, args } = ctx;
    const t = await needTarget(ctx, { requireMember: true });
    if (!t || !(await guardHierarchy(ctx, t))) return;
    const reason = reasonOf(args, t.consumed);
    try {
      await t.member.timeout(null, audit(message, reason));
    } catch (err) {
      return fail(message, err, 'Untimeout');
    }
    await sendModerationDm(ctx.app, { guild: message.guild, member: t.member, kind: 'untimeout', reason });
    await finish(ctx, { text: `Removed the timeout from <@${t.id}>`, target: t, command: 'untimeout', reason });
  },
};

const warnCmd = {
  // Canonical name is the original Arabic one; `warn` stays as an alias so the
  // rename introduced in b33232e keeps working for anyone already using it.
  name: 'وارن',
  aliases: ['warn'],
  category: cat,
  description: 'Warn a member.',
  usage: 'وارن <member> [reason]',
  userPerm: 'ModerateMembers',
  cooldown: 'moderation',
  async run(ctx) {
    const { app, message, args } = ctx;
    if (app.settings.warnsEnabled === false)
      return quick(message, 'The warning system is off. Use `/warn on` to turn it on.');
    const t = await needTarget(ctx, { requireMember: true });
    if (!t || !(await guardHierarchy(ctx, t))) return;
    const reason = reasonOf(args, t.consumed);
    const { total } = mod.addWarning(app, message.guild.id, t.id, message.author.id, reason);

    // The DM is the record card: the reason in the moderator's own words, the
    // count, and the next step on the ladder. No sentence is glued together
    // here, so nothing has to be reworded per warning number.
    await sendModerationDm(app, {
      guild: message.guild,
      user: t.user,
      kind: 'warn',
      reason,
      total,
    });

    const esc = await escalateWarn(app, {
      guild: message.guild,
      member: t.member,
      total,
      moderator: message.author,
      channel: message.channel,
    });

    let extraText = '';
    if (total === 1) {
      extraText = ' — ⚠️ Warning: the next one is a timeout.';
    } else if (total === 2) {
      extraText = esc.timedOut
        ? ' — a one-minute timeout was applied (second warning).'
        : ' — second warning (could not apply the timeout).';
    } else if (total >= 3) {
      const w = esc.wipe || {};
      if (w.skipped) {
        extraText = ' — warning recorded (no data wipe, no automatic role removal).';
      } else {
        extraText = ` — warning penalty applied: data and staff roles reset (${w.rolesRemoved || 0} roles).`;
      }
    }

    const record = await warnCard({
      guild: message.guild,
      user: t.user,
      name: t.member?.displayName || t.user?.username || String(t.id),
      moderator: message.author,
      reason,
      total,
      timeoutApplied: Boolean(esc.timedOut),
    });
    await finish(ctx, {
      payload: record,
      target: t,
      command: 'warn',
      reason,
      extra: extraText || undefined,
    });
  },
};

// Warnings panel (mirrors the reference UI): embed with the count and the
// Add / Reverse / Remove buttons, usable only by the staff member who opened it.
function warningsEmbed(app, guild, target) {
  const list = mod.warningsOf(app, guild.id, target.id);
  const name = target.username || target.displayName || target.id;
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(`Warnings for ${name} (${list.length})`)
    .setFooter({ text: `User ID: ${target.id}` });
  if (!list.length) {
    embed.setDescription('No warnings found.\nUse **Add Warning** to add one.');
  } else {
    embed.setDescription(
      list
        .slice(-20)
        .map((w, i) => `**${i + 1}.** ${w.reason} — <@${w.moderatorId}> (<t:${Math.floor(w.at / 1000)}:R>)`)
        .join('\n'),
    );
  }
  const icon = guildIconUrl(guild);
  if (icon) embed.setThumbnail(icon);
  return embed;
}

function warningsPayload(app, guild, target, requesterId) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`warnpanel:add:${target.id}:${requesterId}`)
      .setLabel('Add Warning')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`warnpanel:reverse:${target.id}:${requesterId}`)
      .setLabel('Reverse Warning')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`warnpanel:remove:${target.id}:${requesterId}`)
      .setLabel('Remove Warning')
      .setStyle(ButtonStyle.Danger),
  );
  const list = mod.warningsOf(app, guild.id, target.id);
  const moderatorOf = (entry) => {
    try {
      return app.client?.users?.cache?.get?.(entry.moderatorId) || { id: entry.moderatorId, username: entry.moderatorId };
    } catch (_) {
      return { id: entry.moderatorId, username: entry.moderatorId };
    }
  };
  return warningsCard({
    guild,
    user: target,
    name: target.username || target.displayName || String(target.id),
    warnings: list,
    moderatorOf,
  }).then((built) => ({ ...built, components: [...built.components, row] }));
}

function canModerateWarnings(app, interaction) {
  return isAdmin(interaction.member, app) || Boolean(interaction.member?.permissions?.has?.('ModerateMembers'));
}

async function handleWarnPanelInteraction(app, interaction) {
  const customId = String(interaction.customId || '');
  if (!customId.startsWith('warnpanel:')) return false;
  const [, action, targetId, requesterId] = customId.split(':');
  if (interaction.user.id !== requesterId) {
    await interaction.reply({ content: 'This panel belongs to someone else.', flags: 64 });
    return true;
  }
  if (!canModerateWarnings(app, interaction)) {
    await interaction.reply({ content: "You don't have permission!", flags: 64 });
    return true;
  }
  const guild = interaction.guild;
  const target =
    guild.members.cache.get(targetId)?.user ||
    (await app.client.users.fetch(targetId).catch(() => ({ id: targetId, username: targetId })));
  const caution = await resolveEmojiText(app.client, app.config.emojis?.caution, guild);
  const cautionPrefix = caution ? `${caution} ` : '';

  if (action === 'add') {
    const serverName = guild.name || 'Glory';
    const modal = new ModalBuilder()
      .setCustomId(`warnpanel:addmodal:${targetId}:${requesterId}`)
      .setTitle('Add Warning')
      .addComponents(
        new TextDisplayBuilder().setContent(
          `${cautionPrefix}This form will be submitted to **${serverName}**. Do not share passwords or other sensitive information.`,
        ),
        new LabelBuilder()
          .setLabel('Reason')
          .setTextInputComponent(
            new TextInputBuilder()
              .setCustomId('reason')
              .setPlaceholder('Warning reason...')
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
      );
    return interaction.showModal(modal);
  }
  if (action === 'addmodal') {
    if (app.settings.warnsEnabled === false)
      return interaction.reply({ content: 'The warning system is off. Use `/warn on` to turn it on.', flags: 64 });
    const reason = (interaction.fields.getTextInputValue('reason') || '').trim() || 'No reason provided';
    const { total } = mod.addWarning(app, guild.id, targetId, interaction.user.id, reason);
    const member = guild.members.cache.get(targetId) || (await guild.members.fetch(targetId).catch(() => null));
    if (total === 1) {
      await sendModerationDm(app, {
        guild,
        user: target,
        kind: 'warn',
        reason: `${reason}\n${cautionPrefix}Warning: the next one is a one-minute timeout.`,
        total,
      });
    } else if (total === 2) {
      await sendModerationDm(app, {
        guild,
        user: target,
        kind: 'warn',
        reason: `${reason}\n${cautionPrefix}This is the second warning: a one-minute timeout.`,
        total,
      });
    } else {
      await sendModerationDm(app, { guild, user: target, kind: 'warn', reason, total });
    }
    await escalateWarn(app, { guild, member, total, moderator: interaction.user, channel: interaction.channel });
    await mod.logModeration(app, {
      guild,
      moderator: interaction.user,
      target: { id: targetId },
      command: 'وارن',
      reason,
      channel: interaction.channel,
    });
    return interaction.update(await warningsPayload(app, guild, target, requesterId));
  }
  if (action === 'reverse') {
    const removed = mod.removeWarning(app, guild.id, targetId, 0);
    if (!removed) return interaction.reply({ content: 'No warnings found.', flags: 64 });
    await sendModerationDm(app, {
      guild,
      user: target,
      kind: 'unwarn',
      reason: removed.reason,
      total: mod.warningsOf(app, guild.id, targetId).length,
    });
    await mod.logModeration(app, {
      guild,
      moderator: interaction.user,
      target: { id: targetId },
      command: 'انوارن',
      reason: removed.reason,
      channel: interaction.channel,
    });
    return interaction.update(await warningsPayload(app, guild, target, requesterId));
  }
  if (action === 'remove') {
    const count = mod.warningsOf(app, guild.id, targetId).length;
    if (!count) return interaction.reply({ content: 'No warnings found.', flags: 64 });
    mod.clearWarnings(app, guild.id, targetId);
    await sendModerationDm(app, { guild, user: target, kind: 'warnall' });
    await mod.logModeration(app, {
      guild,
      moderator: interaction.user,
      target: { id: targetId },
      command: 'وارن كلو',
      reason: `${count} warnings cleared`,
      channel: interaction.channel,
    });
    return interaction.update(await warningsPayload(app, guild, target, requesterId));
  }
  return false;
}

const warnings = {
  name: 'ورنات',
  category: cat,
  description: "Show a member's warnings panel (add / reverse / remove from the buttons).",
  usage: 'ورنات <member>',
  userPerm: 'ModerateMembers',
  cooldown: 'moderation',
  async run(ctx) {
    const { app, message } = ctx;
    const t = await needTarget(ctx);
    if (!t) return;
    const sent = await message.channel.send(await warningsPayload(app, message.guild, t.user, message.author.id));
    if (sent) scheduleDelete(sent, timings.admin);
    await success(app, message);
  },
};

const unwarn = {
  name: 'انوارن',
  category: cat,
  description: 'Remove one warning (last one, or by number).',
  usage: 'انوارن <member> [number]',
  userPerm: 'ModerateMembers',
  cooldown: 'moderation',
  async run(ctx) {
    const { app, message, args } = ctx;
    const t = await needTarget(ctx);
    if (!t) return;
    const n = Number(args[t.consumed]);
    const removed = mod.removeWarning(app, message.guild.id, t.id, Number.isInteger(n) && n > 0 ? n : 0);
    if (!removed) return quick(message, 'No such warning.');
    await sendModerationDm(app, {
      guild: message.guild,
      user: t.user,
      kind: 'unwarn',
      reason: removed.reason,
      total: mod.warningsOf(app, message.guild.id, t.id).length,
    });
    await finish(ctx, {
      text: `Removed a warning from <@${t.id}>`,
      target: t,
      command: 'انوارن',
      reason: removed.reason,
    });
  },
};

const warnall = {
  name: 'وارن كلو',
  category: cat,
  description: "Clear all of a member's warnings.",
  usage: 'وارن كلو <member>',
  userPerm: 'ModerateMembers',
  cooldown: 'moderation',
  async run(ctx) {
    const { app, message } = ctx;
    const t = await needTarget(ctx);
    if (!t) return;
    const count = mod.clearWarnings(app, message.guild.id, t.id);
    await sendModerationDm(app, { guild: message.guild, user: t.user, kind: 'warnall' });
    await finish(ctx, {
      text: `Cleared ${count} warning(s) for <@${t.id}>`,
      target: t,
      command: 'وارن كلو',
      reason: `${count} warnings cleared`,
    });
  },
};

const softban = {
  name: 'سوفت',
  category: cat,
  description: 'Softban: ban + delete 1 day of messages, then unban. With a duration it is a temporary ban.',
  usage: 'سوفت <member> [duration] [reason]',
  userPerm: 'BanMembers',
  botPerms: ['BanMembers'],
  cooldown: 'moderation',
  async run(ctx) {
    const { app, message, args } = ctx;
    const t = await needTarget(ctx);
    if (!t || !(await guardHierarchy(ctx, t))) return;
    const rest = args.slice(t.consumed);
    const { ms, consumed } = takeDuration(rest);
    const reason = reasonOf(rest, consumed);
    // DM first: a softbanned user may no longer be reachable through the guild.
    await sendModerationDm(app, {
      guild: message.guild,
      user: t.user,
      kind: 'softban',
      reason,
      durationMs: ms || undefined,
    });
    try {
      await message.guild.members.ban(t.user, {
        reason: audit(message, `softban: ${reason}`),
        deleteMessageSeconds: 86400,
      });
      if (ms) mod.trackTempBan(app, message.guild.id, t.id, Date.now() + ms);
      else await message.guild.members.unban(t.id, 'Softban');
    } catch (err) {
      return fail(message, err, 'Softban');
    }
    await finish(ctx, {
      text: ms
        ? `Temporarily banned <@${t.id}> for ${formatDuration(ms)} — ${reason}`
        : `Softbanned <@${t.id}> — ${reason}`,
      target: t,
      command: 'سوفت',
      reason,
      extra: ms ? `Duration: ${formatDuration(ms)}` : undefined,
    });
  },
};

module.exports = [ban, unban, kick, timeout, untimeout, warnCmd, warnings, unwarn, warnall, softban];
module.exports.handleWarnPanelInteraction = handleWarnPanelInteraction;
// Exported for the preview script and the panel tests: the same builder the
// command and the buttons use.
module.exports.warningsEmbed = warningsEmbed;
module.exports.warningsPayload = warningsPayload;
