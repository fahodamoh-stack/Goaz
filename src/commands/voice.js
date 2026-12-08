'use strict';

const { joinChannel, leaveChannel } = require('../voice');

module.exports = [
  {
    name: 'joinvc',
    aliases: ['join', 'vc'],
    description: 'Join your voice channel and stay 24/7 (admin only)',
    usage: 'joinvc',
    admin: true,
    run: async (ctx) => {
      const vc = ctx.member && ctx.member.voice && ctx.member.voice.channel;
      if (!vc) return ctx.reply('Invalid command usage!');
      const connection = await joinChannel(ctx.client, vc.id);
      if (!connection) return ctx.reply('Command failed: could not join voice channel.');
      await ctx.logAdmin('Voice Join 24/7', {
        reason: `Joined ${vc.name} (${vc.id})`,
        extra: [{ name: 'Channel', value: `<#${vc.id}>`, inline: true }],
      });
      return null;
    },
  },
  {
    name: 'leavevc',
    aliases: ['leave'],
    description: 'Leave voice and disable 24/7 presence (admin only)',
    usage: 'leavevc',
    admin: true,
    run: async (ctx) => {
      await leaveChannel(ctx.client, ctx.guild.id);
      await ctx.logAdmin('Voice Leave', { reason: 'Left voice, 24/7 presence disabled' });
      return null;
    },
  },
];
