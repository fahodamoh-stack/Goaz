'use strict';

const { ActivityType, Events } = require('discord.js');
const { loadApplicationEmojis } = require('../utils/emoji');
const { registerSlash } = require('../slash');
const { restoreTempBans } = require('../moderation/moderation');
const { catchUpForumThanks } = require('../systems/forum');
const { startDailyStats } = require('../systems/stats');
const { warn } = require('../utils/errors');

// Discovers the single guild: config.guildId when set, otherwise the first guild.
function discoverGuild(app) {
  const { client, settings } = app;
  const guild = (settings.guildId && client.guilds.cache.get(settings.guildId)) || client.guilds.cache.first();
  if (guild) app._guildId = guild.id;
  return guild || null;
}

// ready order: presence -> application emojis -> ticket panel -> color panel -> slash -> voice.
async function execute(app) {
  if (app.readyDone) {
    console.log('[ready] already initialised; skipping duplicate startup');
    return false;
  }
  app.readyDone = true;
  const { client, config } = app;
  const guild = discoverGuild(app);

  try {
    client.user.setPresence({ activities: [{ name: config.activity, type: ActivityType.Watching }], status: 'online' });
  } catch (err) {
    warn('ready', 'could not set presence', err);
  }
  await loadApplicationEmojis(client);
  await app.tickets.refreshPanel();
  await app.reactionRoles.refreshPanel();
  if (guild) await app.shop.refreshPanel(guild);

  if (guild) {
    try {
      await registerSlash(app, guild);
    } catch (err) {
      warn('ready', 'slash registration failed', err);
    }
    const removed = app.tickets.cleanup(guild);
    if (removed) console.log(`[tickets] removed ${removed} record(s) of deleted channels`);
    app.tickets.restoreExpiryTimers();
    app.levels.seedVoice(client);
    await catchUpForumThanks(app);
    startDailyStats(app);
  } else {
    console.warn('[ready] the bot is not in any server; slash commands were not registered');
  }
  restoreTempBans(app);

  app.voice.seedDefault();
  const target = app.settings.voiceChannel;
  if (target) await app.voice.join(target);
  app.voice.startWatchdog();

  const flusher = setInterval(() => app.levels.flushVoice(Date.now(), true), 5 * 60 * 1000);
  if (typeof flusher.unref === 'function') flusher.unref();
  app.timers.push(flusher);
  console.log(`[ready] logged in as ${client.user.tag}`);
  return true;
}

module.exports = { name: Events.ClientReady, once: true, execute, discoverGuild };
