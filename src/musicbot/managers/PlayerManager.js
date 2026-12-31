'use strict';

const { GuildPlayer } = require('../music/player');
const { KeyedLock } = require('../utils/lock');
const { describeError } = require('../utils/errors');

/** One player per guild, created on demand, destroyed when empty. */
class PlayerManager {
  constructor({ config, logger, engine, voice, panel, settings, bots = null, uploads = null, createPlayer }) {
    this.config = config;
    this.logger = logger;
    this.engine = engine;
    this.voice = voice;
    this.panel = panel;
    this.settings = settings;
    this.bots = bots;
    this.uploads = uploads;
    this.players = new Map();
    this.lock = new KeyedLock();
    this.createPlayer = createPlayer;
  }

  get(guildId) {
    return this.players.get(guildId) || null;
  }

  getOrCreate(guildId, { textChannelId } = {}) {
    const existing = this.players.get(guildId);
    if (existing && !existing.destroyed) {
      if (textChannelId) existing.textChannelId = textChannelId;
      return existing;
    }

    const settings = this.settings.get(guildId);
    const player = new GuildPlayer({
      guildId,
      config: this.config,
      logger: this.logger.child(`guild:${guildId}`),
      engine: this.engine,
      voice: this.voice,
      panel: this.panel,
      settings: this.settings,
      lock: this.lock,
      bots: this.bots,
      uploads: this.uploads,
      ...(this.createPlayer ? { createPlayer: this.createPlayer } : {}),
    });

    if (textChannelId) player.textChannelId = textChannelId;
    this.players.set(guildId, player);
    this.logger.info('player created', {
      guildId,
      volume: player.volume,
      loop: player.queue.loopMode,
      settings: Boolean(settings),
    });
    return player;
  }

  async destroy(guildId, options) {
    const player = this.players.get(guildId);
    if (!player) return false;
    try {
      await player.destroy(options);
    } catch (error) {
      this.logger.error('player destroy failed', { guildId, error: describeError(error) });
    }
    this.players.delete(guildId);
    this.panel.clearTimer(guildId);
    return true;
  }

  async destroyAll() {
    for (const guildId of [...this.players.keys()]) {
      await this.destroy(guildId, { leave: true });
    }
  }

  get size() {
    return this.players.size;
  }
}

module.exports = { PlayerManager };
