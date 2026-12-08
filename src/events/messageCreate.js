'use strict';

const { handleMessage } = require('../commands');
const { reactToMessage } = require('../slash/autoEmoji');
const { handleRelayMessage } = require('../systems/relay');
const { handleRankMessage } = require('../systems/levels');

module.exports = {
  name: 'messageCreate',
  execute: async (client, message) => {
    if (!message.guild) return;
    if (message.author.bot || message.webhookId) return;

    // Relay room: repost messages as bot (no normal commands there), per spec.
    if (await handleRelayMessage(message, client)) return;

    // Rank command (literal "رانك") posts rank data in configured rank room.
    if (await handleRankMessage(message, client)) return;

    if (await handleMessage(message, client)) return;

    // Text XP/levels (configurable; voice XP disabled by config).
    try {
      const { handleTextXp } = require('../systems/levels');
      await handleTextXp(message, client);
    } catch (err) {
      client.logger?.debug?.(`Text XP failed: ${err.message}`);
    }

    await reactToMessage(message);
  },
};
