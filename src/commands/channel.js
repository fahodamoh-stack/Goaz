'use strict';

const { PermissionFlagsBits } = require('discord.js');

module.exports = [
  {
    name: 'مسح',
    aliases: ['clear'],
    description: 'Delete a number of messages',
    usage: 'مسح [number]',
    admin: true,
    botPerms: [PermissionFlagsBits.ManageMessages],
    run: async (ctx) => {
      const amount = Number(ctx.args[0]);
      if (!Number.isInteger(amount) || amount < 1 || amount > 100) return ctx.reply('Invalid command usage!');
      try {
        await ctx.channel.bulkDelete(amount, true);
      } catch {
        const messages = await ctx.channel.messages.fetch({ limit: amount }).catch(() => null);
        if (!messages) return ctx.reply('Invalid command usage!');
        for (const message of messages.values()) await message.delete().catch(() => {});
      }
      await ctx.logAdmin('Clear Messages', {
        reason: `${amount} message(s) cleared`,
        extra: [{ name: 'Amount', value: String(amount), inline: true }],
      });
      return null;
    },
  },
  {
    name: 'ق',
    description: 'Lock the current channel',
    admin: true,
    botPerms: [PermissionFlagsBits.ManageChannels],
    run: async (ctx) => {
      await ctx.channel.permissionOverwrites.edit(ctx.guild.id, { SendMessages: false });
      await ctx.logAdmin('Lock Channel', { dedupe: [`channelupdate:${ctx.channel.id}`] });
      return null;
    },
  },
  {
    name: 'ف',
    description: 'Unlock the current channel',
    admin: true,
    botPerms: [PermissionFlagsBits.ManageChannels],
    run: async (ctx) => {
      await ctx.channel.permissionOverwrites.edit(ctx.guild.id, { SendMessages: null });
      await ctx.logAdmin('Unlock Channel', { dedupe: [`channelupdate:${ctx.channel.id}`] });
      return null;
    },
  },
  {
    name: 'سلو',
    description: 'Set slowmode (seconds, 0 to disable)',
    usage: 'سلو [seconds]',
    admin: true,
    botPerms: [PermissionFlagsBits.ManageChannels],
    run: async (ctx) => {
      const seconds = Number(ctx.args[0]);
      if (!Number.isInteger(seconds) || seconds < 0 || seconds > 21600) return ctx.reply('Invalid command usage!');
      await ctx.channel.setRateLimitPerUser(seconds);
      await ctx.logAdmin('Slowmode', {
        duration: `${seconds}s`,
        reason: seconds ? `Slowmode set to ${seconds}s` : 'Slowmode disabled',
        dedupe: [`channelupdate:${ctx.channel.id}`],
      });
      return null;
    },
  },
  {
    name: 'اخفي',
    description: 'Hide the current channel',
    admin: true,
    botPerms: [PermissionFlagsBits.ManageChannels],
    run: async (ctx) => {
      await ctx.channel.permissionOverwrites.edit(ctx.guild.id, { ViewChannel: false });
      await ctx.logAdmin('Hide Channel', { dedupe: [`channelupdate:${ctx.channel.id}`] });
      return null;
    },
  },
  {
    name: 'اظهر',
    description: 'Show the current channel',
    admin: true,
    botPerms: [PermissionFlagsBits.ManageChannels],
    run: async (ctx) => {
      await ctx.channel.permissionOverwrites.edit(ctx.guild.id, { ViewChannel: null });
      await ctx.logAdmin('Show Channel', { dedupe: [`channelupdate:${ctx.channel.id}`] });
      return null;
    },
  },
];
