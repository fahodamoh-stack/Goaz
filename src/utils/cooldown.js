'use strict';

// Per user + command cooldowns.
class Cooldowns {
  constructor() {
    /** @type {Map<string, number>} */
    this.map = new Map();
  }

  // Returns remaining ms (0 = allowed, and the cooldown is started).
  /**
   * @param {string} userId
   * @param {string} key
   * @param {number} seconds
   * @param {number} [now]
   * @returns {number}
   */
  hit(userId, key, seconds, now = Date.now()) {
    const k = `${userId}:${key}`;
    const until = this.map.get(k) || 0;
    if (until > now) return until - now;
    this.map.set(k, now + seconds * 1000);
    if (this.map.size > 5000) this.sweep(now);
    return 0;
  }

  /**
   * @param {number} [now]
   * @returns {void}
   */
  sweep(now = Date.now()) {
    for (const [k, until] of this.map) if (until <= now) this.map.delete(k);
  }

  /** @returns {void} */
  clear() {
    this.map.clear();
  }
}

module.exports = { Cooldowns };
