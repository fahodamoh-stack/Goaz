'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, LabelBuilder, ModalBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { quick, adminReply, success, scheduleDelete, timings } = require('../utils/reply');
const { isAdmin } = require('../utils/permissions');
const { takeDuration, formatDuration, MAX_TIMEOUT_MS } = require('../utils/time');
const { needTarget, guardHierarchy, fail, finish } = require('./helpers');
const mod = require('../moderation/moderation');
const { sendModerationDm, recordTimeout, guildIconUrl } = require('../moderation/dmEmbeds');
const { warn } = require('../utils/errors');

const cat = 'Moderation';
const reasonOf = (args, from) => args.slice(from).join(' ') || 'No reason provided';
const audit = (message, reason) => `${message.author.id}: ${reason}`.slice(0, 500);

// Owner rule: every 3rd warning (3, 6, 9, ...) auto-times the member out for
// one hour. Failures (role hierarchy, missing perms) never break the warn flow.
const WARN_TIMEOUT_MS = 60 * 60 * 1000;
async function autoTimeoutOnWarn(app, { guild, member, total, moderator, channel }) {
  if (!member || typeof member.timeout !== 'function' || total % 3 !== 0) return false;
  try {
    await member.timeout(WARN_TIMEOUT_MS, `Automatic: ${total} warnings`);
  } catch (err) {
    warn('moderation', `automatic timeout after ${total} warnings failed for ${member.id}`, err);
    return false;
  }
  recordTimeout(app, guild.id, member.id);
  await sendModerationDm(app, { guild, member, kind: 'timeout', reason: `Reached ${total} warnings`, durationMs: WARN_TIMEOUT_MS });
  await mod.logModeration(app, { guild, moderator, target: { id: member.id }, command: 'تايم', reason: `Automatic: ${total} warnings (1 hour)`, channel });
  return true;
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
      const found = bans && [...bans.values()].find((b) => b.user.username.toLowerCase() === first.toLowerCase() || b.user.tag?.toLowerCase() === first.toLowerCase());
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
  description: 'Timeout a member (default 10 minutes). Duration: 30s, 10m, 10h, 2d, 1h30m — or a bare number = minutes (e.g. 10). Units: s/sec/ثانية, m/min/دقيقة, h/ساعة, d/يوم.',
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
      return fail(message, err, 'Timeout');
    }
    recordTimeout(ctx.app, message.guild.id, t.id);
    await sendModerationDm(ctx.app, { guild: message.guild, member: t.member, kind: 'timeout', reason, durationMs: ms });
    await finish(ctx, { text: `Timed out <@${t.id}> for ${formatDuration(ms)} — ${reason}`, target: t, command: 'تايم', reason, extra: `Duration: ${formatDuration(ms)}` });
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
    await finish(ctx, { text: `Removed the timeout from <@${t.id}>`, target: t, command: 'انتايم', reason });
  },
};

const warnCmd = {
  name: 'وارن',
  category: cat,
  description: 'Warn a member.',
  usage: 'وارن <member> [reason]',
  userPerm: 'ModerateMembers',
  cooldown: 'moderation',
  async run(ctx) {
    const { app, message, args } = ctx;
    const t = await needTarget(ctx, { requireMember: true });
    if (!t || !(await guardHierarchy(ctx, t))) return;
    const reason = reasonOf(args, t.consumed);
    const { total } = mod.addWarning(app, message.guild.id, t.id, message.author.id, reason);
    await sendModerationDm(app, { guild: message.guild, member: t.member, kind: 'warn', reason, total });
    const auto = await autoTimeoutOnWarn(app, { guild: message.guild, member: t.member, total, moderator: message.author, channel: message.channel });
    await finish(ctx, {
      text: `Warned <@${t.id}> — ${reason} (total warnings: ${total})${auto ? ' — timed out for 1 hour (3+ warnings)' : ''}`,
      target: t,
      command: 'وارن',
      reason,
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
    embed.setDescription(list.slice(-20).map((w, i) => `**${i + 1}.** ${w.reason} — <@${w.moderatorId}> (<t:${Math.floor(w.at / 1000)}:R>)`).join('\n'));
  }
  const icon = guildIconUrl(guild);
  if (icon) embed.setThumbnail(icon);
  return embed;
}

function warningsPayload(app, guild, target, requesterId) {
  return {
    embeds: [warningsEmbed(app, guild, target)],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`warnpanel:add:${target.id}:${requesterId}`).setLabel('Add Warning').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`warnpanel:reverse:${target.id}:${requesterId}`).setLabel('Reverse Warning').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`warnpanel:remove:${target.id}:${requesterId}`).setLabel('Remove Warning').setStyle(ButtonStyle.Danger),
      ),
    ],
    allowedMentions: { parse: [] },
  };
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
  const target = guild.members.cache.get(targetId)?.user || (await app.client.users.fetch(targetId).catch(() => ({ id: targetId, username: targetId })));

  if (action === 'add') {
    const serverName = guild.name || 'Glory';
    const modal = new ModalBuilder()
      .setCustomId(`warnpanel:addmodal:${targetId}:${requesterId}`)
      .setTitle('Add Warning')
      .addComponents(
        new TextDisplayBuilder().setContent(`⚠️ This form will be submitted to **${serverName}**. Do not share passwords or other sensitive information.`),
        new LabelBuilder()
          .setLabel('Reason')
          .setTextInputComponent(new TextInputBuilder().setCustomId('reason').setPlaceholder('Warning reason...').setStyle(TextInputStyle.Short).setRequired(true)),
      );
    return interaction.showModal(modal);
  }
  if (action === 'addmodal') {
    const reason = (interaction.fields.getTextInputValue('reason') || '').trim() || 'No reason provided';
    const { total } = mod.addWarning(app, guild.id, targetId, interaction.user.id, reason);
    await sendModerationDm(app, { guild, user: target, kind: 'warn', reason, total });
    const member = guild.members.cache.get(targetId) || (await guild.members.fetch(targetId).catch(() => null));
    await autoTimeoutOnWarn(app, { guild, member, total, moderator: interaction.user, channel: interaction.channel });
    await mod.logModeration(app, { guild, moderator: interaction.user, target: { id: targetId }, command: 'وارن', reason, channel: interaction.channel });
    return interaction.update(warningsPayload(app, guild, target, requesterId));
  }
  if (action === 'reverse') {
    const removed = mod.removeWarning(app, guild.id, targetId, 0);
    if (!removed) return interaction.reply({ content: 'No warnings found.', flags: 64 });
    await sendModerationDm(app, { guild, user: target, kind: 'unwarn', reason: removed.reason, total: mod.warningsOf(app, guild.id, targetId).length });
    await mod.logModeration(app, { guild, moderator: interaction.user, target: { id: targetId }, command: 'انوارن', reason: removed.reason, channel: interaction.channel });
    return interaction.update(warningsPayload(app, guild, target, requesterId));
  }
  if (action === 'remove') {
    const count = mod.warningsOf(app, guild.id, targetId).length;
    if (!count) return interaction.reply({ content: 'No warnings found.', flags: 64 });
    mod.clearWarnings(app, guild.id, targetId);
    await sendModerationDm(app, { guild, user: target, kind: 'warnall' });
    await mod.logModeration(app, { guild, moderator: interaction.user, target: { id: targetId }, command: 'وارن كلو', reason: `${count} warnings cleared`, channel: interaction.channel });
    return interaction.update(warningsPayload(app, guild, target, requesterId));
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
    const sent = await message.channel.send(warningsPayload(app, message.guild, t.user, message.author.id));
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
    await sendModerationDm(app, { guild: message.guild, user: t.user, kind: 'unwarn', reason: removed.reason, total: mod.warningsOf(app, message.guild.id, t.id).length });
    await finish(ctx, { text: `Removed a warning from <@${t.id}>`, target: t, command: 'انوارن', reason: removed.reason });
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
    await finish(ctx, { text: `Cleared ${count} warning(s) for <@${t.id}>`, target: t, command: 'وارن كلو', reason: `${count} warnings cleared` });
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
    await sendModerationDm(app, { guild: message.guild, user: t.user, kind: 'softban', reason, durationMs: ms || undefined });
    try {
      await message.guild.members.ban(t.user, { reason: audit(message, `softban: ${reason}`), deleteMessageSeconds: 86400 });
      if (ms) mod.trackTempBan(app, message.guild.id, t.id, Date.now() + ms);
      else await message.guild.members.unban(t.id, 'Softban');
    } catch (err) {
      return fail(message, err, 'Softban');
    }
    await finish(ctx, {
      text: ms ? `Temporarily banned <@${t.id}> for ${formatDuration(ms)} — ${reason}` : `Softbanned <@${t.id}> — ${reason}`,
      target: t,
      command: 'سوفت',
      reason,
      extra: ms ? `Duration: ${formatDuration(ms)}` : undefined,
    });
  },
};

module.exports = [ban, unban, kick, timeout, untimeout, warnCmd, warnings, unwarn, warnall, softban];
module.exports.handleWarnPanelInteraction = handleWarnPanelInteraction;
