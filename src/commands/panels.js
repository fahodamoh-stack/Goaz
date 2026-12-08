'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { config } = require('../utils/config');
const { db } = require('../database/store');
const { fetchChannel } = require('../utils/settings');
const { sendTicketPanel } = require('../tickets/panel');
const { sendRolePanel } = require('../reactionRoles/roles');

async function movePanel(ctx, previousId, previousChannelId, messageId) {
  if (!previousId || previousId === messageId) return;
  const oldChannel = await fetchChannel(ctx.client, previousChannelId);
  const oldMessage = oldChannel && oldChannel.messages
    ? await oldChannel.messages.fetch(previousId).catch(() => null)
    : null;
  if (oldMessage && oldMessage.deletable) await oldMessage.delete().catch(() => {});
}

module.exports = [
  {
    name: 'tct',
    description: 'Send the ticket panel in this channel',
    usage: 'tct',
    admin: true,
    botPerms: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles],
    run: async (ctx) => {
      const previousId = db.getPath('messages.ticketPanel');
      const previousChannelId = db.getPath('messages.ticketPanelChannel') || config.channels.ticketPanel;
      const message = await sendTicketPanel(ctx.client, ctx.channel);
      await movePanel(ctx, previousId, previousChannelId, message.id);
      return ctx.reply(`Ticket panel sent to <#${ctx.channel.id}> (\`${message.id}\`)`);
    },
  },
  {
    name: 'clr',
    description: 'Send the color reaction-role panel in this channel',
    usage: 'clr',
    admin: true,
    botPerms: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.AddReactions],
    run: async (ctx) => {
      const previousId = db.getPath('messages.reactionRoles');
      const previousChannelId = db.getPath('messages.reactionRolesChannel') || config.channels.reactionRoles;
      const message = await sendRolePanel(ctx.client, ctx.channel);
      await movePanel(ctx, previousId, previousChannelId, message.id);
      return ctx.reply(`Color roles panel sent to <#${ctx.channel.id}> (\`${message.id}\`)`);
    },
  },
];
