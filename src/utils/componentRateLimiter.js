'use strict';

// Per-user rate limit for component interactions (buttons, select menus,
// modals). Slash commands keep their own handlers/cooldowns and are not
// touched here. The limiter is in-memory and per-process (one app instance =
// one limiter), so a restart clears it.

const DEFAULTS = {
  limit: 10,
  windowMs: 5000,
  actionLimit: 8,
  actionWindowMs: 2000,
  seenTtlMs: 60000,
  maxKeys: 10000,
};

function positiveInt(value, fallback, max = 1000000) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.floor(n));
}

function optionsFromEnv(env = process.env) {
  return {
    limit: positiveInt(env.GLORY_COMPONENT_RATE_LIMIT, DEFAULTS.limit, 1000),
    windowMs: positiveInt(env.GLORY_COMPONENT_RATE_WINDOW_MS, DEFAULTS.windowMs, 10 * 60 * 1000),
    actionLimit: positiveInt(env.GLORY_COMPONENT_ACTION_LIMIT, DEFAULTS.actionLimit, 1000),
    actionWindowMs: positiveInt(env.GLORY_COMPONENT_ACTION_WINDOW_MS, DEFAULTS.actionWindowMs, 10 * 60 * 1000),
  };
}

function namespaceOf(customId) {
  const id = String(customId || '');
  const idx = id.indexOf(':');
  if (idx > 0) return id.slice(0, idx);
  return id || 'unknown';
}

class SlidingWindow {
  constructor(limit, windowMs, maxKeys = DEFAULTS.maxKeys) {
    this.limit = Math.max(1, Math.floor(Number(limit) || DEFAULTS.limit));
    this.windowMs = Math.max(1, Math.floor(Number(windowMs) || DEFAULTS.windowMs));
    this.maxKeys = maxKeys;
    this.hits = new Map();
  }

  hit(key, now = Date.now()) {
    let list = this.hits.get(key);
    if (!list) {
      list = [];
      this.hits.set(key, list);
    }
    const cutoff = now - this.windowMs;
    while (list.length && list[0] <= cutoff) list.shift();
    if (list.length >= this.limit) {
      const retryAfterMs = Math.max(1, list[0] + this.windowMs - now);
      return { allowed: false, retryAfterMs };
    }
    list.push(now);
    if (this.hits.size > this.maxKeys) this.sweep(now);
    return { allowed: true, retryAfterMs: 0 };
  }

  sweep(now = Date.now()) {
    const cutoff = now - this.windowMs;
    for (const [key, list] of this.hits) {
      while (list.length && list[0] <= cutoff) list.shift();
      if (!list.length) this.hits.delete(key);
    }
  }

  clear() {
    this.hits.clear();
  }
}

class ComponentRateLimiter {
  constructor(options = {}) {
    const o = { ...DEFAULTS, ...(options || {}) };
    this.user = new SlidingWindow(o.limit, o.windowMs, o.maxKeys);
    this.action = new SlidingWindow(o.actionLimit, o.actionWindowMs, o.maxKeys);
    this.seen = new Map();
    this.seenTtlMs = Math.max(1, Math.floor(Number(o.seenTtlMs) || DEFAULTS.seenTtlMs));
    this.maxKeys = Math.max(1, Math.floor(Number(o.maxKeys) || DEFAULTS.maxKeys));
  }

  static optionsFromEnv(env = process.env) {
    return optionsFromEnv(env);
  }

  sweepSeen(now) {
    for (const [id, expires] of this.seen) {
      if (expires <= now) this.seen.delete(id);
    }
  }

  remember(id, now) {
    this.seen.set(id, now + this.seenTtlMs);
    if (this.seen.size > this.maxKeys) this.sweepSeen(now);
  }

  // Returns { allowed: true } or { allowed: false, retryAfterMs, duplicate? }.
  check(interaction, now = Date.now()) {
    const id = interaction && interaction.id ? String(interaction.id) : '';
    if (id) {
      this.sweepSeen(now);
      if (this.seen.has(id)) return { allowed: false, duplicate: true, retryAfterMs: 0 };
    }
    const userId = interaction && interaction.user && interaction.user.id ? String(interaction.user.id) : '';
    if (!userId) {
      if (id) this.remember(id, now);
      return { allowed: true, retryAfterMs: 0 };
    }
    const userVerdict = this.user.hit(userId, now);
    if (!userVerdict.allowed) return userVerdict;
    const ns = namespaceOf(interaction.customId);
    const actionVerdict = this.action.hit(`${userId}:${ns}`, now);
    if (!actionVerdict.allowed) return actionVerdict;
    if (id) this.remember(id, now);
    return { allowed: true, retryAfterMs: 0 };
  }

  clear() {
    this.user.clear();
    this.action.clear();
    this.seen.clear();
  }
}

module.exports = { ComponentRateLimiter, SlidingWindow, namespaceOf, optionsFromEnv, DEFAULTS };
