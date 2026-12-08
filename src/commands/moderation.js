'use strict';

const { PermissionFlagsBits, EmbedBuilder } = require('discord.js');
const { resolveTarget, parseDuration, formatDuration } = require('../utils/resolve');
const { isAdmin } = require('../utils/permissions');
const { COLORS } = require('../utils/embeds');
const warnings = require('../moderation/warnings');

function hierarchyIssue(ctx, member) {
  if (!member) return 'Member not found!';
  if (member.id === ctx.guild.ownerId || member.id === ctx.client.user.id) return "You don't have permission!";
  if (member.id === ctx.message.author.id) return "You don't have permission!";
  if (ctx.member.id !== ctx.guild.ownerId && ctx.member.roles.highest.position <= member.roles.highest.position) {
    return "You don't have permission!";
  }
  const me = ctx.guild.members.me;
  if (me && me.roles.highest.position <= member.roles.highest.position) {
    return "I can't moderate that member (role hierarchy).";
  }
  return null;
}

async function targetOf(ctx) {
  const result = await resolveTarget(ctx.message, ctx.args);
  if (!result.target) {
    await ctx.reply('Member not found!');
    return null;
  }
  return result;
}

module.exports = [
  {
    name: 'ban',
    aliases: ['بان'],
    description: 'Ban a member',
    usage: 'ban @user [reason]',
    admin: true,
    botPerms: [PermissionFlagsBits.BanMembers],
    run: async (ctx) => {
      const found = await targetOf(ctx);
      if (!found) return null;
      const issue = hierarchyIssue(ctx, found.member || found.user);
      if (issue) return ctx.reply(issue);
      const reason = found.remaining.join(' ') || 'No reason provided';
      await ctx.guild.members.ban(found.target.id, { reason, deleteMessageSeconds: 86400 });
      await ctx.logAdmin('Ban', {
        target: found.member || found.user,
        reason,
        dedupe: [`ban:${found.target.id}`],
      });
      return null;
    },
  },
  {
    name: 'unban',
    description: 'Unban a user by ID',
    usage: 'unban ID [reason]',
    admin: true,
    botPerms: [PermissionFlagsBits.BanMembers],
    run: async (ctx) => {
      const id = (ctx.args[0] || '').replace(/^<@!?(\d+)>$/, '$1');
      if (!/^\d{15,25}$/.test(id)) return ctx.reply('Invalid command usage!');
      const ban = await ctx.guild.bans.fetch(id).catch(() => null);
      if (!ban) return ctx.reply('Member not found!');
      const reason = ctx.args.slice(1).join(' ') || 'No reason provided';
      await ctx.guild.bans.remove(id, reason);
      await ctx.logAdmin('Unban', {
        target: ban.user || { id, tag: id },
        reason,
        dedupe: [`unban:${id}`],
      });
      return null;
    },
  },
  {
    name: 'كيك',
    aliases: ['kick'],
    description: 'Kick a member',
    usage: 'كيك @user [reason]',
    admin: true,
    botPerms: [PermissionFlagsBits.KickMembers],
    run: async (ctx) => {
      const found = await targetOf(ctx);
      if (!found) return null;
      if (!found.member) return ctx.reply('Member not found!');
      const issue = hierarchyIssue(ctx, found.member);
      if (issue) return ctx.reply(issue);
      const reason = found.remaining.join(' ') || 'No reason provided';
      await found.member.kick(reason);
      await ctx.logAdmin('Kick', {
        target: found.member,
        reason,
        dedupe: [`kick:${found.member.id}`],
      });
      return null;
    },
  },
  {
    name: 'تايم',
    aliases: ['timeout'],
    description: 'Timeout a member (default: 10 minutes)',
    usage: 'تايم @user [duration]',
    admin: true,
    botPerms: [PermissionFlagsBits.ModerateMembers],
    run: async (ctx) => {
      const found = await targetOf(ctx);
      if (!found) return null;
      if (!found.member) return ctx.reply('Member not found!');
      const issue = hierarchyIssue(ctx, found.member);
      if (issue) return ctx.reply(issue);
      const { ms } = parseDuration(found.remaining, 600_000);
      const reason = found.remaining.join(' ') || 'No reason provided';
      await found.member.timeout(ms, `Timeout by ${ctx.message.author.tag}`);
      await ctx.logAdmin('Timeout', {
        target: found.member,
        reason,
        duration: formatDuration(ms),
        dedupe: [`timeout:${found.member.id}`],
      });
      return null;
    },
  },
  {
    name: 'انتايم',
    aliases: ['untimeout'],
    description: 'Remove a member timeout',
    usage: 'انتايم @user',
    admin: true,
    botPerms: [PermissionFlagsBits.ModerateMembers],
    run: async (ctx) => {
      const found = await targetOf(ctx);
      if (!found) return null;
      if (!found.member) return ctx.reply('Member not found!');
      await found.member.timeout(null, `Timeout removed by ${ctx.message.author.tag}`);
      await ctx.logAdmin('Timeout Removed', {
        target: found.member,
        reason: 'Timeout removed',
        dedupe: [`untimeout:${found.member.id}`],
      });
      return null;
    },
  },
  {
    name: 'وارن',
    aliases: ['warn'],
    description: 'Add a warning to a member',
    usage: 'وارن @user [reason]',
    admin: true,
    run: async (ctx) => {
      const found = await targetOf(ctx);
      if (!found) return null;
      if (!found.member) return ctx.reply('Member not found!');
      const reason = found.remaining.join(' ') || 'No reason provided';
      const entry = warnings.add(found.member.id, reason, ctx.message.author.id);
      await ctx.logAdmin('Warning Added', {
        target: found.member,
        reason,
        extra: [{ name: 'Warning #', value: String(entry.number), inline: true }],
      });
      return null;
    },
  },
  {
    name: 'ورنات',
    aliases: ['warnings'],
    description: 'Show member warnings',
    usage: 'ورنات @user',
    admin: true,
    keepMs: 30000,
    run: async (ctx) => {
      const found = await targetOf(ctx);
      if (!found) return null;
      const list = warnings.all(found.target.id);
      const embed = new EmbedBuilder()
        .setTitle(`Warnings • ${found.target.tag || found.target.username}`)
        .setColor(COLORS.moderation)
        .setTimestamp();
      if (!list.length) embed.setDescription('No warnings.');
      for (const w of list) {
        embed.addFields({
          name: `#${w.number} — ${w.reason}`,
          value: `By <@${w.moderatorId}> • <t:${Math.floor(w.at / 1000)}:f>`,
        });
      }
      return ctx.reply({ embeds: [embed] });
    },
  },
  {
    name: 'انوارن',
    aliases: ['unwarn'],
    description: 'Remove a numbered warning',
    usage: 'انوارن @user [number]',
    admin: true,
    run: async (ctx) => {
      const found = await targetOf(ctx);
      if (!found) return null;
      const number = Number(found.remaining[0]);
      if (!Number.isInteger(number) || number < 1) return ctx.reply('Invalid command usage!');
      const removed = warnings.remove(found.target.id, number);
      if (!removed) return ctx.reply('Member not found!');
      await ctx.logAdmin('Warning Removed', {
        target: found.target,
        reason: `Removed warning #${number}`,
        extra: [{ name: 'Warning #', value: String(number), inline: true }],
      });
      return null;
    },
  },
  {
    name: 'وارن كلو',
    aliases: ['warnclear'],
    description: 'Clear all warnings of a member',
    usage: 'وارن كلو @user',
    admin: true,
    run: async (ctx) => {
      const found = await targetOf(ctx);
      if (!found) return null;
      const count = warnings.clear(found.target.id);
      await ctx.logAdmin('Warnings Cleared', {
        target: found.target,
        reason: 'All warnings cleared',
        extra: [{ name: 'Removed', value: String(count), inline: true }],
      });
      return null;
    },
  },
  {
    name: 'سوفت',
    aliases: ['softban'],
    description: 'Softban (ban + unban to delete messages)',
    usage: 'سوفت @user [reason]',
    admin: true,
    botPerms: [PermissionFlagsBits.BanMembers],
    run: async (ctx) => {
      const found = await targetOf(ctx);
      if (!found) return null;
      if (!found.member) return ctx.reply('Member not found!');
      const issue = hierarchyIssue(ctx, found.member);
      if (issue) return ctx.reply(issue);
      const reason = found.remaining.join(' ') || 'Softban';
      await ctx.guild.members.ban(found.member.id, { reason, deleteMessageSeconds: 604800 });
      await ctx.guild.bans.remove(found.member.id, reason).catch(() => {});
      await ctx.logAdmin('Softban', {
        target: found.member,
        reason,
        dedupe: [`ban:${found.member.id}`, `unban:${found.member.id}`],
      });
      return null;
    },
  },
];
