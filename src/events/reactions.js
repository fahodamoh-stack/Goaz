'use strict';

const { handleReaction } = require('../reactionRoles/roles');

async function prepare(interaction) {
  let reaction = interaction;
  if (reaction.partial) reaction = await reaction.fetch().catch(() => null);
  if (!reaction) return null;
  if (reaction.message.partial) reaction.message = await reaction.message.fetch().catch(() => null);
  if (!reaction.message) return null;
  return reaction;
}

module.exports = [
  {
    name: 'messageReactionAdd',
    execute: async (client, reaction, user) => {
      const ready = await prepare(reaction);
      if (ready) await handleReaction(ready, user, false);
    },
  },
  {
    name: 'messageReactionRemove',
    execute: async (client, reaction, user) => {
      const ready = await prepare(reaction);
      if (ready) await handleReaction(ready, user, true);
    },
  },
];
