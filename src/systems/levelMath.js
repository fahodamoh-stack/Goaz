'use strict';

// Level math on top of the single XP curve (see xpCurve.js for the formula).
// `progress()` and `levelFromXp()` take XP; the message-based helpers are kept
// for legacy records and for showing "≈ messages" in admin output.

const { createCurve, speedOf } = require('./xpCurve');
const { ladderFrom, roleForLevel } = require('./levelLadder');

function xpSpeedOf(ls) {
  return speedOf(ls);
}

function textRateOf(ls) {
  const rate = Math.floor(Number(ls?.textXpPerMessage));
  return Number.isFinite(rate) && rate > 0 ? rate : 1;
}

function makeMath(ls) {
  const curve = createCurve(ls);
  const ladder = ladderFrom(ls?.levelRoles);
  const textRate = textRateOf(ls);

  /** Counted messages needed to reach `level` at the current text rate (display only). */
  function requiredMessages(level) {
    const lv = Math.floor(Number(level));
    if (!Number.isFinite(lv) || lv <= 0) return 0;
    return Math.max(1, Math.ceil(curve.xpForLevel(lv) / textRate));
  }

  /** Legacy helper: the level a message-only counter would reach. */
  function levelFromMessages(messages) {
    return curve.levelFromXp((Number(messages) || 0) * textRate);
  }

  // Status tier (display only). Below 1 -> first tier; above the last tier -> stays on the last one.
  function statusTier(level) {
    const tiers = ls.statusTiers || [];
    if (!tiers.length) return { name: '—', color: '#2b2d31', roleId: null, min: 0, max: 0 };
    if (level < tiers[0].min) return tiers[0];
    for (const t of tiers) if (level >= t.min && level <= t.max) return t;
    return tiers[tiers.length - 1];
  }

  // Last tier whose min <= level, so boundary levels (25/50/75) take the higher tier.
  function rewardCoins(level) {
    let coins = 0;
    for (const t of ls.rewardTiers || []) if (level >= t.min) coins = t.coins;
    return level >= 1 ? coins : 0;
  }

  function barBand(pct) {
    const p = Math.max(0, Math.min(100, Math.floor(pct)));
    const bands = ls.barBands || [];
    for (const b of bands) if (p >= b.minPct && p <= b.maxPct) return b;
    return bands[0] || { minPct: 0, maxPct: 100, file: null, fallbackFill: [43, 43, 43] };
  }

  function levelRoleFor(level) {
    return roleForLevel(ladder, level);
  }

  return {
    // curve
    xpForLevel: curve.xpForLevel,
    levelFromXp: curve.levelFromXp,
    progress: curve.progress,
    xpToNext: curve.xpToNext,
    // legacy message-based helpers
    requiredMessages,
    levelFromMessages,
    // display helpers
    statusTier,
    rewardCoins,
    barBand,
    levelRoleFor,
    ladder,
    maxLevel: curve.maxLevel,
    xpSpeed: curve.speed,
    curveScale: curve.scale,
    textRate,
  };
}

module.exports = { makeMath, xpSpeedOf };
