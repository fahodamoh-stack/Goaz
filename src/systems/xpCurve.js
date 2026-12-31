'use strict';

// The bot's single XP curve.
//
// FORMULA
//   XP needed to reach level L (from zero) = round(scale × L × (L + 1) / speed)
//
//   scale  = levelSystem.curve.scale (default 25)
//   speed  = levelSystem.xpSpeed   (default 1; 2 = twice as fast, 0.5 = twice as slow)
//
//   The step from level L to L+1 therefore costs 2 × scale × (L + 1) / speed XP,
//   so every level costs a little more than the one before it:
//     level 1  → 50 XP        level 10  → 2,750 XP
//     level 25 → 16,250 XP    level 50  → 63,750 XP
//     level 100 → 252,500 XP  level 101 → 257,550 XP (maxLevel)
//
//   Inverse (level for a given XP):
//     level = floor((sqrt(1 + 4 × xp × speed / scale) - 1) / 2)
//
// The curve is the only place a level is decided: messages and voice only add
// XP. `progress()` counts inside the current level, so the caption and the
// percentage always agree.

const DEFAULT_SCALE = 25;
const DEFAULT_MAX_LEVEL = 101;

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.max(min, n));
}

function scaleOf(levelSystem) {
  const raw = levelSystem?.curve?.scale ?? levelSystem?.curveScale;
  return clampNumber(raw, 1, 10000, DEFAULT_SCALE);
}

function speedOf(levelSystem) {
  return clampNumber(levelSystem?.xpSpeed, 0.1, 10, 1);
}

function maxLevelOf(levelSystem) {
  const raw = Math.floor(Number(levelSystem?.maxLevel));
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_MAX_LEVEL;
  return Math.min(1000, raw);
}

/**
 * Build the curve for one level-system configuration.
 * @param {object} [levelSystem] the effective levelSystem settings
 */
function createCurve(levelSystem = {}) {
  const scale = scaleOf(levelSystem);
  const speed = speedOf(levelSystem);
  const maxLevel = maxLevelOf(levelSystem);

  /** Total XP required to reach `level`. Level 0 is free, the top of the ladder is the cap. */
  function xpForLevel(level) {
    const raw = Math.floor(Number(level));
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    const lv = Math.min(raw, maxLevel);
    return Math.max(0, Math.round((scale * lv * (lv + 1)) / speed));
  }

  /** Highest level whose requirement is covered by `xp`. */
  function levelFromXp(xp) {
    const total = Math.max(0, Math.floor(Number(xp) || 0));
    if (!total) return 0;
    const raw = (Math.sqrt(1 + (4 * total * speed) / scale) - 1) / 2;
    let level = Math.floor(raw);
    if (!Number.isFinite(level) || level < 0) level = 0;
    // The closed form is exact for the real curve; the loop absorbs float
    // error and rounding so xpForLevel(levelFromXp(x)) is never above x.
    while (level > 0 && xpForLevel(level) > total) level -= 1;
    while (level < maxLevel && xpForLevel(level + 1) <= total) level += 1;
    return Math.min(level, maxLevel);
  }

  /** XP earned inside the current level, the XP still needed, and the percent. */
  function progress(xp) {
    const total = Math.max(0, Math.floor(Number(xp) || 0));
    const level = levelFromXp(total);
    const base = xpForLevel(level);
    if (level >= maxLevel) {
      return { level, xp: total, current: total - base, next: 0, pct: 100, isMax: true };
    }
    const next = xpForLevel(level + 1);
    const span = Math.max(1, next - base);
    const pct = Math.max(0, Math.min(100, Math.floor(((total - base) / span) * 100)));
    return { level, xp: total, current: Math.max(0, total - base), next: span, pct, isMax: false };
  }

  /** XP still missing for the next level (0 at the top of the ladder). */
  function xpToNext(xp) {
    const prog = progress(xp);
    return prog.isMax ? 0 : Math.max(0, prog.next - prog.current);
  }

  return { xpForLevel, levelFromXp, progress, xpToNext, maxLevel, scale, speed };
}

module.exports = { createCurve, scaleOf, speedOf, maxLevelOf, DEFAULT_SCALE, DEFAULT_MAX_LEVEL };
