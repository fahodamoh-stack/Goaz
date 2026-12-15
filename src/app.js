'use strict';

const path = require('path');
const { Settings } = require('./utils/settings');
const { Assets } = require('./utils/assets');
const { Cooldowns } = require('./utils/cooldown');
const { Coins } = require('./systems/coins');
const { Levels } = require('./systems/levels');
const { LevelUp } = require('./systems/levelUp');
const { Shop } = require('./systems/shop');
const { Tickets } = require('./tickets/tickets');
const { ReactionRoles } = require('./reactionRoles/reactionRoles');
const { GamesPanel } = require('./systems/gamesPanel');
const { TempVoice } = require('./systems/tempVoice');
const { PicturePanel } = require('./systems/picturePanel');
const { VoiceManager } = require('./voice/voice');
const { MusicManager } = require('./music');
const { Registry } = require('./commands');

async function defaultFetchBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} while fetching ${new URL(url).hostname}`);
  return Buffer.from(await res.arrayBuffer());
}

// Wires every system into one container shared by commands, events and slash handlers.
function createApp({ client, config, store, rootDir = path.join(__dirname, '..'), fetchBuffer, voiceLib }) {
  const app = {
    client, config, store, rootDir, _guildId: null, readyDone: false, timers: [],
    // Music-worker mode: this process is a spare music bot — audio only, no
    // commands/panels/levels/welcome/logs (MUSIC-WORKERS.md). Triggered by
    // GLORY_MUSIC_WORKER=1 OR by the branch config (music.mode === 'worker'),
    // so a plain Restart after a GitHub update is enough — no .env edit needed.
    isMusicWorker: process.env.GLORY_MUSIC_WORKER === '1' || (config && config.music && config.music.mode === 'worker'),
    workerTag: process.env.GLORY_WORKER_TAG || null,
    // A worker's idle home voice room (it sits there between jobs and returns
    // there when a temp room empties). Falls back to channels.voice247.
    workerHomeChannelId: process.env.GLORY_WORKER_HOME_CHANNEL_ID || null,
  };
  Object.defineProperty(app, 'guildId', {
    get() {
      return app.settings.guildId || app._guildId;
    },
  });
  app.settings = new Settings(config, store);
  app.assets = new Assets(config, rootDir);
  app.cooldowns = new Cooldowns();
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
  app.tempVoice = new TempVoice(app);
  app.picturePanel = new PicturePanel(app);
  app.voice = voiceLib ? new VoiceManager(app, voiceLib) : new VoiceManager(app);
  // Constructed here (before login) so the Shoukaku connector is listening
  // when the client becomes ready. Disabled in config => fully inert.
  app.music = new MusicManager(app);
  app.registry = new Registry();
  return app;
}

module.exports = { createApp, defaultFetchBuffer };
