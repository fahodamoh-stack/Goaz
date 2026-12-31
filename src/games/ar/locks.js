'use strict';

// One game per channel. The lock lives in the store (not only in memory) so a
// crash or a restart cannot leave a channel locked: every boot clears the locks
// before anyone can type a command, and a TTL sweep covers anything left behind
// by a handler that never reached its release.
const ROOT = 'games.ar.locks';
const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000;

function pathFor(guildId, channelId) {
  return `${ROOT}.${guildId}.${channelId}`;
}

class ChannelLocks {
  constructor({ store, now = Date.now, ttlMs = DEFAULT_TTL_MS } = {}) {
    this.store = store;
    this.now = now;
    this.ttlMs = ttlMs;
  }

  peek(guildId, channelId) {
    const rec = this.store.getPath(pathFor(guildId, channelId), null);
    return rec && typeof rec === 'object' ? rec : null;
  }

  isStale(rec) {
    if (!rec) return true;
    const at = Number(rec.acquiredAt) || 0;
    return this.now() - at > this.ttlMs;
  }

  acquire(guildId, channelId, { game, ownerId, sessionId } = {}) {
    const existing = this.peek(guildId, channelId);
    if (existing && existing.sessionId !== sessionId && !this.isStale(existing)) {
      return { ok: false, holder: existing };
    }
    const lock = { game, ownerId, sessionId, acquiredAt: this.now() };
    this.store.setPath(pathFor(guildId, channelId), lock);
    return { ok: true, lock };
  }

  // Guarded release: a late timer from an old session must not free the channel
  // for the game that replaced it.
  release(guildId, channelId, sessionId = null) {
    const existing = this.peek(guildId, channelId);
    if (!existing) return false;
    if (sessionId && existing.sessionId && existing.sessionId !== sessionId) return false;
    this.store.deletePath(pathFor(guildId, channelId));
    return true;
  }

  clearAll() {
    const all = this.store.getPath(ROOT, {}) || {};
    for (const guildId of Object.keys(all)) {
      const channels = all[guildId] || {};
      for (const channelId of Object.keys(channels)) this.store.deletePath(pathFor(guildId, channelId));
    }
    this.store.deletePath(ROOT);
  }
}

module.exports = { ChannelLocks, DEFAULT_TTL_MS };
