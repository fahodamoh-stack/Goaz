'use strict';

const { quick, success } = require('../utils/reply');
const { isSuperuserOrOwner } = require('../utils/permissions');

// The settings hub. The access rule in commands/index.js already stops anyone
// else; the check here keeps the gate in place even if the command metadata is
// ever changed by mistake.
const dashboard = {
  name: 'dash',
  aliases: ['dashboard', 'settings', 'لوحة'],
  category: 'Admin',
  description: 'Open the settings dashboard (superusers only).',
  usage: 'dash',
  access: 'superuser',
  cooldown: 'setup',
  async run({ app, message }) {
    if (!isSuperuserOrOwner(app, message.member)) return quick(message, "You don't have permission!");
    const sent = await app.dashboard.open(message);
    if (sent) await success(app, message);
  },
};

module.exports = [dashboard];
