'use strict';

/** Small per-user, per-command cooldown so spamming buttons cannot flood the API. */
class CooldownManager {
  constructor({ defaultMs = 2000 } = {}) {
    this.defaultMs = defaultMs;
    this.buckets = new Map();
  }

  key(userId, commandName) {
    return `${userId}:${commandName}`;
  }

  /** @returns {number} remaining ms, 0 when the command may run */
  remaining(userId, commandName, cooldownMs = this.defaultMs) {
    if (cooldownMs <= 0) return 0;
    const entry = this.buckets.get(this.key(userId, commandName));
    if (!entry) return 0;
    const left = entry - Date.now();
    return left > 0 ? left : 0;
  }

  start(userId, commandName, cooldownMs = this.defaultMs) {
    if (cooldownMs <= 0) return;
    this.buckets.set(this.key(userId, commandName), Date.now() + cooldownMs);
  }

  prune(now = Date.now()) {
    for (const [key, expiry] of this.buckets) {
      if (expiry <= now) this.buckets.delete(key);
    }
  }
}

module.exports = { CooldownManager };
