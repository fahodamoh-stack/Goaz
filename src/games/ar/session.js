'use strict';

// Live game sessions for the ! games: one per channel, timers owned by the
// session so nothing keeps ticking after a game ends. Sessions are also written
// to the store so a restart can find and clear what a crash left behind.
const ROOT = 'games.ar.sessions';

function sessionPath(guildId, id) {
  return `${ROOT}.${guildId}.${id}`;
}

function defaultTimers() {
  return {
    set(fn, ms) {
      const timer = setTimeout(fn, ms);
      if (typeof timer.unref === 'function') timer.unref();
      return timer;
    },
    clear(timer) {
      clearTimeout(timer);
    },
  };
}

class Sessions {
  constructor({ store, now = Date.now, timers = defaultTimers(), onError = null } = {}) {
    this.store = store;
    this.now = now;
    this.timers = timers;
    this.onError = onError;
    this.byId = new Map();
    this.byChannel = new Map();
  }

  channelKey(guildId, channelId) {
    return `${guildId}:${channelId}`;
  }

  create(init) {
    const session = {
      status: 'lobby',
      players: [],
      names: {},
      state: {},
      messageId: null,
      channel: null,
      timers: {},
      createdAt: this.now(),
      updatedAt: this.now(),
      ...init,
    };
    this.byId.set(session.id, session);
    this.byChannel.set(this.channelKey(session.guildId, session.channelId), session);
    this.persist(session);
    return session;
  }

  get(id) {
    return this.byId.get(id) || null;
  }

  inChannel(guildId, channelId) {
    const session = this.byChannel.get(this.channelKey(guildId, channelId));
    if (!session || session.status === 'ended') return null;
    return session;
  }

  persist(session) {
    this.store.setPath(sessionPath(session.guildId, session.id), {
      id: session.id,
      game: session.game,
      channelId: session.channelId,
      ownerId: session.ownerId,
      status: session.status,
      messageId: session.messageId || null,
      createdAt: session.createdAt,
    });
  }

  touch(session) {
    session.updatedAt = this.now();
    this.persist(session);
  }

  delete(session) {
    if (!session) return null;
    this.clearTimer(session);
    session.status = 'ended';
    if (session.id) this.byId.delete(session.id);
    const key = this.channelKey(session.guildId, session.channelId);
    if (this.byChannel.get(key) === session) this.byChannel.delete(key);
    this.store.deletePath(sessionPath(session.guildId, session.id));
    return session;
  }

  // A session may need more than one clock (a hint timer next to the round
  // timer), so timers are keyed and each key replaces only itself.
  schedule(session, ms, fn, key = 'main') {
    this.clearTimer(session, key);
    if (!session.timers) session.timers = {};
    session.timers[key] = this.timers.set(
      () => {
        delete session.timers[key];
        return Promise.resolve()
          .then(fn)
          .catch((err) => {
            if (typeof this.onError === 'function') this.onError(err, session);
          });
      },
      Math.max(0, ms),
    );
    return session.timers[key];
  }

  clearTimer(session, key = 'main') {
    if (!session || !session.timers) return;
    const handle = session.timers[key];
    if (handle) {
      this.timers.clear(handle);
      delete session.timers[key];
    }
  }

  clearAll() {
    for (const session of this.byId.values()) {
      for (const key of Object.keys(session.timers || {})) this.clearTimer(session, key);
    }
    this.byId.clear();
    this.byChannel.clear();
  }

  // Boot: every stored session belongs to a dead process, so drop them all.
  // The matching channel locks are cleared by the games facade in the same step.
  recover() {
    const all = this.store.getPath(ROOT, {}) || {};
    let cleared = 0;
    for (const guildId of Object.keys(all)) {
      const group = all[guildId] || {};
      for (const id of Object.keys(group)) {
        this.store.deletePath(sessionPath(guildId, id));
        cleared += 1;
      }
    }
    if (cleared) this.store.deletePath(ROOT);
    return cleared;
  }
}

module.exports = { Sessions, ROOT };
