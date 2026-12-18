'use strict';

/**
 * Serializes async work per key so two commands can never mutate the same
 * guild's player at the same time.
 */
class KeyedLock {
  constructor() {
    this.tails = new Map();
    this.pending = new Map();
  }

  isBusy(key) {
    return this.pending.has(key);
  }

  pendingCount(key) {
    return this.pending.get(key) || 0;
  }

  async run(key, task) {
    const previous = this.tails.get(key) || Promise.resolve();
    this.pending.set(key, this.pendingCount(key) + 1);

    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate).catch(() => gate);
    this.tails.set(key, tail);

    await previous.catch(() => {});
    try {
      return await task();
    } finally {
      release();
      const remaining = this.pendingCount(key) - 1;
      if (remaining <= 0) {
        this.pending.delete(key);
        if (this.tails.get(key) === tail) this.tails.delete(key);
      } else {
        this.pending.set(key, remaining);
      }
    }
  }
}

module.exports = { KeyedLock };
