'use strict';

// Pure helpers for the per-level role ladder.
//
// The ladder is config.levelSystem.levelRoles: { "10": "<roleId>", ... }.
// A member holds exactly the highest role whose level they reached, and every
// lower ladder role is taken back. These helpers only decide what should
// happen; levels.js does the Discord calls and the failure handling.

/** Ladder entries sorted by level, ignoring empty/invalid rows. */
function ladderFrom(levelRoles) {
  const entries = [];
  for (const [level, roleId] of Object.entries(levelRoles || {})) {
    const lv = Math.floor(Number(level));
    if (!Number.isFinite(lv) || lv < 1 || !roleId) continue;
    entries.push({ level: lv, roleId: String(roleId) });
  }
  return entries.sort((a, b) => a.level - b.level || a.roleId.localeCompare(b.roleId));
}

/** Highest ladder entry at or below `level` (null when the member is below the first rung). */
function roleForLevel(ladder, level) {
  const lv = Math.floor(Number(level)) || 0;
  let best = null;
  for (const entry of ladder || []) if (entry.level <= lv) best = entry;
  return best;
}

/**
 * Role IDs that must be removed once `target` is held: every ladder role plus
 * every role this member was granted before (so a config edit that swaps a
 * role's ID still takes the old role back).
 */
function rolesToDrop(ladder, previouslyGranted, targetRoleId) {
  const ids = new Set();
  for (const entry of ladder || []) ids.add(entry.roleId);
  for (const id of previouslyGranted || []) if (id) ids.add(String(id));
  ids.delete(String(targetRoleId));
  return [...ids];
}

module.exports = { ladderFrom, roleForLevel, rolesToDrop };
