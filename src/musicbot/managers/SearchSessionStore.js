'use strict';

const { randomUUID } = require('node:crypto');

const DEFAULT_TTL_MS = 5 * 60 * 1000;

/**
 * Holds search results between the /play reply and the select-menu click,
 * with a TTL so abandoned searches cannot leak memory.
 */
class SearchSessionStore {
  constructor({ ttlMs = DEFAULT_TTL_MS } = {}) {
    this.ttlMs = ttlMs;
    this.sessions = new Map();
  }

  create({ userId, guildId, query, tracks }) {
    const id = randomUUID();
    const expiresAt = Date.now() + this.ttlMs;
    this.sessions.set(id, { id, userId, guildId, query, tracks, expiresAt });
    return id;
  }

  get(id) {
    const session = this.sessions.get(id);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(id);
      return null;
    }
    return session;
  }

  consume(id) {
    const session = this.get(id);
    if (session) this.sessions.delete(id);
    return session;
  }

  prune(now = Date.now()) {
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(id);
    }
  }

  get size() {
    return this.sessions.size;
  }
}

module.exports = { SearchSessionStore };
