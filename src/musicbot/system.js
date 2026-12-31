'use strict';

const path = require('node:path');
const { createLogger } = require('./utils/logger');
const { AudioEngine } = require('./music/engine');
const { VoiceManager } = require('./music/voice-manager');
const { PanelManager } = require('./music/panel');
const { PlayerManager } = require('./managers/PlayerManager');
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
  config.token = process.env.DISCORD_TOKEN || config.token;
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

  const players = new PlayerManager({
    config,
    logger: logger.child('players'),
    engine,
    voice,
    panel,
    settings,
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
