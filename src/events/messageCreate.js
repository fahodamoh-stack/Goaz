'use strict';

const { Events } = require('discord.js');
const { handleRelay } = require('../systems/relay');
const { handleCommand, parseMessage } = require('../commands');
const { handleMessageUploads } = require('../musicbot/music/uploadPlay');
const { buildRankMessage } = require('../systems/rankCard');
const autoEmoji = require('../systems/autoEmoji');
const { handleAfkSet, checkWelcomeBack, notifyAfkMentions } = require('../systems/afk');
const { handleBadWordMessage } = require('../systems/badwords');
const { handleMessage: handleAutoReply } = require('../systems/autoresponder');
const { handleRepeatedMessages } = require('../systems/antiSpam');
const { handleIdMentions } = require('../systems/idMentions');
const { UserError } = require('../musicbot/utils/errors');
const { formatById } = require('../utils/emoji');
const { handleMessage: handleDailyPartnerMessage } = require('../systems/dailyPartner');
const { recordMessage } = require('../systems/stats');
const { warn } = require('../utils/errors');
const bot777 = require('../bot777');

// Text replies for the music commands use the bot's own emoji set, like every
// other surface: a configured emoji when the bot can render it, and nothing at
// all when it cannot - never a Unicode emoji mixed into his custom set.
function emojiMark(app, key) {
  const id = app?.config?.emojis?.[key];
  const rendered = id ? formatById(id) : null;
  return rendered ? `${rendered} ` : '';
}

async function handleTextPlay(app, message, query) {
  const music = app.music;
  if (!music || !message.guild) return false;
  // Every text play spawns a yt-dlp search (a fresh process plus its temp
  // extraction), so repeats are throttled per member: without this one member
  // can spawn processes in a loop and exhaust the host.
  const waitMs = app.cooldowns.hit(message.author.id, 'play-text', 5);
  if (waitMs > 0) return true;
  const { services } = music;
  const { config, engine, players } = services;
  const member = message.member;
  const channel = member?.voice?.channel;
  if (!channel) {
    await message.reply({ content: 'Join a voice room first.', allowedMentions: { parse: [] } }).catch(() => {});
    return true;
  }
  const me = message.guild.members.me;
  const perms = channel.permissionsFor(me);
  if (!perms?.has('Connect') || !perms?.has('Speak')) {
    await message
      .reply({ content: 'I cannot join or speak in that room.', allowedMentions: { parse: [] } })
      .catch(() => {});
    return true;
  }
  const statusMsg = await message
    .reply({ content: `${emojiMark(app, 'statusIcon')}Starting...`, allowedMentions: { parse: [] } })
    .catch(() => null);
  const requester = { id: message.author.id, name: message.author.username };
  const player = players.getOrCreate(message.guild.id, { textChannelId: message.channelId });
  try {
    const isUrl = Boolean(engine.registry.forUrl(query));
    if (isUrl) {
      const { tracks, playlistTitle } = await engine.resolve(query, { requester });
      const { added, skipped } = await player.enqueue(tracks, { channel, textChannelId: message.channelId });
      if (added.length === 0) {
        const reason = skipped[0] ? skipped[0].reason : 'unknown';
        const msg =
          reason === 'duplicate'
            ? 'That track is already in the queue.'
            : reason === 'full'
              ? `The queue is full (${config.queueLimit}).`
              : 'I could not add that link.';
        if (statusMsg?.edit) await statusMsg.edit({ content: msg }).catch(() => {});
        else await message.channel.send({ content: msg }).catch(() => {});
        return true;
      }
      const label = playlistTitle ? `playlist **${playlistTitle}**` : `**${added[0].title}**`;
      const ok = emojiMark(app, 'check');
      const text = added.length === 1 ? `${ok}Added ${label}` : `${ok}Added **${added.length}** from ${label}`;
      if (statusMsg?.edit) await statusMsg.edit({ content: text }).catch(() => {});
      else await message.channel.send({ content: text }).catch(() => {});
      return true;
    }
    const results = await engine.search(query, { limit: config.searchResultsLimit, requester });
    if (!results.length) {
      if (statusMsg?.edit) await statusMsg.edit({ content: 'No results. Try another name or a link.' }).catch(() => {});
      return true;
    }
    const track = results[0];
    const { added, skipped } = await player.enqueue([track], { channel, textChannelId: message.channelId });
    if (added.length === 0) {
      const reason = skipped[0] ? skipped[0].reason : 'unknown';
      const msg = reason === 'duplicate' ? 'That track is already in the queue.' : 'The queue is full.';
      if (statusMsg?.edit) await statusMsg.edit({ content: msg }).catch(() => {});
      return true;
    }
    if (statusMsg?.edit)
      await statusMsg.edit({ content: `${emojiMark(app, 'check')}Playing: **${track.title}**` }).catch(() => {});
    return true;
  } catch (err) {
    const msg = err instanceof UserError ? err.message : 'Something went wrong while playing the track.';
    const bad = emojiMark(app, 'caution');
    if (statusMsg?.edit) await statusMsg.edit({ content: `${bad}${msg}` }).catch(() => {});
    else await message.channel.send({ content: `${bad}${msg}` }).catch(() => {});
    return true;
  }
}
const RANK_WORD = 'رانك';

// Order: badwords -> relay -> daily partner -> afk set -> welcome back -> afk mentions -> rank -> commands -> auto replies -> text XP -> auto emoji.
async function execute(app, message) {
  if (!message.guild || message.author?.bot || message.webhookId || message.system) return;

  // Keep open tickets' inactivity clock fresh (captures user + staff activity).
  try {
    app.tickets.noteMessage(message);
  } catch (err) {
    warn('tickets', 'activity update failed', err);
  }

  // Security suite first: honeypot trap, then the verification gate. Both can
  // delete the message, so they run before anything reads or relays it.
  if (await app.security?.handleMessage?.(message)) return;
  if (await handleBadWordMessage(app, message)) return; // filtered words: delete before anything relays/uses it
  if (await handleRepeatedMessages(app, message)) return; // repeated spam: delete same message sent 5 times in a row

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

  // Text music play: ".play <query>" / "play <query>" / "play. <query>"
  const playMatch = (message.content || '').trim().match(/^(?:\.?\s*play|play\.)\s+(.+)$/i);
  if (playMatch) {
    const handled = await handleTextPlay(app, message, playMatch[1].trim()).catch((err) => {
      warn('music', 'text play failed', err);
      return false;
    });
    if (handled) return;
  }

  // An audio file posted straight into the chat plays it, through the same
  // pipeline as /play. Real commands (.say and friends) are left alone.
  let isCommand = false;
  try {
    const parsed = parseMessage(app, message.content, app.registry);
    isCommand = Boolean(parsed && parsed.command);
  } catch (_) {
    // A message that cannot be parsed is not a command.
  }
  if (!isCommand) {
    const handledUpload = await handleMessageUploads({
      app,
      message,
      resolveChannel: async () => {
        const memberChannel = message.member?.voice?.channel;
        if (memberChannel) return memberChannel;
        const fixedId = String(app.music?.services?.config?.fixedVoiceChannelId || '');
        if (!fixedId) return null;
        return (
          message.guild.channels.cache.get(fixedId) || (await message.guild.channels.fetch(fixedId).catch(() => null))
        );
      },
    }).catch((err) => {
      warn('music', 'upload handling failed', err);
      return false;
    });
    if (handledUpload) return;
  }

  if (await app.gamesAr.handleText(message)) return; // ! games (Arabic group + solo races)
  if (await bot777.handleMessage(message, app)) return; // 777 prefix commands (separate system)
  if (await handleCommand(app, message)) return; // handled commands earn no XP

  // Admin-managed automatic replies (systems/autoresponder). A prefixed line is
  // a command attempt, never a trigger, so commands cannot answer themselves.
  await handleAutoReply(app, message);

  await app.levels.handleText(message).catch((err) => warn('levels', 'text xp failed', err));
  await autoEmoji.handleMessage(app, message);
}

module.exports = { name: Events.MessageCreate, execute, RANK_WORD };
