'use strict';

const path = require('node:path');
const { createLogger } = require('./utils/logger');
const { AudioEngine } = require('./music/engine');
const { VoiceManager } = require('./music/voice-manager');
const { PanelManager } = require('./music/panel');
const { PlayerManager } = require('./managers/PlayerManager');
const { MusicBotPool } = require('./music/botPool');
const { UploadStore } = require('./music/uploads');
const { CommandRegistry } = require('./managers/CommandRegistry');
const { ComponentRouter } = require('./managers/ComponentRouter');
const { CooldownManager } = require('./managers/CooldownManager');
const { SearchSessionStore } = require('./managers/SearchSessionStore');
const { PlaylistStore } = require('./managers/PlaylistStore');
const { buildMusicConfig, JsonSettingsStore } = require('./compat');

const SRC = __dirname;

function createMusicSystem(app) {
  const rootDir = app.rootDir;
  const config = buildMusicConfig(rootDir, process.env);
  // Reuse the main bot token/client identity; commands register on the same app.
  // The main bot reads GLORY_BOT_TOKEN first; the music system must use the
  // same account, otherwise the pool would think there is no primary bot.
  config.token = process.env.GLORY_BOT_TOKEN || process.env.DISCORD_TOKEN || config.token;
  config.clientId = process.env.CLIENT_ID || config.clientId;

  const logger = createLogger({ dir: config.logsDir, level: config.logLevel, name: 'music' });
  const settings = new JsonSettingsStore({ store: app.store, config, logger: logger.child('settings') });
  const playlists = new PlaylistStore({ store: app.store, config, logger: logger.child('playlists') });
  const engine = new AudioEngine({ config, logger: logger.child('engine') });
  const voice = new VoiceManager({ config, logger: logger.child('voice') });
  // panel needs a client; we set it after app.client exists.
  const panel = new PanelManager({
    config,
    logger: logger.child('panel'),
    client: app.client,
    // Panel title/footer are customisable from /customize.
    titles: (guildId) => ({
      title: app.customize ? app.customize.render(guildId, 'music.panelTitle') : config.panel?.title,
      footer: app.customize ? app.customize.render(guildId, 'music.panelFooter') : config.panel?.footer,
    }),
  });

  // Every configured music account. The main bot is the first one; extra
  // accounts are picked up from config with no code change.
  const bots = new MusicBotPool({ config, logger: logger.child('bots'), primaryClient: app.client });
  // Uploaded audio: validated, downloaded to data/uploads, played from disk.
  const uploads = new UploadStore({ config, logger: logger.child('uploads') });

  const players = new PlayerManager({
    config,
    logger: logger.child('players'),
    engine,
    voice,
    panel,
    settings,
    bots,
    uploads,
  });

  const registry = new CommandRegistry({ logger: logger.child('commands') });
  registry.load(path.join(SRC, 'commands'));

  const components = new ComponentRouter({ logger: logger.child('components') });
  components.load({
    buttonsDir: path.join(SRC, 'buttons'),
    menusDir: path.join(SRC, 'menus'),
  });

  const services = {
    config,
    logger,
    settings,
    playlists,
    engine,
    voice,
    panel,
    players,
    bots,
    uploads,
    registry,
    components,
    cooldowns: new CooldownManager({ defaultMs: config.cooldownMs }),
    searchSessions: new SearchSessionStore(),
    client: app.client,
    db: { close() {} }, // compat (original used sqlite; we use main store)
  };

  // Load musicbot's own interaction/ready/voice/error handlers BUT we will not
  // double-register them as discord client listeners (main bot already has them).
  // Instead we expose a handler the main bot can delegate to.
  return { services, registry, components, logger, config };
}

module.exports = { createMusicSystem };
