'use strict';

// Per user + command cooldowns.
class Cooldowns {
  constructor() {
    this.map = new Map();
  }

  // Returns remaining ms (0 = allowed, and the cooldown is started).
  hit(userId, key, seconds, now = Date.now()) {
    const k = `${userId}:${key}`;
    const until = this.map.get(k) || 0;
    if (until > now) return until - now;
    this.map.set(k, now + seconds * 1000);
    if (this.map.size > 5000) this.sweep(now);
    return 0;
  }

  sweep(now = Date.now()) {
    for (const [k, until] of this.map) if (until <= now) this.map.delete(k);
  }

  clear() {
    this.map.clear();
  }
}

module.exports = { Cooldowns };
