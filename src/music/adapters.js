'use strict';

const { warn } = require('../utils/errors');

// Player adapters: the small surface the MusicManager drives.
//   connect(channelId) / play(record) / stopTrack() / setPaused(bool)
//   setVolume(percent) / setFilters(options|null) / getPosition() / destroy()
// Callbacks (all optional): onStart(record, lavalinkTrack), onEnd(reason,
// record), onException(error, record), onUpdate(positionMs), onDisconnect().
//
// ShoukakuAdapter talks to a real Lavalink v4 node. FakeAdapter is an
// in-memory player used by the test-suite (and by `enableFake()`), so the
// whole panel flow can be exercised without a Lavalink server.

class ShoukakuAdapter {
  constructor(shoukaku, guildId, callbacks = {}) {
    this.shoukaku = shoukaku;
    this.guildId = guildId;
    this.callbacks = callbacks;
    this.player = null;
    this.channelId = null;
    this.current = null;
  }

  isConnected() {
    return Boolean(this.player);
  }

  async connect(channelId) {
    if (this.player && this.channelId === channelId) return this.player;
    const existing = this.shoukaku.connections.get(this.guildId);
    if (existing && existing.channelId && existing.channelId !== channelId) {
      // Moving rooms: drop the old connection first so the join is clean.
      this.player = null;
      this.channelId = null;
      this.current = null;
      await this.shoukaku.leaveVoiceChannel(this.guildId).catch(() => {});
    }
    const player = await this.shoukaku.joinVoiceChannel({
      guildId: this.guildId,
      shardId: 0,
      channelId,
      deaf: true,
      mute: false,
    });
    this.player = player;
    this.channelId = channelId;
    if (!player.__gloryBound) {
      player.__gloryBound = true;
      player.on('start', (data) => {
        if (this.callbacks.onStart) this.callbacks.onStart(this.current, data && data.track);
      });
      player.on('end', (data) => {
        const record = this.current;
        if (this.callbacks.onEnd) this.callbacks.onEnd(data && data.reason, record);
      });
      player.on('exception', (data) => {
        if (this.callbacks.onException) this.callbacks.onException(data && data.exception, this.current);
      });
      player.on('stuck', (data) => {
        if (this.callbacks.onException) this.callbacks.onException(new Error('track stuck'), this.current);
      });
      player.on('update', (data) => {
        if (this.callbacks.onUpdate) this.callbacks.onUpdate(data?.state?.position || 0);
      });
      player.on('closed', () => {
        if (this.callbacks.onDisconnect) this.callbacks.onDisconnect();
      });
    }
    return player;
  }

  async play(record) {
    if (!this.player) throw new Error('music player is not connected');
    if (!record || !record.encoded) throw new Error('track has no Lavalink data');
    this.current = record;
    await this.player.playTrack({ track: { encoded: record.encoded } });
  }

  async stopTrack() {
    if (!this.player) return;
    await this.player.stopTrack();
  }

  async setPaused(paused) {
    if (!this.player) return;
    await this.player.setPaused(Boolean(paused));
  }

  async setVolume(percent) {
    if (!this.player) return;
    const pct = Math.min(100, Math.max(0, Number(percent) || 0));
    await this.player.setGlobalVolume(Math.round(pct * 10));
  }

  async setFilters(options) {
    if (!this.player) return;
    if (!options) await this.player.clearFilters();
    else await this.player.setFilters(options);
  }

  getPosition() {
    return this.player ? this.player.position || 0 : 0;
  }

  async destroy() {
    this.player = null;
    this.channelId = null;
    this.current = null;
    await this.shoukaku.leaveVoiceChannel(this.guildId).catch((err) => {
      warn('music', `leaveVoiceChannel ${this.guildId} failed`, err);
    });
  }
}

class FakeAdapter {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.current = null;
    this.connected = false;
    this.channelId = null;
    this.paused = false;
    this.volume = null;
    this.filters = undefined;
    this.filtersCalls = 0;
    this._startedAt = 0;
    this._pausedAccum = 0;
  }

  isConnected() {
    return this.connected;
  }

  async connect(channelId) {
    this.channelId = channelId;
    this.connected = true;
  }

  async play(record) {
    this.current = record;
    this.paused = false;
    this._startedAt = Date.now();
    this._pausedAccum = 0;
    const cb = this.callbacks;
    queueMicrotask(() => {
      if (cb.onStart) cb.onStart(record);
    });
  }

  async stopTrack() {
    if (!this.current) return;
    const record = this.current;
    this.current = null;
    queueMicrotask(() => {
      if (this.callbacks.onEnd) this.callbacks.onEnd('stopped', record);
    });
  }

  // Test helper: simulate the track finishing on its own.
  finishCurrent() {
    if (!this.current) return false;
    const record = this.current;
    this.current = null;
    if (this.callbacks.onEnd) this.callbacks.onEnd('finished', record);
    return true;
  }

  async setPaused(paused) {
    const next = Boolean(paused);
    if (this.paused === next) return;
    if (next) {
      this._pausedAccum += Date.now() - this._startedAt;
    } else {
      this._startedAt = Date.now();
    }
    this.paused = next;
  }

  async setVolume(percent) {
    this.volume = percent;
  }

  async setFilters(options) {
    this.filters = options;
    this.filtersCalls += 1;
  }

  getPosition() {
    if (!this.current) return 0;
    if (this.paused) return this._pausedAccum;
    return this._pausedAccum + (Date.now() - this._startedAt);
  }

  async destroy() {
    this.current = null;
    this.connected = false;
    this.channelId = null;
  }
}

module.exports = { ShoukakuAdapter, FakeAdapter };
