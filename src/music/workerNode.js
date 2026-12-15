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
    this._heartbeat = null;
    // Delivery ids already executed (the main bot re-sends a line until it
    // hears the receipt back — a duplicate must not restart the track).
    this._seenDid = new Set();
    // Ids reserved by an enqueue that has not reached execution yet: a retry
    // arriving while the first copy still waits in the chain must not be
    // queued a second time.
    this._pendingDid = new Set();
    // Last rejoin attempt per room (someone kicking the bot out repeatedly
    // must not turn into a join loop).
    this._lastRejoin = new Map();
    // Previous hello message (own messages are always deletable): each new
    // hello/ping-reply removes the last one so discovery never piles up.
    this._lastHelloMsg = null;
  }

  // Receipt: echoed once the node accepts the command (after the stand-down
  // checks), so the main bot stops re-sending while execution proceeds.
  _ack(msg) {
    const did = msg && msg.did ? String(msg.did) : null;
    if (!did) return;
    this._pendingDid.delete(did);
    this._seenDid.add(did);
    if (this._seenDid.size > 300) {
      this._seenDid.delete(this._seenDid.values().next().value); // oldest first
    }
    this._report({ type: 'status', room: msg.room || null, event: 'ack', did, by: this._ownId() }).catch(() => {});
  }

  // Presence: the main bot addresses every command to exactly one node, so it
  // must know who is online. Announced ONCE at startup; after that the nodes
  // only answer the main bot's periodic ping (see the `ping` command below)
  // instead of hello-spamming the control channel every 20 seconds.
  startHeartbeat() {
    if (this._heartbeat) return;
    this._heartbeat = true; // announced once; the ping replies keep us known
    this._report({ type: 'status', event: 'hello', by: this._ownId() }).catch(() => {});
  }

  // One bot per room: if another bot (the main bot excluded — it may be
  // seated in the room without playing) is already in there, stand down and
  // let the main bot hand the job to somebody else. Checked against the
  // channel members first, then the raw voice states, because the member
  // cache can be cold on a freshly started bot.
  async _roomTaken(guildId, roomId) {
    try {
      const guild = this.app.client?.guilds?.cache?.get(String(guildId));
      if (!guild) return false;
      const room = String(roomId);
      const me = String(this._ownId() || '');
      const mainId = String(
        process.env.GLORY_MAIN_BOT_ID || (this.app.config && this.app.config.music && this.app.config.music.mainBotId) || '',
      );
      // Unknown occupants are never treated as blockers: humans must not be
      // able to keep the music out of their own room.
      const blocks = (id, member) => String(id) !== me && String(id) !== mainId && Boolean(member && member.user?.bot);
      const channel = guild.channels?.cache?.get(room);
      const members = channel && channel.members;
      if (members && typeof members.some === 'function' && members.size > 0) {
        if (members.some((m) => m && blocks(m.id, m))) return true;
      }
      const states = guild.voiceStates && guild.voiceStates.cache;
      if (states && typeof states.some === 'function') {
        return states.some(
          (s) => s && String(s.channelId) === room && blocks(s.id, s.member || guild.members?.cache?.get(s.id)),
        );
      }
      return false;
    } catch (_) {
      return false; // no view of the room — assume it is free
    }
  }

  _ownId() {
    return this.app.client?.user?.id || null;
  }

  async _report(obj) {
    if (!obj || typeof obj !== 'object') return null;
    // Every status line carries where this node currently sits (job room or
    // home seat) — the main bot uses it to pick the node that is already there.
    const payload = { ...obj, at: this.currentRoom() };
    let sent = null;
    if (this.sendStatus) sent = (await this.sendStatus(payload).catch(() => null)) || null;
    if (obj.event === 'hello') {
      const prev = this._lastHelloMsg;
      this._lastHelloMsg = sent;
      if (prev && prev !== sent) Promise.resolve(prev.delete?.()).catch(() => {});
    }
    return sent;
  }

  // The voice room this node is connected to right now, if any.
  currentRoom() {
    const connected = (a) => Boolean(a && (typeof a.isConnected === 'function' ? a.isConnected() : a.connected));
    for (const [room, adapter] of this.rooms) if (connected(adapter)) return room;
    if (connected(this.homeAdapter)) return this.homeRoomId || null;
    return null;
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
    // Kicked out of the home room: the connection object lingers (isConnected
    // stays true) but the gateway voice state says we are out — drop the
    // stale adapter so the seat below is really taken again.
    if (this._actuallyInRoom(guild.id, home) === false && this.homeAdapter) {
      const stale = this.homeAdapter;
      this.homeAdapter = null;
      Promise.resolve(stale.destroy()).catch(() => {});
    }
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

  // Ground truth from the gateway: true/false when the voice-state cache has
  // an entry for this bot, null when unknown (cold cache / test worlds).
  _actuallyInRoom(guildId, roomId) {
    try {
      const guild = this.app.client?.guilds?.cache?.get(String(guildId));
      const vs = guild?.voiceStates?.cache?.get?.(String(this._ownId() || ''));
      if (!vs) return null;
      return String(vs.channelId || '') === String(roomId);
    } catch (_) {
      return null;
    }
  }

  // Someone kicked this node out of a voice room: go back in. A playing room
  // is re-entered with the same track (restarted — the main bot's queue must
  // never notice), the home seat is simply retaken. Attempts are paced
  // (min 3s apart, 1.5s settle delay) and skipped when the room is gone or
  // Connect is denied, so a determined kicker cannot loop the bot.
  onSelfKicked(guildId, roomId) {
    if (!roomId) return;
    if (!this._lastRejoin) this._lastRejoin = new Map();
    const key = String(roomId);
    const now = Date.now();
    if (now - (this._lastRejoin.get(key) || 0) < 3000) return;
    this._lastRejoin.set(key, now);
    const t = setTimeout(() => {
      this._rejoinRoom(guildId, key).catch((err) => warn('workerNode', `rejoin to ${key} failed`, err));
    }, 1500);
    if (typeof t.unref === 'function') t.unref();
  }

  async _rejoinRoom(guildId, roomId) {
    const key = String(roomId);
    const guild =
      this.app.client?.guilds?.cache?.get(String(guildId)) || this.app.client?.guilds?.cache?.first();
    if (!guild) return;
    const channel =
      guild.channels?.cache?.get(key) || (await guild.channels?.fetch?.(key).catch(() => null));
    if (!channel || !(channel.isVoiceBased?.() || channel.type === 2 || channel.type === 13)) {
      warn('workerNode', `cannot rejoin ${key}: channel gone or not voice`);
      return;
    }
    try {
      const me = guild.members?.me || guild.members?.cache?.get(this._ownId());
      if (me && channel.permissionsFor && channel.permissionsFor(me).has('Connect') === false) {
        warn('workerNode', `#${channel.name || key} denies Connect — cannot rejoin after being kicked`);
        return;
      }
    } catch (_) { /* permission view unavailable — try the join anyway */ }

    const adapter = this.rooms.get(key);
    if (adapter) {
      if (this._actuallyInRoom(guild.id, key) === true) return; // already back
      const wasCurrent = adapter.current;
      this.rooms.delete(key);
      await adapter.destroy().catch(() => {});
      if (wasCurrent) {
        const fresh = this._adapterFor(guild.id, key);
        await fresh.connect(key);
        this._releaseHome();
        await fresh.play(wasCurrent);
        await this._report({ type: 'status', room: key, event: 'claimed', by: this._ownId() });
      }
      return;
    }
    if (key === String(this.homeRoomId || this.homeChannel() || '')) {
      if (this.homeAdapter && this._actuallyInRoom(guild.id, key) === false) {
        const stale = this.homeAdapter;
        this.homeAdapter = null;
        await stale.destroy().catch(() => {});
      }
      await this.seatHome(guild);
    }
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
    // Addressed to another node: absorb silently. The main bot picks exactly
    // one worker per room, so nobody else may move.
    if (msg.to && String(msg.to) !== String(this._ownId())) return Promise.resolve(true);
    if (msg.type === 'status') return this._handleCommand(msg); // claim bookkeeping is instant
    // A duplicate still re-echoes its receipt: the original ack may be the
    // one that got lost, and silence would make the sender skip a track
    // that is actually playing. An id still waiting in the chain is
    // absorbed — its first copy is already going to run.
    const did = msg.did ? String(msg.did) : null;
    if (did && this._seenDid.has(did)) {
      this._report({ type: 'status', room: msg.room || null, event: 'ack', did, by: this._ownId() }).catch(() => {});
      return Promise.resolve(true);
    }
    if (did) {
      if (this._pendingDid.has(did)) return Promise.resolve(true); // first copy still queued
      this._pendingDid.add(did);
    }
    const room = msg.room ? String(msg.room) : '__none';
    const prev = this._chains.get(room) || Promise.resolve();
    const run = prev.then(() => this._handleCommand(msg));
    // A line that stood down (busy/claimed/taken) never acks: free the id so
    // the sender's retry — re-addressed to the next free node — can run.
    run.finally(() => {
      if (did && !this._seenDid.has(did)) this._pendingDid.delete(did);
    }).catch(() => {});
    this._chains.set(room, run.catch(() => {}));
    return run;
  }

  async _standDown(room, why) {
    await this._report({ type: 'status', room, event: 'busy', by: this._ownId(), why: why || 'busy' });
    return true;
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
    // Discovery: the main bot asks who is online, every node answers.
    if (msg.type === 'ping') {
      await this._report({ type: 'status', event: 'hello', by: this._ownId() });
      return true;
    }
    // Stand down politely: claimed room, busy in another room, or another bot
    // already sitting in the target room. Any subset of workers may be
    // offline — the rest simply take the work.
    if (msg.type === 'join' || msg.type === 'play') {
      if (room && this.claimedByOthers.has(room)) return this._standDown(room, 'claimed');
      const mine = room ? this.rooms.get(room) : null;
      if (!mine && [...this.rooms.values()].some((a) => a.current)) return this._standDown(room, 'busy');
      if (room && (await this._roomTaken(msg.guildId, room))) return this._standDown(room, 'taken');
      if (room) {
        this.claimedByOthers.delete(room);
        await this._report({ type: 'status', room, event: 'claimed', by: this._ownId() });
      }
    }
    // Accepted (not stood down): confirm receipt so the main bot stops
    // re-sending, then execute. A node that stands down never acks — its
    // `busy` line is what hands the job to the next free node.
    this._ack(msg);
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
        if (!adapter) return true; // not our room — report nothing
        await adapter.setPaused(true);
        await this._reportPosition(room, adapter);
      } else if (msg.type === 'resume') {
        const adapter = this.rooms.get(room);
        if (!adapter) return true;
        await adapter.setPaused(false);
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
