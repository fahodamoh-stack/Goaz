'use strict';

const { logEdited } = require('../logs');

module.exports = {
  name: 'messageUpdate',
  execute: async (client, oldMessage, newMessage) => {
    if (!newMessage.guild || !newMessage.author || newMessage.author.bot) return;
    if (oldMessage.partial) {
      try {
        oldMessage = await oldMessage.fetch();
      } catch {
        return;
      }
    }
    if (!oldMessage || oldMessage.content === newMessage.content) return;
    await logEdited(client, oldMessage, newMessage);
  },
};
