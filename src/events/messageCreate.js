'use strict';

const { Events } = require('discord.js');
const { handleRelay } = require('../systems/relay');
const { handleCommand } = require('../commands');
const { buildRankMessage } = require('../systems/rankCard');
const autoEmoji = require('../systems/autoEmoji');
const { handleAfkSet, checkWelcomeBack, notifyAfkMentions } = require('../systems/afk');
const { handleBadWordMessage } = require('../systems/badwords');
const { handleIdMentions } = require('../systems/idMentions');
const { handleMessage: handleDailyPartnerMessage } = require('../systems/dailyPartner');
const { recordMessage } = require('../systems/stats');
const { warn } = require('../utils/errors');

const RANK_WORD = 'رانك';

// Order: badwords -> relay -> daily partner -> afk set -> welcome back -> afk mentions -> rank -> commands -> text XP -> auto emoji.
async function execute(app, message) {
  // Music control channel (bot-only room): commands from the main bot drive
  // worker audio nodes, and worker status lines drive the main bot's panels.
  try {
    const ctrlId = process.env.GLORY_MUSIC_CONTROL_CHANNEL_ID || (app.config?.music || {}).controlChannelId;
    if (ctrlId && String(message.channelId || message.channel?.id) === String(ctrlId) && !message.webhookId && !message.system) {
      if (app.isMusicWorker) {
        const mainBotId = String(process.env.GLORY_MAIN_BOT_ID || (app.config?.music || {}).mainBotId || '1570678137702977567');
        if (String(message.author?.id) === mainBotId) await app.music.handleRemoteCommand(message);
        return;
      }
      if (message.author?.bot && String(message.author.id) !== String(app.client.user?.id)) {
        await app.music.handleRemoteStatus(message);
        return;
      }
    }
  } catch (err) {
    warn('music', 'control channel routing failed', err);
  }

  if (!message.guild || message.author?.bot || message.webhookId || message.system) return;
  if (app.isMusicWorker) return; // workers never answer commands or chat systems

  if (await handleBadWordMessage(app, message)) return; // filtered words: delete before anything relays/uses it

  const relay = await handleRelay(app, message);
  if (relay.inRelay) {
    // Relay room: no commands and no XP here (the reposted copy is the bot's anyway).
    return;
  }

  recordMessage(app, message.guild.id, message.author.id); // daily statistics: activity counting

  await handleDailyPartnerMessage(app, message).catch((err) => warn('dailyPartner', 'daily partner hook failed', err)); // invite links in the partner room join today's queue

  if (await handleAfkSet(app, message)) return; // "afk <reason>" marks the author AFK
  await checkWelcomeBack(app, message); // first message back clears AFK with a welcome embed
  await notifyAfkMentions(app, message); // mentions/replies to AFK members get the AFK embed
  await handleIdMentions(app, message).catch((err) => warn('idMentions', 'id mention handling failed', err)); // raw role/room/category IDs become real mentions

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
