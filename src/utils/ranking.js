'use strict';

// Ranking rows that never print a placeholder name.
//
// A member who has left the server has no display name any more: a mention
// renders as "@Unknown" and a cached name can be stale. Those entries are
// skipped, and the numbering stays continuous (1, 2, 3 … no gaps), so the board
// reads correctly instead of showing a row of "Unknown" in the middle.

function rankedRows(entries, { nameOf, limit = 10 } = {}) {
  const rows = [];
  for (const entry of entries || []) {
    if (rows.length >= limit) break;
    const name = typeof nameOf === 'function' ? nameOf(entry) : null;
    if (!name) continue;
    rows.push({ rank: rows.length + 1, name: String(name), entry });
  }
  return rows;
}

module.exports = { rankedRows };
