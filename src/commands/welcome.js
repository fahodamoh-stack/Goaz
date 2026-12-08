'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { welcomeChannel } = require('../utils/settings');
const { sendFirstWelcome } = require('../welcome/firstWelcome');
const { sendGifWelcome } = require('../welcome/gifWelcome');

module.exports = [
  {
    name: 'wlc',
    aliases: ['wlc1'],
    description: 'Send a test welcome to the welcome channels',
    usage: 'wlc',
    admin: true,
    botPerms: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles],
    run: async (ctx) => {
      const first = welcomeChannel(ctx.client, 'first');
      const gif = welcomeChannel(ctx.client, 'gif');
      if (!first && !gif) return ctx.reply('Command failed: no welcome channel is available.');

      // Use the invoking admin as the test member so the sticker, text and GIF
      // all use real data (avatar, name, mention) exactly like a real join.
      await sendFirstWelcome(ctx.member);
      const gifSent = await sendGifWelcome(ctx.member);

      const parts = [];
      if (first) parts.push(`text/sticker -> <#${first.id}>`);
      if (gif) parts.push(`GIF ${gifSent ? 'sent' : 'failed'} -> <#${gif.id}>`);
      return ctx.reply(`Test welcome sent: ${parts.join(' | ')}`);
    },
  },
];
