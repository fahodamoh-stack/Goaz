'use strict';

// Periodic cache sweep for a single-guild bot on a small host.
//
// The process grows over time: discord.js keeps message, member and presence
// caches, decoded avatar/asset images stay decoded, rate-limit windows and
// music search sessions accumulate, and timers outlive the game/ticket/room
// they were made for. This module frees that memory on an interval
// (config.cacheSweep) and on demand (`.sweep`).
//
// Two hard rules:
//   1. Nothing persistent is touched. The store is only ever read to find out
//      which sessions are alive; no key is written or deleted here.
//   2. A sweep never interrupts a live game, an open ticket or a temp voice
//      room. Every structure that belongs to an active session is skipped, so
//      a sweep can only drop what the bot rebuilds on demand.

const DEFAULT_INTERVAL_MINUTES = 30;
const MIN_INTERVAL_MINUTES = 5;
const MAX_INTERVAL_MINUTES = 24 * 60;
const DEFAULT_MEMBER_CACHE_LIMIT = 2000;
const MIN_MEMBER_CACHE_LIMIT = 100;

const DEFAULTS = Object.freeze({
  enabled: true,
  intervalMinutes: DEFAULT_INTERVAL_MINUTES,
  forceGc: true,
  clearMessages: true,
  pruneMembers: true,
  memberCacheLimit: DEFAULT_MEMBER_CACHE_LIMIT,
  clearPresence: true,
  dropStaleTimers: true,
  clearPerGuildCaches: true,
});

const TERMINAL_GAME_STATUSES = new Set(['ended', 'done', 'finished', 'over', 'cancelled', 'canceled']);

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

// Merges the `cacheSweep` block of config.json over the defaults, clamping
// every number so a hand-edited config can never schedule a 2-second sweep.
function normalizeOptions(raw) {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    enabled: bool(o.enabled, DEFAULTS.enabled),
    intervalMinutes: clampInt(o.intervalMinutes, DEFAULTS.intervalMinutes, MIN_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES),
    forceGc: bool(o.forceGc, DEFAULTS.forceGc),
    clearMessages: bool(o.clearMessages, DEFAULTS.clearMessages),
    pruneMembers: bool(o.pruneMembers, DEFAULTS.pruneMembers),
    memberCacheLimit: clampInt(o.memberCacheLimit, DEFAULTS.memberCacheLimit, MIN_MEMBER_CACHE_LIMIT, Infinity),
    clearPresence: bool(o.clearPresence, DEFAULTS.clearPresence),
    dropStaleTimers: bool(o.dropStaleTimers, DEFAULTS.dropStaleTimers),
    clearPerGuildCaches: bool(o.clearPerGuildCaches, DEFAULTS.clearPerGuildCaches),
  };
}

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return 'n/a';
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return 'n/a';
  const mb = n / (1024 * 1024);
  if (mb >= 100) return `${Math.round(mb)}MB`;
  return `${Math.round(mb * 10) / 10}MB`;
}

// Heap numbers are always available in Node; the guard keeps a sweep safe if a
// restricted runtime ever hides process.memoryUsage.
function memorySnapshot(usage = process.memoryUsage) {
  try {
    const m = usage();
    if (!m || !Number.isFinite(m.heapUsed)) return null;
    return { heapUsed: m.heapUsed, rss: Number(m.rss) || 0, external: Number(m.external) || 0 };
  } catch (_) {
    return null;
  }
}

function countOf(map) {
  return map && Number.isFinite(map.size) ? map.size : 0;
}

// One line for the log: what was freed, what was skipped, heap before -> after.
function summaryLine(report) {
  const freed = report.freed || {};
  const skipped = report.skipped || {};
  const before = report.heapBefore ? report.heapBefore.heapUsed : null;
  const after = report.heapAfter ? report.heapAfter.heapUsed : null;
  const parts = [
    `[cache-sweep] reason=${report.reason}`,
    `duration=${report.durationMs}ms`,
    `freed messages=${freed.messages || 0} members=${freed.members || 0} presences=${freed.presences || 0} users=${freed.users || 0} timers=${freed.timers || 0} caches=${freed.caches || 0}`,
    `heap ${formatBytes(before)} -> ${formatBytes(after)}`,
  ];
  if (before != null && after != null) {
    const delta = after - before;
    parts.push(`(${delta <= 0 ? '-' : '+'}${formatBytes(Math.abs(delta))})`);
  }
  parts.push(`skipped games=${skipped.games || 0} tickets=${skipped.tickets || 0} rooms=${skipped.rooms || 0}`);
  parts.push(`gc=${report.gc ? 'on' : 'off'}`);
  return parts.join(' ');
}

class CacheSweeper {
  /**
   * @param {any} app the bot container (client, store, games, tickets, tempVoice, config)
   * @param {any} [options] a `cacheSweep` config block (or plain overrides)
   */
  constructor(app, options) {
    this.app = app;
    this.options = normalizeOptions(options);
    this.timer = null;
    this.lastReport = null;
    /** @type {string[]} */
    this.lastErrors = [];
    this.log = (line) => console.log(line);
  }

  // Channels and users that belong to something live. A sweep skips these.
  activeSessions() {
    const channels = new Set();
    const users = new Set();
    const counts = { games: 0, tickets: 0, rooms: 0 };

    const sessions = this.app?.games?.engine?.sessions;
    if (sessions && typeof sessions.values === 'function') {
      for (const session of sessions.values()) {
        if (!session) continue;
        if (TERMINAL_GAME_STATUSES.has(String(session.status || '').toLowerCase())) continue;
        counts.games += 1;
        if (session.channelId) channels.add(String(session.channelId));
        if (session.ownerId) users.add(String(session.ownerId));
        for (const player of session.players || []) if (player) users.add(String(player));
      }
    }

    const records = this.app?.tickets?.records;
    if (records && typeof records.entries === 'function') {
      for (const [channelId, record] of records.entries()) {
        if (!record || record.status !== 'open') continue;
        counts.tickets += 1;
        channels.add(String(channelId));
        if (record.userId) users.add(String(record.userId));
        if (record.claimedBy) users.add(String(record.claimedBy));
        for (const id of record.added || []) if (id) users.add(String(id));
      }
    }

    const tempVoice = this.app?.tempVoice;
    const table = typeof tempVoice?.table === 'function' ? tempVoice.table() : null;
    const roomRecords = table && typeof table.values === 'function' ? [...table.values()] : [];
    for (const record of roomRecords) {
      if (!record || !record.channelId) continue;
      // A room whose channel is gone is stale, not live.
      if (!this.channelExists(record.channelId)) continue;
      counts.rooms += 1;
      channels.add(String(record.channelId));
      if (record.ownerId) users.add(String(record.ownerId));
      for (const id of record.trusted || []) if (id) users.add(String(id));
    }

    return { channels, users, counts };
  }

  guilds() {
    const cache = this.app?.client?.guilds?.cache;
    if (!cache || typeof cache.values !== 'function') return [];
    return [...cache.values()].filter(Boolean);
  }

  channelExists(channelId) {
    const id = String(channelId || '');
    if (!id) return false;
    for (const guild of this.guilds()) {
      if (guild?.channels?.cache?.has?.(id)) return true;
    }
    return false;
  }

  // Drops cached messages for every channel that is not part of a live session.
  clearMessageCaches(keepChannels, freed) {
    for (const guild of this.guilds()) {
      const channels = guild?.channels?.cache;
      if (!channels || typeof channels.values !== 'function') continue;
      for (const channel of channels.values()) {
        if (!channel || keepChannels.has(String(channel.id))) continue;
        const cache = channel.messages?.cache;
        if (!cache || typeof cache.clear !== 'function') continue;
        const size = countOf(cache);
        if (size <= 0) continue;
        cache.clear();
        freed.messages += size;
      }
    }
  }

  // Prunes member objects beyond the configured cap, then their presences.
  // Kept: the bot, the guild owner, anyone in voice, and every user tied to a
  // live game, open ticket or temp voice room.
  pruneMemberCaches(keepUsers, freed) {
    const limit = this.options.memberCacheLimit;
    for (const guild of this.guilds()) {
      const members = guild?.members?.cache;
      if (!members || typeof members.values !== 'function') continue;
      const removed = new Set();
      if (this.options.pruneMembers && countOf(members) > limit) {
        for (const [id, member] of [...members.entries()]) {
          if (countOf(members) <= limit) break;
          const key = String(id);
          if (keepUsers.has(key) || removed.has(key)) continue;
          if (member?.user?.bot) continue;
          if (guild.ownerId && String(guild.ownerId) === key) continue;
          if (member?.voice?.channelId) continue;
          members.delete(id);
          removed.add(key);
          freed.members += 1;
        }
      }
      if (!this.options.clearPresence) continue;
      const presences = guild?.presences?.cache;
      if (!presences || typeof presences.entries !== 'function') continue;
      for (const [id, presence] of [...presences.entries()]) {
        const key = String(id);
        if (keepUsers.has(key)) continue;
        const member = members.get(id);
        if (member?.voice?.channelId) continue;
        if (presence?.user?.bot) continue;
        presences.delete(id);
        freed.presences += 1;
      }
    }
  }

  // Users that are no longer a cached member of any guild and not in a live
  // session: the next lookup fetches them again.
  pruneUserCache(keepUsers, freed) {
    const users = this.app?.client?.users?.cache;
    if (!users || typeof users.values !== 'function') return;
    const keep = new Set(keepUsers);
    for (const guild of this.guilds()) {
      const members = guild?.members?.cache;
      if (members && typeof members.keys === 'function') for (const id of members.keys()) keep.add(String(id));
    }
    const selfId = this.app?.client?.user?.id;
    if (selfId) keep.add(String(selfId));
    for (const [id, user] of [...users.entries()]) {
      if (keep.has(String(id)) || user?.bot) continue;
      users.delete(id);
      freed.users += 1;
    }
  }

  // Timers whose game, ticket or room no longer exists. A timer that still
  // belongs to something (a closed ticket waiting to be deleted, a scheduled
  // room expiry) is left alone.
  dropStaleTimers(freed) {
    const engine = this.app?.games?.engine;
    const gameTimers = engine?.timers;
    if (gameTimers && typeof gameTimers.entries === 'function') {
      for (const [key, timer] of [...gameTimers.entries()]) {
        if (engine.sessions?.has?.(key)) continue;
        clearTimeout(timer);
        gameTimers.delete(key);
        freed.timers += 1;
      }
    }

    const tickets = this.app?.tickets;
    for (const field of ['deleteTimers', 'expireTimers', 'reminderTimers']) {
      const timers = tickets?.[field];
      if (!timers || typeof timers.entries !== 'function') continue;
      for (const [channelId, timer] of [...timers.entries()]) {
        const record = typeof tickets.get === 'function' ? tickets.get(channelId) : null;
        if (record && this.channelExists(channelId)) continue;
        clearTimeout(timer);
        timers.delete(channelId);
        freed.timers += 1;
      }
    }

    const tempVoice = this.app?.tempVoice;
    const voiceTimers = tempVoice?.timers;
    if (voiceTimers && typeof voiceTimers.entries === 'function') {
      for (const [channelId, timer] of [...voiceTimers.entries()]) {
        const record = typeof tempVoice.getRecord === 'function' ? tempVoice.getRecord(channelId) : null;
        if (record && this.channelExists(channelId)) continue;
        clearTimeout(timer);
        voiceTimers.delete(channelId);
        freed.timers += 1;
      }
    }
  }

  // Caches the bot rebuilds on demand: decoded images, cooldown windows,
  // expired music search sessions and dead music players.
  clearPerGuildCaches(freed, now) {
    const attempt = (fn) => {
      try {
        const n = fn();
        return Number.isFinite(n) ? n : 0;
      } catch (_) {
        return 0;
      }
    };

    const draw = require('../utils/draw');
    freed.caches += attempt(() => (draw.clearAvatarCache() > 0 ? 1 : 0));

    const rankCard = require('./rankCard');
    // The text rank card keeps no emoji image cache; the hook only exists on
    // builds that still render card images.
    if (typeof rankCard.clearEmojiImages === 'function') {
      freed.caches += attempt(() => (rankCard.clearEmojiImages(this.app) > 0 ? 1 : 0));
    }

    const assets = this.app?.assets;
    if (assets && typeof assets.clearImageCache === 'function') {
      freed.caches += attempt(() => (assets.clearImageCache() > 0 ? 1 : 0));
    }

    const limiter = this.app?.componentLimiter;
    if (limiter) {
      attempt(() => limiter.user?.sweep?.(now));
      attempt(() => limiter.action?.sweep?.(now));
      attempt(() => limiter.sweepSeen?.(now));
      freed.caches += 1;
    }

    const cooldowns = this.app?.cooldowns;
    if (cooldowns && typeof cooldowns.sweep === 'function') {
      attempt(() => cooldowns.sweep(now));
      freed.caches += 1;
    }

    const services = this.app?.music?.services;
    if (services) {
      const sessions = services.searchSessions;
      if (sessions && typeof sessions.prune === 'function') {
        const before = countOf(sessions.sessions);
        attempt(() => sessions.prune(now));
        freed.musicSessions = Math.max(0, before - countOf(sessions.sessions));
        freed.caches += 1;
      }
      const musicCooldowns = services.cooldowns;
      if (musicCooldowns && typeof musicCooldowns.prune === 'function') {
        attempt(() => musicCooldowns.prune(now));
        freed.caches += 1;
      }
      const players = services.players?.players;
      if (players && typeof players.entries === 'function') {
        for (const [guildId, player] of [...players.entries()]) {
          if (!player || !player.destroyed) continue;
          players.delete(guildId);
          freed.players += 1;
        }
      }
    }
  }

  // Only when the runtime exposes it (`node --expose-gc`, or start.js with
  // GLORY_EXPOSE_GC=1). Otherwise this is a silent no-op.
  forceGc() {
    if (!this.options.forceGc) return false;
    if (typeof global.gc !== 'function') return false;
    try {
      global.gc();
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Runs one sweep. Never throws: a failing step is recorded and the rest run.
   * @param {{ reason?: string, now?: number, memoryUsage?: () => any }} [options]
   */
  async sweep({ reason = 'periodic', now = Date.now(), memoryUsage } = {}) {
    const started = Date.now();
    const heapBefore = memorySnapshot(memoryUsage);
    const freed = {
      messages: 0,
      members: 0,
      presences: 0,
      users: 0,
      timers: 0,
      caches: 0,
      musicSessions: 0,
      players: 0,
    };
    const errors = [];
    const run = (label, fn) => {
      try {
        fn();
      } catch (err) {
        errors.push(`${label}: ${err && err.message ? err.message : err}`);
      }
    };

    let skipped = { games: 0, tickets: 0, rooms: 0 };
    let keep = { channels: new Set(), users: new Set() };
    run('active sessions', () => {
      const active = this.activeSessions();
      keep = active;
      skipped = active.counts;
    });

    if (this.options.clearMessages) run('message caches', () => this.clearMessageCaches(keep.channels, freed));
    run('member caches', () => this.pruneMemberCaches(keep.users, freed));
    run('user cache', () => this.pruneUserCache(keep.users, freed));
    if (this.options.dropStaleTimers) run('stale timers', () => this.dropStaleTimers(freed));
    if (this.options.clearPerGuildCaches) run('per-guild caches', () => this.clearPerGuildCaches(freed, now));

    const gc = this.forceGc();
    const heapAfter = memorySnapshot(memoryUsage);

    const report = {
      at: now,
      reason,
      durationMs: Date.now() - started,
      heapBefore,
      heapAfter,
      freed,
      skipped,
      gc,
      errors,
    };
    this.lastReport = report;
    this.lastErrors = errors;
    const line = summaryLine(report);
    try {
      if (typeof this.log === 'function') this.log(line);
    } catch (_) {
      /* logging must never break a sweep */
    }
    return report;
  }

  /** Starts the interval. Returns false when disabled or already running. */
  start() {
    if (!this.options.enabled) return false;
    if (this.timer) return true;
    const ms = this.options.intervalMinutes * 60 * 1000;
    this.timer = setInterval(() => {
      this.sweep({ reason: 'periodic' }).catch(() => {});
    }, ms);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    if (Array.isArray(this.app?.timers)) this.app.timers.push(this.timer);
    return true;
  }

  stop() {
    if (!this.timer) return false;
    clearInterval(this.timer);
    if (Array.isArray(this.app?.timers)) {
      const idx = this.app.timers.indexOf(this.timer);
      if (idx >= 0) this.app.timers.splice(idx, 1);
    }
    this.timer = null;
    return true;
  }

  get running() {
    return Boolean(this.timer);
  }
}

// Wires the sweeper onto the app from config.cacheSweep and starts it.
function startCacheSweeper(app) {
  const sweeper = new CacheSweeper(app, app?.config?.cacheSweep);
  if (app) app.cacheSweeper = sweeper;
  if (!sweeper.options.enabled) {
    console.log('[cache-sweep] disabled in config.json (cacheSweep.enabled=false)');
    return sweeper;
  }
  sweeper.start();
  const gc = typeof global.gc === 'function' ? 'available' : 'unavailable';
  console.log(
    `[cache-sweep] every ${sweeper.options.intervalMinutes} min (member cap ${sweeper.options.memberCacheLimit}, gc ${gc})`,
  );
  return sweeper;
}

module.exports = {
  CacheSweeper,
  startCacheSweeper,
  normalizeOptions,
  summaryLine,
  formatBytes,
  memorySnapshot,
  DEFAULTS,
  MIN_INTERVAL_MINUTES,
  MAX_INTERVAL_MINUTES,
  DEFAULT_MEMBER_CACHE_LIMIT,
};
