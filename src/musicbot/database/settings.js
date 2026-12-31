'use strict';

const { LOOP_MODES } = require('../config');
const { normalizeQuality } = require('../music/quality');

/**
 * Per-guild settings in SQLite. Never stores the token or any secret.
 * Values are cached in memory and written through on change.
 */
class SettingsStore {
  constructor({ db, config, logger }) {
    this.db = db;
    this.config = config;
    this.logger = logger;
    this.cache = new Map();

    this.selectStmt = db.prepare('SELECT * FROM guild_settings WHERE guild_id = ?');
    this.upsertStmt = db.prepare(`
      INSERT INTO guild_settings (guild_id, volume, loop_mode, panel_channel_id, panel_message_id, auto_leave, dj_role_id, updated_at)
      VALUES (@guild_id, @volume, @loop_mode, @panel_channel_id, @panel_message_id, @auto_leave, @dj_role_id, @updated_at)
      ON CONFLICT(guild_id) DO UPDATE SET
        volume = excluded.volume,
        loop_mode = excluded.loop_mode,
        panel_channel_id = excluded.panel_channel_id,
        panel_message_id = excluded.panel_message_id,
        auto_leave = excluded.auto_leave,
        dj_role_id = excluded.dj_role_id,
        updated_at = excluded.updated_at
    `);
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

  rowToSettings(row) {
    const defaults = this.defaults();
    if (!row) return defaults;
    return {
      volume: Number.isFinite(row.volume) ? row.volume : defaults.volume,
      loopMode: LOOP_MODES.includes(row.loop_mode) ? row.loop_mode : defaults.loopMode,
      panelChannelId: row.panel_channel_id || null,
      panelMessageId: row.panel_message_id || null,
      autoLeave: row.auto_leave === null || row.auto_leave === undefined ? defaults.autoLeave : Boolean(row.auto_leave),
      djRoleId: row.dj_role_id || null,
      quality: normalizeQuality(row.quality || this.config.audioQuality),
    };
  }

  get(guildId) {
    if (!guildId) return this.defaults();
    if (this.cache.has(guildId)) return this.cache.get(guildId);
    const row = this.selectStmt.get(guildId);
    const settings = this.rowToSettings(row);
    this.cache.set(guildId, settings);
    return settings;
  }

  save(guildId, patch) {
    const current = this.get(guildId);
    const next = { ...current, ...patch };
    this.upsertStmt.run({
      guild_id: guildId,
      volume: next.volume,
      loop_mode: next.loopMode,
      panel_channel_id: next.panelChannelId,
      panel_message_id: next.panelMessageId,
      auto_leave: next.autoLeave ? 1 : 0,
      dj_role_id: next.djRoleId,
      updated_at: Date.now(),
    });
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
    const next = normalizeQuality(quality);
    // The quality column is added by openDatabase's migration; older files
    // without it keep the default instead of failing a write.
    try {
      this.db.prepare('UPDATE guild_settings SET quality = ? WHERE guild_id = ?').run(next, guildId);
    } catch (_) {
      /* column missing: cache only */
    }
    const current = this.get(guildId);
    const merged = { ...current, quality: next };
    this.cache.set(guildId, merged);
    return merged;
  }

  setAutoLeave(guildId, autoLeave) {
    return this.save(guildId, { autoLeave: Boolean(autoLeave) });
  }

  count() {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM guild_settings').get();
    return row ? row.n : 0;
  }

  invalidate(guildId) {
    this.cache.delete(guildId);
  }
}

module.exports = { SettingsStore };
