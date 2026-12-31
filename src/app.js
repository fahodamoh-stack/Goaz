'use strict';

const path = require('path');
const { installEmbedStyle, configureEmbedStyle } = require('./utils/embedStyle');
const { Settings } = require('./utils/settings');
const { Assets } = require('./utils/assets');
const { Cooldowns } = require('./utils/cooldown');
const { ComponentRateLimiter } = require('./utils/componentRateLimiter');
const { SlashRateLimiter } = require('./utils/slashRateLimiter');
const { AntiNuke } = require('./systems/antiNuke');
const { AntiRaid } = require('./systems/antiRaid');
const { safeFetchBuffer } = require('./utils/safeFetch');
const { Coins } = require('./systems/coins');
const { Levels } = require('./systems/levels');
const { LevelUp } = require('./systems/levelUp');
const { Shop } = require('./systems/shop');
const { Tickets } = require('./tickets/tickets');
const { ReactionRoles } = require('./reactionRoles/reactionRoles');
const { GamesPanel } = require('./systems/gamesPanel');
const Games = require('./games');
const { TempVoice } = require('./systems/tempVoice');
const { PicturePanel } = require('./systems/picturePanel');
const { VoiceManager } = require('./voice/voice');
const { Registry } = require('./commands');
const { createMusicSystem } = require('./musicbot/system');

// SSRF-safe default downloader (protocol/port/hostname/DNS/redirect checks,
// pinned address, timeout and size cap). Tests inject a stub fetchBuffer.
async function defaultFetchBuffer(url, options) {
  return safeFetchBuffer(url, options);
}

// Wires every system into one container shared by commands, events and slash handlers.
function createApp({
  client,
  config,
  store,
  rootDir = path.join(__dirname, '..'),
  fetchBuffer,
  voiceLib,
  badwordsFile,
}) {
  installEmbedStyle();
  configureEmbedStyle(config);
  const app = {
    client,
    config,
    store,
    rootDir,
    badwordsFile:
      badwordsFile ||
      (process.env.GLORY_BADWORDS_FILE
        ? path.resolve(rootDir, process.env.GLORY_BADWORDS_FILE)
        : path.join(rootDir, 'badwords.json')),
    _guildId: null,
    readyDone: false,
    timers: [],
    voiceOnly: false,
    voiceOnlyChannelId: null,
  };
  Object.defineProperty(app, 'guildId', {
    get() {
      return app.settings.guildId || app._guildId;
    },
  });
  app.settings = new Settings(config, store);
  app.assets = new Assets(config, rootDir);
  app.cooldowns = new Cooldowns();
  app.componentLimiter = new ComponentRateLimiter(ComponentRateLimiter.optionsFromEnv());
  app.slashLimiter = new SlashRateLimiter(
    SlashRateLimiter.optionsFrom(config?.protection?.slashRateLimit, process.env),
  );
  // Protection systems keep state across events (burst counters, snapshots of
  // channels/roles, raid mode), so they live on the app container.
  app.antiNuke = new AntiNuke(app);
  app.antiRaid = new AntiRaid(app);
  app.fetchBuffer = fetchBuffer || defaultFetchBuffer;
  app.ignoreDeleted = new Set();
  app.coins = new Coins(store);
  app.levels = new Levels(app);
  app.levelUp = new LevelUp(app);
  app.shop = new Shop(app);
  app.shop.seedDefaults();
  app.tickets = new Tickets(app);
  app.reactionRoles = new ReactionRoles(app);
  app.gamesPanel = new GamesPanel(app);
  app.games = new Games(app);
  app.tempVoice = new TempVoice(app);
  app.picturePanel = new PicturePanel(app);
  app.voice = voiceLib ? new VoiceManager(app, voiceLib) : new VoiceManager(app);
  app.registry = new Registry();
  // Integrated music system (separate commands, uses main bot client + data store)
  try {
    app.music = createMusicSystem(app);
  } catch (err) {
    console.error('[music] failed to initialize music system:', err && err.message ? err.message : err);
    app.music = null;
  }
  return app;
}

module.exports = { createApp, defaultFetchBuffer };
