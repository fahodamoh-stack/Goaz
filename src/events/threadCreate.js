'use strict';

const { ChannelType } = require('discord.js');
const { handleForumPostThanks } = require('../systems/forumThanks');

module.exports = {
  name: 'threadCreate',
  execute: async (client, thread) => {
    try {
      if (!thread) return;
      // forum posts / threads in configured channel
      await handleForumPostThanks(thread, client);
    } catch (err) {
      client.logger?.warn?.(`threadCreate failed: ${err.message}`);
    }
  },
};
