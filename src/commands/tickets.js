'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { reopenTicket } = require('../tickets/tickets');

module.exports = [
  {
    name: 'reopen',
    description: 'Reopen a closed ticket in the current channel',
    usage: 'reopen',
    admin: true,
    botPerms: [PermissionFlagsBits.ManageChannels],
    run: async (ctx) => reopenTicket(ctx),
  },
];
