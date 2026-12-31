'use strict';

const path = require('path');
const { installEmbedStyle, configureEmbedStyle, setThemeResolver } = require('./utils/embedStyle');
const { configureEmojiResolver } = require('./ui/components');
const { formatById } = require('./utils/emoji');
const { LOG_EMOJI_IDS } = require('./logs/logEmojis');
const { Settings } = require('./utils/settings');
const { Assets } = require('./utils/assets');
const { Cooldowns } = require('./utils/cooldown');
const { ComponentRateLimiter } = require('./utils/componentRateLimiter');
const { SlashRateLimiter } = require('./utils/slashRateLimiter');
const { AntiNuke } = require('./systems/antiNuke');
const { AntiRaid } = require('./systems/antiRaid');
const { safeFetchBuffer } = require('./utils/safeFetch');
const { Customize } = require('./systems/customize');
const { Coins } = require('./systems/coins');
const { Levels } = require('./systems/levels');
const { LevelUp } = require('./systems/levelUp');
const { Shop } = require('./systems/shop');
const { Tickets } = require('./tickets/tickets');
const { ReactionRoles } = require('./reactionRoles/reactionRoles');
const { RolePanels } = require('./reactionRoles/rolePanels');
const { GamesPanel } = require('./systems/gamesPanel');
const Games = require('./games');
const GamesAr = require('./games/ar');
const { TempVoice } = require('./systems/tempVoice');
const { PicturePanel } = require('./systems/picturePanel');
const { VoiceManager } = require('./voice/voice');
const { Registry } = require('./commands');
const { createSecurity } = require('./security');
const { Licensing } = require('./licensing/licensing');
const { Sales } = require('./licensing/sales');
const { Branding } = require('./branding/branding');
const { createMusicSystem } = require('./musicbot/system');
const { Dashboard } = require('./systems/dashboard');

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
  // Pills resolve their icon from the bot's own emoji maps: a key or an id is
  // looked up in config.emojis, then the log map, then the application-emoji
  // cache. An id that is not known renders as plain text, never a broken token.
  configureEmojiResolver((input) => {
    const key = String(input || '').trim();
    if (!key) return null;
    const id = /^\d{15,25}$/.test(key) ? key : config.emojis?.[key] || LOG_EMOJI_IDS[key];
    if (!id) return null;
    return formatById(id);
  });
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
  // Everything the bot says and shows, changeable from /customize.
  app.customize = new Customize(app);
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
  app.rolePanels = new RolePanels(app);
  app.gamesPanel = new GamesPanel(app);
  app.games = new Games(app);
  // Arabic ! games (group + solo races) with their own channel lock and points.
  app.gamesAr = new GamesAr(app);
  app.tempVoice = new TempVoice(app);
  app.picturePanel = new PicturePanel(app);
  app.voice = voiceLib ? new VoiceManager(app, voiceLib) : new VoiceManager(app);
  app.registry = new Registry();
  // Security suite (verification, honeypot, anti-raid): own modules, own config,
  // own log events, wired to the same event pipeline as everything else.
  app.security = createSecurity(app);
  // Settings hub: applies any dashboard overrides saved earlier, then serves
  // the panels. Built after the systems it reads (shop, settings, music).
  app.dashboard = new Dashboard(app);
  // Apply emoji overrides from the server to the shared embed theme.
  try {
    app.customize.applyTheme();
  } catch (err) {
    console.error('[customize] could not apply emoji overrides:', err && err.message ? err.message : err);
  }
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
