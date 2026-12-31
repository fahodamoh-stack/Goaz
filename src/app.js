'use strict';

const path = require('path');
const { installEmbedStyle, configureEmbedStyle, setThemeResolver } = require('./utils/embedStyle');
const { Settings } = require('./utils/settings');
const { Assets } = require('./utils/assets');
const { Cooldowns } = require('./utils/cooldown');
const { ComponentRateLimiter } = require('./utils/componentRateLimiter');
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
const { Licensing } = require('./licensing/licensing');
const { Sales } = require('./licensing/sales');
const { Branding } = require('./branding/branding');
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
  // Plans, licence keys and the feature gate. Every sold feature asks this.
  app.licensing = new Licensing(app);
  // "I want to buy": requests go to the owner as DMs, queued if he is away.
  app.sales = new Sales(app);
  // White-label: per-server name, colours, footer, language, emoji, modules.
  app.branding = new Branding(app);
  // Embeds built inside a server's event pick up that server's theme.
  setThemeResolver((guildId) => app.branding.themeFor(guildId));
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
