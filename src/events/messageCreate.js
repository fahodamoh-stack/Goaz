'use strict';

const { Events } = require('discord.js');
const { handleRelay } = require('../systems/relay');
const { handleCommand } = require('../commands');
const { buildRankMessage } = require('../systems/rankCard');
const autoEmoji = require('../systems/autoEmoji');
const { warn } = require('../utils/errors');

const RANK_WORD = 'رانك';

// Order: relay -> rank -> commands -> text XP -> auto emoji.
async function execute(app, message) {
  if (!message.guild || message.author?.bot || message.webhookId || message.system) return;

  const relay = await handleRelay(app, message);
  if (relay.inRelay) {
    // Relay room: no commands and no XP here (the reposted copy is the bot's anyway).
    return;
  }

  if ((message.content || '').trim() === RANK_WORD) {
    if (message.channelId !== app.settings.channel('rankRoom')) return; // ignored silently outside the rank room
    const { card, fallback, ...payload } = await buildRankMessage(app, message.member);
    await message.channel.send(payload);
    return;
  }

  if (await handleCommand(app, message)) return; // handled commands earn no XP

  await app.levels.handleText(message).catch((err) => warn('levels', 'text xp failed', err));
  await autoEmoji.handleMessage(app, message);
}

module.exports = { name: Events.MessageCreate, execute, RANK_WORD };
