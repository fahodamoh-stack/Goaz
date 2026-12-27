'use strict';

require('dotenv').config({ quiet: true });

const path = require('node:path');
const { Client, GatewayIntentBits } = require('discord.js');

const { config } = require('./config');
const { createLogger } = require('./utils/logger');
const { openDatabase } = require('./database');
const { SettingsStore } = require('./database/settings');
const { AudioEngine } = require('./music/engine');
const { VoiceManager } = require('./music/voice-manager');
const { PanelManager } = require('./music/panel');
const { PlayerManager } = require('./managers/PlayerManager');
const { CommandRegistry } = require('./managers/CommandRegistry');
const { ComponentRouter } = require('./managers/ComponentRouter');
const { CooldownManager } = require('./managers/CooldownManager');
const { SearchSessionStore } = require('./managers/SearchSessionStore');
const { PlaylistStore } = require('./managers/PlaylistStore');
const { loadEvents } = require('./events');
const { describeError } = require('./utils/errors');

const SRC = __dirname;

function buildServices({ client, logger }) {
  const db = openDatabase({ file: config.databaseFile, logger });
  const settings = new SettingsStore({ db, config, logger: logger.child('settings') });
  const playlists = new PlaylistStore({ config, logger: logger.child('playlists') });
  const engine = new AudioEngine({ config, logger: logger.child('engine') });
  const voice = new VoiceManager({ config, logger: logger.child('voice') });
  const panel = new PanelManager({ config, logger: logger.child('panel'), client });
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

  return {
    config,
    logger,
    db,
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
  };
}

async function start() {
  const logger = createLogger({ dir: config.logsDir, level: config.logLevel, name: 'bot' });

  if (!config.token) {
    logger.error('DISCORD_TOKEN is missing. Copy .env.example to .env and paste your bot token.');
    process.exitCode = 1;
    return null;
  }
  if (!config.clientId) {
    logger.warn('CLIENT_ID is missing: `npm run deploy` will not work until you set it.');
  }

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  const services = buildServices({ client, logger });
  services.client = client;

  loadEvents(client, services);

  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled rejection', { error: describeError(reason) });
  });
  process.on('uncaughtException', (error) => {
    logger.error('uncaught exception', { error: describeError(error) });
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutting down', { signal });
    try {
      await services.players.destroyAll();
    } catch (error) {
      logger.error('player shutdown failed', { error: describeError(error) });
    }
    try {
      client.destroy();
    } catch (error) {
      logger.debug('client destroy failed', { error: describeError(error) });
    }
    try {
      services.db.close();
    } catch (error) {
      logger.debug('db close failed', { error: describeError(error) });
    }
    logger.info('shutdown complete');
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  try {
    await client.login(config.token);
  } catch (error) {
    logger.error('login failed. Check DISCORD_TOKEN.', { error: describeError(error) });
    process.exitCode = 1;
    return null;
  }

  return { client, services };
}

if (require.main === module) {
  start().catch((error) => {
    // Last line of defence: never leave the process in a half-started state.
    // eslint-disable-next-line no-console
    console.error('fatal startup error:', error);
    process.exit(1);
  });
}

module.exports = { start, buildServices };
