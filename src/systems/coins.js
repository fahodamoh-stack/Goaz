'use strict';

const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const DAILY_STREAK_GRACE_MS = 48 * 60 * 60 * 1000;
const DAILY_BASE_REWARD = 150;
const DAILY_STREAK_STEP = 25;
const DAILY_STREAK_MAX_BONUS = 250;

const WORK_COOLDOWN_MS = 30 * 60 * 1000;
const WORK_MIN_REWARD = 40;
const WORK_MAX_REWARD = 110;
const WORK_JOBS = Object.freeze([
  'Channel Moderation',
  'Server Maintenance',
  'Event Coordination',
  'Music Queue Curation',
  'Archive Review',
  'Community Support',
]);

function economyRecord(store, guildId, userId) {
  const path = `economy.${guildId}.${userId}`;
  const raw = store.getPath(path, {});
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    lastDailyAt: Math.max(0, Number(src.lastDailyAt) || 0),
    dailyStreak: Math.max(0, Math.floor(Number(src.dailyStreak) || 0)),
    lastWorkAt: Math.max(0, Number(src.lastWorkAt) || 0),
    workCount: Math.max(0, Math.floor(Number(src.workCount) || 0)),
    totalEarned: Math.max(0, Math.floor(Number(src.totalEarned) || 0)),
  };
}

// Coins live in coins{guildId:{userId:amount}} and are never negative.
// Daily/work metadata lives separately under economy{guildId:{userId:{...}}}
// so existing balances and shop inventories remain fully intact.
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

  // Safe transfer between two users in the same guild with refund-on-error.
  transfer(guildId, fromId, toId, amount) {
    const amt = Math.floor(Number(amount));
    if (!fromId || !toId || String(fromId) === String(toId)) {
      return { ok: false, reason: 'You cannot transfer coins to yourself.' };
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      return { ok: false, reason: 'Transfer amount must be a positive whole number.' };
    }
    const before = this.balance(guildId, fromId);
    if (before < amt) {
      return { ok: false, reason: `Insufficient balance. Your balance is **${before.toLocaleString()}** coins.` };
    }
    const taken = this.remove(guildId, fromId, amt);
    if (taken.removed < amt) {
      if (taken.removed > 0) this.add(guildId, fromId, taken.removed);
      return { ok: false, reason: 'Insufficient balance.' };
    }
    try {
      this.add(guildId, toId, amt);
    } catch (err) {
      this.add(guildId, fromId, amt);
      throw err;
    }
    return {
      ok: true,
      amount: amt,
      fromBalance: this.balance(guildId, fromId),
      toBalance: this.balance(guildId, toId),
    };
  }

  // Sorted coin leaderboard from the existing coins.<guildId> map.
  leaderboard(guildId, limit = 10) {
    const raw = this.store.getPath(`coins.${guildId}`, {}) || {};
    const max = Math.max(1, Math.min(25, Math.floor(Number(limit) || 10)));
    return Object.entries(raw)
      .map(([userId, val]) => ({ userId, balance: Math.max(0, Math.floor(Number(val) || 0)) }))
      .filter((entry) => entry.balance > 0)
      .sort((a, b) => b.balance - a.balance || a.userId.localeCompare(b.userId))
      .slice(0, max);
  }

  // Owned role IDs purchased from the existing shop inventory store.
  inventory(guildId, userId) {
    const list = this.store.getPath(`inventories.${guildId}.${userId}`, []);
    return Array.isArray(list) ? list.filter(Boolean).map(String) : [];
  }

  claimDaily(guildId, userId, now = Date.now()) {
    const rec = economyRecord(this.store, guildId, userId);
    const elapsed = now - rec.lastDailyAt;
    if (rec.lastDailyAt > 0 && elapsed < DAILY_COOLDOWN_MS) {
      return { ok: false, retryAfterMs: DAILY_COOLDOWN_MS - elapsed, streak: rec.dailyStreak };
    }
    const streak = rec.lastDailyAt > 0 && elapsed <= DAILY_STREAK_GRACE_MS ? rec.dailyStreak + 1 : 1;
    const bonus = Math.min(DAILY_STREAK_MAX_BONUS, (streak - 1) * DAILY_STREAK_STEP);
    const amount = DAILY_BASE_REWARD + bonus;
    const balance = this.add(guildId, userId, amount);
    this.store.setPath(`economy.${guildId}.${userId}`, {
      ...rec,
      lastDailyAt: now,
      dailyStreak: streak,
      totalEarned: rec.totalEarned + amount,
    });
    return { ok: true, amount, base: DAILY_BASE_REWARD, bonus, streak, balance };
  }

  work(guildId, userId, now = Date.now()) {
    const rec = economyRecord(this.store, guildId, userId);
    const elapsed = now - rec.lastWorkAt;
    if (rec.lastWorkAt > 0 && elapsed < WORK_COOLDOWN_MS) {
      return { ok: false, retryAfterMs: WORK_COOLDOWN_MS - elapsed, workCount: rec.workCount };
    }
    const amount = WORK_MIN_REWARD + Math.floor(Math.random() * (WORK_MAX_REWARD - WORK_MIN_REWARD + 1));
    const job = WORK_JOBS[Math.floor(Math.random() * WORK_JOBS.length)];
    const balance = this.add(guildId, userId, amount);
    const workCount = rec.workCount + 1;
    this.store.setPath(`economy.${guildId}.${userId}`, {
      ...rec,
      lastWorkAt: now,
      workCount,
      totalEarned: rec.totalEarned + amount,
    });
    return { ok: true, job, amount, workCount, balance };
  }

  profile(guildId, userId, now = Date.now()) {
    const rec = economyRecord(this.store, guildId, userId);
    const dailyReadyInMs =
      rec.lastDailyAt > 0 ? Math.max(0, DAILY_COOLDOWN_MS - (now - rec.lastDailyAt)) : 0;
    const workReadyInMs =
      rec.lastWorkAt > 0 ? Math.max(0, WORK_COOLDOWN_MS - (now - rec.lastWorkAt)) : 0;
    return {
      balance: this.balance(guildId, userId),
      dailyStreak: rec.dailyStreak,
      dailyReadyInMs,
      workCount: rec.workCount,
      workReadyInMs,
      totalEarned: rec.totalEarned,
      itemsCount: this.inventory(guildId, userId).length,
    };
  }
}

module.exports = {
  Coins,
  DAILY_COOLDOWN_MS,
  DAILY_STREAK_GRACE_MS,
  DAILY_BASE_REWARD,
  WORK_COOLDOWN_MS,
  WORK_JOBS,
};
