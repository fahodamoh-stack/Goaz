'use strict';

// Shared points for every ! game. The balance is the bot's existing economy
// (app.coins -> coins.<guild>.<user>); this module only adds the game-side
// counters (points earned, streak, fastest answer) and the reward rules, so
// players never end up with two wallets.
const DEFAULTS = Object.freeze({
  winPoints: 10,
  streakStep: 2,
  streakCap: 20,
  happyHour: Object.freeze({ enabled: true, from: 21, to: 23, multiplier: 2 }),
});

function statsPath(guildId, userId) {
  return `games.stats.${guildId}.${userId}`;
}

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function int(value, fallback = 0) {
  return Math.max(0, Math.floor(num(value, fallback)));
}

class Points {
  constructor({ store, coins, now = Date.now, levels = null } = {}) {
    this.store = store;
    this.coins = coins;
    this.now = now;
    this.levels = levels;
  }

  config(guildId) {
    const raw = this.store.getPath(`games.ar.config.${guildId}`, {}) || {};
    const hour = raw.happyHour || {};
    const from = Math.min(23, Math.max(0, int(hour.from, DEFAULTS.happyHour.from)));
    const to = Math.min(24, Math.max(0, int(hour.to, DEFAULTS.happyHour.to)));
    return {
      winPoints: Math.min(500, Math.max(1, int(raw.winPoints, DEFAULTS.winPoints))),
      streakStep: Math.min(100, int(raw.streakStep, DEFAULTS.streakStep)),
      streakCap: Math.min(500, int(raw.streakCap, DEFAULTS.streakCap)),
      happyHour: {
        enabled: hour.enabled === undefined ? DEFAULTS.happyHour.enabled : Boolean(hour.enabled),
        from,
        to,
        multiplier: Math.min(10, Math.max(1, num(hour.multiplier, DEFAULTS.happyHour.multiplier))),
      },
    };
  }

  updateConfig(guildId, patch = {}) {
    const current = this.store.getPath(`games.ar.config.${guildId}`, {}) || {};
    const next = { ...current, ...patch };
    if (patch.happyHour) next.happyHour = { ...(current.happyHour || {}), ...patch.happyHour };
    this.store.setPath(`games.ar.config.${guildId}`, next);
    return this.config(guildId);
  }

  // Local wall-clock hours (the bot runs in the owner's timezone).
  isHappyHour(guildId, at = this.now()) {
    const { happyHour } = this.config(guildId);
    if (!happyHour.enabled || happyHour.multiplier <= 1) return false;
    const hour = new Date(at).getHours();
    if (happyHour.from === happyHour.to) return false;
    if (happyHour.from < happyHour.to) return hour >= happyHour.from && hour < happyHour.to;
    return hour >= happyHour.from || hour < happyHour.to; // window wraps midnight
  }

  multiplier(guildId, at = this.now()) {
    return this.isHappyHour(guildId, at) ? this.config(guildId).happyHour.multiplier : 1;
  }

  stats(guildId, userId) {
    const raw = this.store.getPath(statsPath(guildId, userId), {}) || {};
    return {
      gamesPlayed: int(raw.gamesPlayed),
      wins: int(raw.wins),
      losses: int(raw.losses),
      draws: int(raw.draws),
      coinsEarned: int(raw.coinsEarned),
      points: int(raw.points),
      streak: int(raw.streak),
      bestStreak: int(raw.bestStreak),
      fastestMs: raw.fastestMs === undefined || raw.fastestMs === null ? null : int(raw.fastestMs),
      totalAnswers: int(raw.totalAnswers),
      lastPlayedAt: int(raw.lastPlayedAt),
      lastWinAt: int(raw.lastWinAt),
      lastGame: raw.lastGame || null,
    };
  }

  save(guildId, userId, stats) {
    this.store.setPath(statsPath(guildId, userId), { ...stats, lastPlayedAt: stats.lastPlayedAt || this.now() });
    return stats;
  }

  // Award for a win. Returns the breakdown the win message shows.
  award(guildId, userId, { base = null, game = null, speedMs = null } = {}) {
    if (!guildId || !userId) return null;
    const cfg = this.config(guildId);
    const stats = this.stats(guildId, userId);
    const streak = stats.streak + 1;
    const bonus = Math.min(cfg.streakCap, Math.max(0, streak - 1) * cfg.streakStep);
    const multiplier = this.multiplier(guildId);
    const points = Math.max(1, Math.round(((base === null ? cfg.winPoints : base) + bonus) * multiplier));
    this.coins.add(guildId, userId, points);
    const next = {
      ...stats,
      gamesPlayed: stats.gamesPlayed + 1,
      wins: stats.wins + 1,
      coinsEarned: stats.coinsEarned + points,
      points: stats.points + points,
      streak,
      bestStreak: Math.max(stats.bestStreak, streak),
      fastestMs:
        Number.isFinite(speedMs) && speedMs >= 0
          ? stats.fastestMs === null
            ? Math.round(speedMs)
            : Math.min(stats.fastestMs, Math.round(speedMs))
          : stats.fastestMs,
      totalAnswers: stats.totalAnswers + (Number.isFinite(speedMs) ? 1 : 0),
      lastWinAt: this.now(),
      lastPlayedAt: this.now(),
      lastGame: game || stats.lastGame || null,
    };
    this.save(guildId, userId, next);
    return {
      points,
      base: base === null ? cfg.winPoints : base,
      bonus,
      multiplier,
      streak,
      game,
      balance: this.coins.balance(guildId, userId),
    };
  }

  markLoss(guildId, userId, { game = null } = {}) {
    if (!guildId || !userId) return null;
    const stats = this.stats(guildId, userId);
    const next = {
      ...stats,
      gamesPlayed: stats.gamesPlayed + 1,
      losses: stats.losses + 1,
      streak: 0,
      lastPlayedAt: this.now(),
      lastGame: game || stats.lastGame || null,
    };
    return this.save(guildId, userId, next);
  }

  markDraw(guildId, userId, { game = null } = {}) {
    if (!guildId || !userId) return null;
    const stats = this.stats(guildId, userId);
    return this.save(guildId, userId, {
      ...stats,
      gamesPlayed: stats.gamesPlayed + 1,
      draws: stats.draws + 1,
      lastPlayedAt: this.now(),
      lastGame: game || stats.lastGame || null,
    });
  }

  leaderboard(guildId, limit = 10) {
    const all = this.store.getPath(`games.stats.${guildId}`, {}) || {};
    return Object.entries(all)
      .map(([userId, raw]) => ({
        userId,
        points: int(raw && raw.points),
        wins: int(raw && raw.wins),
        gamesPlayed: int(raw && raw.gamesPlayed),
      }))
      .filter((row) => row.wins > 0 || row.points > 0)
      .sort((a, b) => b.points - a.points || b.wins - a.wins || a.userId.localeCompare(b.userId))
      .slice(0, Math.max(1, limit));
  }

  rank(guildId, userId) {
    const rows = this.leaderboard(guildId, 1000);
    const index = rows.findIndex((row) => row.userId === String(userId));
    return index === -1 ? null : index + 1;
  }

  reset(guildId, userId = null) {
    if (userId) {
      this.store.deletePath(statsPath(guildId, userId));
      return 1;
    }
    const all = this.store.getPath(`games.stats.${guildId}`, {}) || {};
    const count = Object.keys(all).length;
    for (const id of Object.keys(all)) this.store.deletePath(statsPath(guildId, id));
    this.store.deletePath(`games.stats.${guildId}`);
    return count;
  }
}

module.exports = { Points, DEFAULTS };
