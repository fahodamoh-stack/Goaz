'use strict';

// Ticket record schema, legacy migration and the status state machine.
//
// Stored shape (schemaVersion 3):
//   tickets.<channelId> = {
//     schemaVersion, channelId, channelName, guildId, userId, type, number,
//     status: 'open' | 'closed',
//     claimedBy, claimedAt, escalated, escalatedBy, escalatedAt,
//     added: [userId], createdAt, updatedAt,
//     lastActivityAt, lastUserActivityAt, lastStaffActivityAt,
//     details, closedBy, closedAt, reopenedBy, reopenedAt,
//     deleteAt, autoDeleted,
//     priority: 'low' | 'normal' | 'high' | 'urgent',
//     notes: [{ by, at, text }], locked, messageId, firstResponseAt,
//     reopenCount, rating: { stars, by, at } | null, reminderSentAt,
//   }
//
// Legacy (versionless or older) records are upgraded in place. The migration
// is idempotent: records already at the current version are returned untouched,
// and the caller only takes a pre-migration backup when something changes.

const TICKET_SCHEMA_VERSION = 3;

const TICKET_STATUSES = Object.freeze(['open', 'closed', 'deleted']);
const TICKET_PRIORITIES = Object.freeze(['low', 'normal', 'high', 'urgent']);
const DEFAULT_PRIORITY = 'normal';

// Allowed lifecycle moves. Claim/add/remove/rename/escalate are field events on
// an open ticket, not status changes; deletion is the terminal state (the
// record itself is removed from the store once the channel is gone).
const TICKET_TRANSITIONS = Object.freeze({
  open: Object.freeze(['closed', 'deleted']),
  closed: Object.freeze(['open', 'deleted']),
  deleted: Object.freeze([]),
});

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function positiveNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function normalizePriority(value) {
  const v = String(value ?? '').toLowerCase();
  return TICKET_PRIORITIES.includes(v) ? v : DEFAULT_PRIORITY;
}

function isPriority(value) {
  return TICKET_PRIORITIES.includes(String(value ?? '').toLowerCase());
}

function normalizeNotes(raw, now = Date.now()) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const n of raw) {
    if (!isPlainObject(n)) continue;
    const text = String(n.text ?? '').trim();
    if (!text) continue;
    out.push({
      by: typeof n.by === 'string' && n.by ? n.by : null,
      at: positiveNumber(n.at) || now,
      text: text.slice(0, 1000),
    });
  }
  return out;
}

function normalizeRating(raw) {
  if (!isPlainObject(raw)) return null;
  const stars = Number(raw.stars);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return null;
  return {
    stars,
    by: typeof raw.by === 'string' && raw.by ? raw.by : null,
    at: positiveNumber(raw.at) || 0,
  };
}

function canTransition(from, to) {
  const allowed = TICKET_TRANSITIONS[from];
  return Boolean(allowed && allowed.includes(to));
}

// Applies a validated status change and stamps updatedAt. Throws on an
// illegal transition so a coding mistake can never silently corrupt a ticket.
function transition(record, to, { at = Date.now() } = {}) {
  if (!record || !canTransition(record.status, to)) {
    const err = new Error(`Invalid ticket transition: ${record?.status} -> ${to}`);
    err.code = 'ERR_TICKET_TRANSITION';
    throw err;
  }
  record.status = to;
  record.updatedAt = at;
  return record;
}

function createTicketRecord({
  channelId,
  channelName,
  guildId,
  userId,
  type,
  number,
  details = null,
  now = Date.now(),
}) {
  return {
    schemaVersion: TICKET_SCHEMA_VERSION,
    channelId,
    channelName,
    guildId,
    userId,
    type,
    number,
    status: 'open',
    claimedBy: null,
    claimedAt: null,
    escalated: false,
    escalatedBy: null,
    escalatedAt: null,
    added: [],
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    lastUserActivityAt: now,
    lastStaffActivityAt: null,
    details: details || null,
    closedBy: null,
    closedAt: null,
    reopenedBy: null,
    reopenedAt: null,
    deleteAt: null,
    autoDeleted: false,
    priority: DEFAULT_PRIORITY,
    notes: [],
    locked: false,
    messageId: null,
    firstResponseAt: null,
    reopenCount: 0,
    rating: null,
    reminderSentAt: null,
  };
}

function migrateLegacyRecord(raw, key, { now = Date.now(), guildId = null } = {}) {
  if (!isPlainObject(raw)) return { record: raw, changed: false };
  if (raw.schemaVersion === TICKET_SCHEMA_VERSION) return { record: raw, changed: false };

  const createdAt = positiveNumber(raw.createdAt) || now;
  const closedAt = positiveNumber(raw.closedAt) || null;
  const lastActivityAt =
    positiveNumber(raw.lastActivityAt) ||
    positiveNumber(raw.lastUserActivityAt) ||
    positiveNumber(raw.lastStaffActivityAt) ||
    closedAt ||
    createdAt;
  const status = raw.status === 'closed' ? 'closed' : 'open';
  const added = Array.isArray(raw.added) ? [...new Set(raw.added.filter((id) => typeof id === 'string' && id))] : [];
  const reopenCount = Math.max(0, Math.floor(Number(raw.reopenCount) || 0));

  const record = {
    ...raw,
    schemaVersion: TICKET_SCHEMA_VERSION,
    channelId: raw.channelId || key,
    channelName: raw.channelName || raw.channelId || key,
    guildId: raw.guildId || guildId || null,
    userId: raw.userId || null,
    type: raw.type || 'support',
    number: Number.isFinite(Number(raw.number)) ? Number(raw.number) : 0,
    status,
    claimedBy: raw.claimedBy || null,
    claimedAt: positiveNumber(raw.claimedAt) || null,
    escalated: Boolean(raw.escalated),
    escalatedBy: raw.escalatedBy || null,
    escalatedAt: positiveNumber(raw.escalatedAt) || null,
    added,
    createdAt,
    updatedAt: positiveNumber(raw.updatedAt) || closedAt || lastActivityAt,
    lastActivityAt,
    lastUserActivityAt: positiveNumber(raw.lastUserActivityAt) || lastActivityAt,
    lastStaffActivityAt: positiveNumber(raw.lastStaffActivityAt) || null,
    details: raw.details ?? null,
    closedBy: raw.closedBy || null,
    closedAt,
    reopenedBy: raw.reopenedBy || null,
    reopenedAt: positiveNumber(raw.reopenedAt) || null,
    deleteAt: positiveNumber(raw.deleteAt) || null,
    autoDeleted: Boolean(raw.autoDeleted),
    priority: normalizePriority(raw.priority),
    notes: normalizeNotes(raw.notes, now),
    locked: Boolean(raw.locked),
    messageId: typeof raw.messageId === 'string' && raw.messageId ? raw.messageId : null,
    firstResponseAt: positiveNumber(raw.firstResponseAt) || null,
    reopenCount,
    rating: normalizeRating(raw.rating),
    reminderSentAt: positiveNumber(raw.reminderSentAt) || null,
  };
  return { record, changed: true };
}

// Pure planning step: computes migrated records without touching the store so
// the caller can save a backup before anything is written.
function planTicketMigration(records, opts = {}) {
  const out = {};
  let changed = 0;
  let total = 0;
  for (const [key, raw] of Object.entries(records || {})) {
    total += 1;
    const res = migrateLegacyRecord(raw, key, opts);
    out[key] = res.record;
    if (res.changed) changed += 1;
  }
  return { records: out, changed, total };
}

module.exports = {
  TICKET_SCHEMA_VERSION,
  TICKET_STATUSES,
  TICKET_PRIORITIES,
  DEFAULT_PRIORITY,
  TICKET_TRANSITIONS,
  isPlainObject,
  normalizePriority,
  isPriority,
  normalizeNotes,
  normalizeRating,
  canTransition,
  transition,
  createTicketRecord,
  migrateLegacyRecord,
  planTicketMigration,
};
