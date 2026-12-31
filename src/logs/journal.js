'use strict';

// Every log line that actually gets written is also recorded here, so the
// owner can count it later (moderation stats) or export it (CSV) without
// asking Discord for history the bot no longer has.
//
// One bounded list in the store: settings-free, capped, pruned oldest-first.
// Rows are deliberately small: what, who, where, when, and the reason when the
// action carries one.

const MAX_ROWS = 20000;

function rows(app) {
  const list = app?.store?.getPath?.('logJournal');
  return Array.isArray(list) ? list : [];
}

/** Record one written log line. Returns the stored row. */
function record(app, entry) {
  const row = {
    at: Number(entry.at) || Date.now(),
    category: String(entry.category),
    event: String(entry.event),
    guildId: entry.guildId ? String(entry.guildId) : null,
    actorId: entry.actorId ? String(entry.actorId) : null,
    targetId: entry.targetId ? String(entry.targetId) : null,
    channelId: entry.channelId ? String(entry.channelId) : null,
    reason: entry.reason ? String(entry.reason).slice(0, 500) : null,
    summary: entry.summary ? String(entry.summary).slice(0, 300) : null,
  };
  const list = rows(app);
  list.push(row);
  if (list.length > MAX_ROWS) list.splice(0, list.length - MAX_ROWS);
  app.store.setPath('logJournal', list);
  return row;
}

/** Rows for one category inside [from, to] (ms timestamps, inclusive). */
function query(app, { category = null, from = null, to = null, event = null } = {}) {
  const start = from == null ? -Infinity : Number(from);
  const end = to == null ? Infinity : Number(to);
  return rows(app).filter((row) => {
    if (category && row.category !== category) return false;
    if (event && row.event !== event) return false;
    return row.at >= start && row.at <= end;
  });
}

/** Categories that have at least one recorded row. */
function categories(app) {
  return [...new Set(rows(app).map((row) => row.category))];
}

function clear(app) {
  app.store.deletePath('logJournal');
}

module.exports = { record, query, rows, categories, clear, MAX_ROWS };
