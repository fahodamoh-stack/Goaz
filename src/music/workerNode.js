'use strict';

const { NativeAdapter } = require('./nativeAdapter');
const { FakeAdapter } = require('./adapters');
const { warn } = require('../utils/errors');

// Dumb audio node (worker bots): joins the room the main bot names, plays
// what it is sent through the native engine, reports status back. No panels,
// no queue, no commands — sound only.
class WorkerNode {
  constructor(app, { sendStatus, createAdapter, fake = false } = {}) {
    this.app = app;
    this.sendStatus = sendStatus || null;
    this.fake = fake;
    this.createAdapter =
      createAdapter ||
      ((guildId, callbacks) => (fake ? new FakeAdapter(callbacks) : new NativeAdapter(guildId, app, callbacks)));
    this.rooms = new Map(); // roomId -> adapter (playing rooms only)
    this.homeRoomId = null;
    this.homeAdapter = null;
    this._statusTimer = null;
    // Rooms other workers have claimed (from their claim announcements):
    // workers are optional extras — any subset online keeps the music going,
    // and nobody double-joins a room another worker already owns.
    this.claimedByOthers = new Map(); // roomId -> bot userId
    this._chains = new Map(); // roomId -> promise chain (serializes commands per room)
  }

  _ownId() {
    return this.app.client?.user?.id || null;
  }

  async _report(obj) {
    if (this.sendStatus) await this.sendStatus(obj).catch(() => {});
  }

  _callbacksFor(room) {
    return {
      onStart: () => {
        this._report({ type: 'status', room, event: 'started', positionMs: 0 }).catch(() => {});
        this._startTicker();
      },
      onEnd: (reason) => {
        this._report({ type: 'status', room, event: 'ended', reason: reason || 'finished', positionMs: 0 }).catch(() => {});
      },
      onException: (err) => {
        this._report({ type: 'status', room, event: 'error', error: String((err && err.message) || err) }).catch(() => {});
      },
      onUpdate: () => {},
      onDisconnect: () => {},
    };
  }

  homeChannel() {
    return (
      this.app.workerHomeChannelId ||
      (this.app.settings && this.app.settings.channel && this.app.settings.channel('voice247')) ||
      (this.app.config && this.app.config.channels && this.app.config.channels.voice247) ||
      null
    );
  }

  // Sit idle (connected,silent) in this worker's own room between jobs.
  async seatHome(guild) {
    const home = this.homeChannel();
    if (!home || !guild) return false;
    // Busy playing somewhere else: stay there (one room at a time per bot).
    if ([...this.rooms.values()].some((a) => a.current)) return false;
    this.homeRoomId = home;
    if (this.homeAdapter && this.homeAdapter.isConnected && this.homeAdapter.isConnected()) return true;
    if (this.homeAdapter && this.homeAdapter.channelId === home && this.homeAdapter.connected) return true;
    try {
      const adapter = this.createAdapter(guild.id, this._callbacksFor(home));
      await adapter.connect(home);
      this.homeAdapter = adapter;
      return true;
    } catch (err) {
      warn('workerNode', 'home seat failed', err);
      return false;
    }
  }

  _releaseHome() {
    if (this.homeAdapter) {
      const adapter = this.homeAdapter;
      this.homeAdapter = null;
      Promise.resolve(adapter.destroy()).catch(() => {});
    }
  }

  async _seatHomeSoon() {
    try {
      const guild = this.app.client.guilds.cache.first();
      if (guild) await this.seatHome(guild);
    } catch (_) { /* next job seats us anyway */ }
  }

  _adapterFor(guildId, room) {
    let adapter = this.rooms.get(room);
    if (!adapter) {
      adapter = this.createAdapter(guildId, this._callbacksFor(room));
      this.rooms.set(room, adapter);
    }
    return adapter;
  }

  _startTicker() {
    if (this._statusTimer) return;
    this._statusTimer = setInterval(() => {
      for (const [room, adapter] of this.rooms) {
        if (adapter.current) {
          this._report({
            type: 'status',
            room,
            event: 'position',
            positionMs: adapter.getPosition ? adapter.getPosition() : 0,
            paused: Boolean(adapter.paused),
          }).catch(() => {});
        }
      }
    }, 5000);
    if (typeof this._statusTimer.unref === 'function') this._statusTimer.unref();
  }

  _reportPosition(room, adapter) {
    return this._report({
      type: 'status',
      room,
      event: 'position',
      positionMs: adapter && adapter.getPosition ? adapter.getPosition() : 0,
      paused: Boolean(adapter && adapter.paused),
    });
  }

  // Commands for one room run strictly in order (join finishes before play
  // starts — the main bot fires them back-to-back).
  handleCommand(msg) {
    if (!msg || typeof msg !== 'object' || !msg.type) return Promise.resolve(false);
    if (msg.type === 'status') return this._handleCommand(msg); // claim bookkeeping is instant
    const room = msg.room ? String(msg.room) : '__none';
    const prev = this._chains.get(room) || Promise.resolve();
    const run = prev.then(() => this._handleCommand(msg));
    this._chains.set(room, run.catch(() => {}));
    return run;
  }

  async _handleCommand(msg) {
    if (!msg || typeof msg !== 'object' || !msg.type) return false;
    const room = msg.room ? String(msg.room) : null;
    // Claim bookkeeping from other workers (status lines ride the same channel).
    if (msg.type === 'status') {
      const by = msg.by ? String(msg.by) : null;
      if (msg.event === 'claimed' && room && by && by !== String(this._ownId())) this.claimedByOthers.set(room, by);
      if (msg.event === 'left' && room) this.claimedByOthers.delete(room);
      return true;
    }
    // Stand down politely: claimed room, or busy playing in another room.
    // Any subset of workers may be offline — the rest simply take the work.
    if (msg.type === 'join' || msg.type === 'play') {
      if (room && this.claimedByOthers.has(room)) return true;
      const mine = room ? this.rooms.get(room) : null;
      if (!mine && [...this.rooms.values()].some((a) => a.current)) return true;
      if (room) {
        this.claimedByOthers.delete(room);
        await this._report({ type: 'status', room, event: 'claimed', by: this._ownId() });
      }
    }
    try {
      if (msg.type === 'join') {
        const adapter = this._adapterFor(msg.guildId, room);
        await adapter.connect(room);
        this._releaseHome();
      } else if (msg.type === 'play') {
        const adapter = this._adapterFor(msg.guildId, room);
        if (!(adapter.isConnected ? adapter.isConnected() : adapter.connected)) await adapter.connect(room);
        this._releaseHome();
        await adapter.play(msg.track);
      } else if (msg.type === 'stop') {
        const adapter = this.rooms.get(room);
        if (adapter) await adapter.stopTrack();
      } else if (msg.type === 'pause') {
        const adapter = this.rooms.get(room);
        if (adapter) await adapter.setPaused(true);
        await this._reportPosition(room, adapter);
      } else if (msg.type === 'resume') {
        const adapter = this.rooms.get(room);
        if (adapter) await adapter.setPaused(false);
        await this._reportPosition(room, adapter);
      } else if (msg.type === 'volume') {
        const adapter = this.rooms.get(room);
        if (adapter) await adapter.setVolume(msg.volume);
      } else if (msg.type === 'leave') {
        const adapter = this.rooms.get(room);
        if (adapter) {
          this.rooms.delete(room);
          await adapter.destroy().catch(() => {});
        }
        this.claimedByOthers.delete(room);
        await this._report({ type: 'status', room, event: 'left', by: this._ownId() });
        await this._seatHomeSoon();
      } else {
        return false;
      }
      return true;
    } catch (err) {
      warn('workerNode', `command ${msg.type} failed`, err);
      await this._report({ type: 'status', room, event: 'error', error: String((err && err.message) || err) });
      return true;
    }
  }
}

module.exports = { WorkerNode };
