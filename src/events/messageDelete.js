'use strict';

const { logDeleted } = require('../logs');

module.exports = {
  name: 'messageDelete',
  execute: async (client, message) => {
    if (message.partial) {
      try {
        message = await message.fetch();
      } catch {
        return;
      }
    }
    if (!message || !message.guild || !message.author || message.author.bot) return;
    await logDeleted(client, message);
  },
};
