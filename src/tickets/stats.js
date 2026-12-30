'use strict';

// Persistent ticket counters. They live in the JSON store (ticketStats.<guildId>)
// instead of being derived from ticket records because deleted tickets are
// removed from `tickets` once their channel is gone.

// Panel/ticket types in panel order (Buy Bot stays for legacy tickets).
const TICKET_TYPES = ['support', 'staff', 'female_verification', 'buy_bot', 'partner'];

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function emptyTypeCounts() {
  return { opened: 0, closed: 0 };
}

function emptyStats() {
  const byType = {};
  for (const type of TICKET_TYPES) byType[type] = emptyTypeCounts();
  return {
    opened: 0,
    closed: 0,
    autoClosed: 0,
    deleted: 0,
    reopened: 0,
    escalated: 0,
    byType,
    byStaff: {},
    responseMs: { total: 0, samples: 0 },
    ratings: { count: 0, total: 0, byStars: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } },
    updatedAt: 0,
  };
}

function normalize(raw) {
  const stats = emptyStats();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return stats;
  for (const key of ['opened', 'closed', 'autoClosed', 'deleted', 'reopened', 'escalated']) {
    stats[key] = num(raw[key]);
  }
  stats.updatedAt = num(raw.updatedAt);
  const byType = raw.byType && typeof raw.byType === 'object' ? raw.byType : {};
  for (const [type, counts] of Object.entries(byType)) {
    const c = counts && typeof counts === 'object' ? counts : {};
    stats.byType[type] = { opened: num(c.opened), closed: num(c.closed) };
  }
  const byStaff = raw.byStaff && typeof raw.byStaff === 'object' ? raw.byStaff : {};
  for (const [id, counts] of Object.entries(byStaff)) {
    const c = counts && typeof counts === 'object' ? counts : {};
    stats.byStaff[id] = { claimed: num(c.claimed), closed: num(c.closed) };
  }
  const response = raw.responseMs && typeof raw.responseMs === 'object' ? raw.responseMs : {};
  stats.responseMs = { total: num(response.total), samples: num(response.samples) };
  const ratings = raw.ratings && typeof raw.ratings === 'object' ? raw.ratings : {};
  stats.ratings.count = num(ratings.count);
  stats.ratings.total = num(ratings.total);
  const byStars = ratings.byStars && typeof ratings.byStars === 'object' ? ratings.byStars : {};
  for (let i = 1; i <= 5; i += 1) stats.ratings.byStars[i] = num(byStars[i]);
  return stats;
}

function pathFor(guildId) {
  return `ticketStats.${guildId}`;
}

function read(app, guildId) {
  return normalize(app.store.getPath(pathFor(guildId)));
}

function write(app, guildId, stats) {
  stats.updatedAt = Date.now();
  app.store.setPath(pathFor(guildId), stats);
  return stats;
}

function update(app, guildId, mutate) {
  if (!guildId) return null;
  const stats = read(app, guildId);
  mutate(stats);
  return write(app, guildId, stats);
}

function ensureType(stats, type) {
  if (!stats.byType[type]) stats.byType[type] = emptyTypeCounts();
  return stats.byType[type];
}

function ensureStaff(stats, id) {
  if (!stats.byStaff[id]) stats.byStaff[id] = { claimed: 0, closed: 0 };
  return stats.byStaff[id];
}

function recordOpen(app, record) {
  if (!record?.guildId) return null;
  return update(app, record.guildId, (s) => {
    s.opened += 1;
    ensureType(s, record.type || 'support').opened += 1;
  });
}

function recordClose(app, record, { by = null, auto = false } = {}) {
  if (!record?.guildId) return null;
  return update(app, record.guildId, (s) => {
    s.closed += 1;
    if (auto) s.autoClosed += 1;
    ensureType(s, record.type || 'support').closed += 1;
    if (by) ensureStaff(s, by).closed += 1;
  });
}

function recordDeleted(app, record) {
  if (!record?.guildId) return null;
  return update(app, record.guildId, (s) => {
    s.deleted += 1;
  });
}

function recordReopen(app, record) {
  if (!record?.guildId) return null;
  return update(app, record.guildId, (s) => {
    s.reopened += 1;
  });
}

function recordEscalated(app, record) {
  if (!record?.guildId) return null;
  return update(app, record.guildId, (s) => {
    s.escalated += 1;
  });
}

function recordClaim(app, record, staffId) {
  if (!record?.guildId || !staffId) return null;
  return update(app, record.guildId, (s) => {
    ensureStaff(s, staffId).claimed += 1;
  });
}

function recordFirstResponse(app, record, ms) {
  if (!record?.guildId) return null;
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return null;
  return update(app, record.guildId, (s) => {
    s.responseMs.total += value;
    s.responseMs.samples += 1;
  });
}

function recordRating(app, pending, stars) {
  const guildId = pending?.guildId;
  const value = Number(stars);
  if (!guildId || !Number.isInteger(value) || value < 1 || value > 5) return null;
  return update(app, guildId, (s) => {
    s.ratings.count += 1;
    s.ratings.total += value;
    s.ratings.byStars[value] += 1;
  });
}

module.exports = {
  TICKET_TYPES,
  emptyStats,
  normalize,
  read,
  recordOpen,
  recordClose,
  recordDeleted,
  recordReopen,
  recordEscalated,
  recordClaim,
  recordFirstResponse,
  recordRating,
};
