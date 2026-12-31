'use strict';

const journal = require('./journal');

// Moderation stats over a window the owner picks (7 to 365 days):
//   - how many actions each moderator took, and of which kind
//   - the share of actions with no reason recorded
//   - the actions that carry no reason, newest first, with who took them
//
// The numbers come from the journal, which records every moderation action at
// the single logModeration choke point - so a ban made by a command and a ban
// seen in the audit log count once.

const MIN_DAYS = 7;
const MAX_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

function clampDays(days) {
  const n = Math.round(Number(days));
  if (!Number.isFinite(n)) return 30;
  return Math.min(MAX_DAYS, Math.max(MIN_DAYS, n));
}

function moderationStats(app, { days = 30, now = Date.now(), limit = 50, event = null, needsReason = false } = {}) {
  const window = clampDays(days);
  const since = now - window * DAY_MS;
  let rows = journal.query(app, { category: 'mod', from: since, to: now, event: event || null });
  // The "Needs a reason" filter narrows to the actions that carry none.
  if (needsReason) rows = rows.filter((row) => !row.reason);

  const byModerator = new Map();
  let noReasonCount = 0;
  const withoutReason = [];

  for (const row of rows) {
    const key = row.actorId || 'unknown';
    if (!byModerator.has(key)) {
      byModerator.set(key, { id: key, count: 0, noReason: 0, actions: {} });
    }
    const entry = byModerator.get(key);
    entry.count += 1;
    entry.actions[row.event] = (entry.actions[row.event] || 0) + 1;
    if (!row.reason) {
      entry.noReason += 1;
      noReasonCount += 1;
      withoutReason.push({ at: row.at, moderatorId: key, targetId: row.targetId, action: row.event });
    }
  }

  const moderators = [...byModerator.values()]
    .map((m) => ({ ...m, noReasonShare: m.count ? m.noReason / m.count : 0 }))
    .sort((a, b) => b.count - a.count || String(a.id).localeCompare(String(b.id)));

  const total = rows.length;
  return {
    days: window,
    since,
    now,
    total,
    moderators,
    noReason: { count: noReasonCount, share: total ? noReasonCount / total : 0 },
    withoutReason: withoutReason.sort((a, b) => b.at - a.at).slice(0, limit),
  };
}

/** "74" style counts plus the share as a whole percentage. */
function percent(share) {
  return `${Math.round((Number(share) || 0) * 100)}%`;
}

module.exports = { moderationStats, clampDays, percent, MIN_DAYS, MAX_DAYS, DAY_MS };
