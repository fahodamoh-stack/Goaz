'use strict';

const { EmbedBuilder } = require('discord.js');
const { COLORS } = require('../utils/embeds');

module.exports = [
  {
    name: 'say',
    aliases: ['say!'],
    description: 'Send a message as the bot',
    usage: 'say [message]',
    admin: true,
    noSuccessReaction: true,
    run: async (ctx) => {
      const content = ctx.args.join(' ').trim();
      if (!content) return ctx.reply('Invalid command usage!');

      // Send a sticker by its ID.
      if (/^\d{15,20}$/.test(content)) {
        try {
          await ctx.channel.send({ stickers: [content], allowedMentions: { parse: [] } });
        } catch (err) {
          return ctx.reply(`Command failed: ${err.message}`);
        }
        if (ctx.message && ctx.message.deletable) await ctx.message.delete().catch(() => {});
        await ctx.logAdmin('Say', { reason: `sticker:${content}` });
        return null;
      }

      const ref = ctx.message.reference;
      let sent = null;
      if (ref && ref.messageId) {
        try {
          const replied = await ctx.message.channel.messages.fetch(ref.messageId);
          sent = await replied.reply({ content, allowedMentions: { parse: ['users', 'roles'] } });
        } catch {
          sent = null;
        }
      }
      if (!sent) {
        sent = await ctx.channel.send({ content, allowedMentions: { parse: ['users', 'roles'] } });
      }
      // Delete the original .say / .say! command message after successful send.
      if (ctx.message && ctx.message.deletable) await ctx.message.delete().catch(() => {});
      await ctx.logAdmin('Say', { reason: content });
      return null;
    },
  },
  {
    name: 'embed',
    description: 'Send an embed (title | message)',
    usage: 'embed [title | message]',
    admin: true,
    run: async (ctx) => {
      const content = ctx.args.join(' ').trim();
      if (!content) return ctx.reply('Invalid command usage!');
      const parts = content.split('|');
      const embed = new EmbedBuilder().setColor(COLORS.info).setTimestamp();
      if (parts.length > 1) embed.setTitle(parts[0].trim()).setDescription(parts.slice(1).join('|').trim());
      else embed.setDescription(content);
      await ctx.channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
      await ctx.logAdmin('Embed', { reason: content });
      return null;
    },
  },
];
