'use strict';

// Coins live in coins{guildId:{userId:amount}} and are never negative.
class Coins {
  constructor(store) {
    this.store = store;
  }

  balance(guildId, userId) {
    const v = Number(this.store.getPath(`coins.${guildId}.${userId}`, 0));
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
  }

  set(guildId, userId, amount) {
    const v = Math.max(0, Math.floor(Number(amount) || 0));
    this.store.setPath(`coins.${guildId}.${userId}`, v);
    return v;
  }

  add(guildId, userId, amount) {
    const n = Math.max(0, Math.floor(Number(amount) || 0));
    return this.set(guildId, userId, this.balance(guildId, userId) + n);
  }

  // Removes up to `amount` (clamped at zero). Returns {removed, balance}.
  remove(guildId, userId, amount) {
    const n = Math.max(0, Math.floor(Number(amount) || 0));
    const before = this.balance(guildId, userId);
    const removed = Math.min(before, n);
    return { removed, balance: this.set(guildId, userId, before - removed) };
  }

  // Atomic spend: false when the balance is not enough.
  spend(guildId, userId, amount) {
    const n = Math.max(0, Math.floor(Number(amount) || 0));
    if (this.balance(guildId, userId) < n) return false;
    this.set(guildId, userId, this.balance(guildId, userId) - n);
    return true;
  }
}

module.exports = { Coins };
