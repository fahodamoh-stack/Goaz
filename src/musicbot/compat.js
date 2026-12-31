'use strict';

const path = require('node:path');
const { buildConfig, LOOP_MODES } = require('./config');
const { normalizeQuality } = require('./music/quality');

function buildMusicConfig(rootDir, env = process.env) {
  // Reuse musicbot defaults/env, but anchor paths to the main bot's data dir.
  const cfg = buildConfig(env, {});
  cfg.root = rootDir;
  cfg.logsDir = path.join(rootDir, 'data', 'music-logs');
  cfg.databaseDir = path.join(rootDir, 'data');
  cfg.databaseFile = path.join(rootDir, 'data', 'music-settings.sqlite'); // unused by JSON store, kept for compat
  return cfg;
}

class JsonSettingsStore {
  constructor({ store, config, logger }) {
    this.store = store;
    this.config = config;
    this.logger = logger;
    this.cache = new Map();
  }

  defaults() {
    return {
      volume: this.config.defaultVolume,
      loopMode: this.config.defaultLoopMode,
      panelChannelId: null,
      panelMessageId: null,
      autoLeave: this.config.autoLeave,
      djRoleId: null,
      quality: normalizeQuality(this.config.audioQuality),
    };
  }

  _key(guildId) {
    return `musicSettings.${guildId}`;
  }

  get(guildId) {
    if (!guildId) return this.defaults();
    if (this.cache.has(guildId)) return this.cache.get(guildId);
    const row = this.store.getPath(this._key(guildId), null);
    const defaults = this.defaults();
    const settings =
      row && typeof row === 'object'
        ? {
            volume: Number.isFinite(row.volume) ? row.volume : defaults.volume,
            loopMode: LOOP_MODES.includes(row.loopMode) ? row.loopMode : defaults.loopMode,
            panelChannelId: row.panelChannelId || null,
            panelMessageId: row.panelMessageId || null,
            autoLeave:
              row.autoLeave === undefined || row.autoLeave === null ? defaults.autoLeave : Boolean(row.autoLeave),
            djRoleId: row.djRoleId || null,
            quality: normalizeQuality(row.quality || this.config.audioQuality),
          }
        : defaults;
    this.cache.set(guildId, settings);
    return settings;
  }

  save(guildId, patch) {
    const current = this.get(guildId);
    const next = { ...current, ...patch };
    this.store.setPath(this._key(guildId), next);
    this.cache.set(guildId, next);
    return next;
  }

  setVolume(guildId, volume) {
    return this.save(guildId, { volume: Math.max(0, Math.min(this.config.maxVolume, Math.round(volume))) });
  }

  setLoopMode(guildId, loopMode) {
    if (!LOOP_MODES.includes(loopMode)) return this.get(guildId);
    return this.save(guildId, { loopMode });
  }

  setPanel(guildId, channelId, messageId) {
    return this.save(guildId, { panelChannelId: channelId, panelMessageId: messageId });
  }

  setQuality(guildId, quality) {
    return this.save(guildId, { quality: normalizeQuality(quality) });
  }

  setAutoLeave(guildId, autoLeave) {
    return this.save(guildId, { autoLeave: Boolean(autoLeave) });
  }

  count() {
    const all = this.store.getPath('musicSettings', {}) || {};
    return Object.keys(all).length;
  }

  invalidate(guildId) {
    this.cache.delete(guildId);
  }
}

module.exports = { buildMusicConfig, JsonSettingsStore };
