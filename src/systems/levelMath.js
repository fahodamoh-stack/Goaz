'use strict';

// Pure level math. Source of truth is the message counter; level is derived from messages.
// ls.xpSpeed (default 1, set with /xp) scales the whole curve: 2 = levels twice
// as fast (half the messages), 0.5 = twice as slow. Clamped to a sane range.
function xpSpeedOf(ls) {
  const raw = Number(ls?.xpSpeed);
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  return Math.min(10, Math.max(0.1, raw));
}

function makeMath(ls) {
  const milestones = [...ls.milestones].sort((a, b) => a[0] - b[0]);
  const maxLevel = ls.maxLevel || milestones[milestones.length - 1][0];
  const last = milestones[milestones.length - 1];
  const speed = xpSpeedOf(ls);

  function baseRequired(level) {
    const lv = Math.floor(Number(level));
    if (!Number.isFinite(lv) || lv <= 0) return 0;
    if (lv >= last[0]) return last[1];
    for (let i = 0; i < milestones.length - 1; i += 1) {
      const [l1, m1] = milestones[i];
      const [l2, m2] = milestones[i + 1];
      if (lv >= l1 && lv <= l2) return Math.round(m1 + ((m2 - m1) * (lv - l1)) / (l2 - l1));
    }
    return milestones[0][1];
  }

  function requiredMessages(level) {
    const lv = Math.floor(Number(level));
    if (!Number.isFinite(lv) || lv <= 0) return 0;
    return Math.max(1, Math.round(baseRequired(lv) / speed));
  }

  function levelFromMessages(messages) {
    const m = Number(messages) || 0;
    for (let level = maxLevel; level >= 1; level -= 1) {
      if (m >= requiredMessages(level)) return level;
    }
    return 0;
  }

  function progress(messages) {
    const m = Math.max(0, Number(messages) || 0);
    const level = levelFromMessages(m);
    if (level >= maxLevel) {
      return { level, messages: m, current: m, next: requiredMessages(maxLevel), pct: 100, isMax: true };
    }
    const base = requiredMessages(level);
    const next = requiredMessages(level + 1);
    // current/next are counted INSIDE the current level (messages since the
    // last level-up / messages still needed), so the caption and the percent
    // always agree: 0 / 156 XP to level 2 · 0% — never "100 / 256 · 0%".
    const span = Math.max(1, next - base);
    const pct = Math.max(0, Math.min(100, Math.floor(((m - base) / span) * 100)));
    return { level, messages: m, current: Math.max(0, m - base), next: span, pct, isMax: false };
  }

  // Status tier (display only). Below 1 -> first tier; above the last tier -> stays on the last one.
  function statusTier(level) {
    const tiers = ls.statusTiers;
    if (level < tiers[0].min) return tiers[0];
    for (const t of tiers) if (level >= t.min && level <= t.max) return t;
    return tiers[tiers.length - 1];
  }

  // Last tier whose min <= level, so boundary levels (25/50/75) take the higher tier.
  function rewardCoins(level) {
    let coins = 0;
    for (const t of ls.rewardTiers) if (level >= t.min) coins = t.coins;
    return level >= 1 ? coins : 0;
  }

  function barBand(pct) {
    const p = Math.max(0, Math.min(100, Math.floor(pct)));
    const bands = ls.barBands;
    for (const b of bands) if (p >= b.minPct && p <= b.maxPct) return b;
    return bands[0];
  }

  function levelRoleFor(level) {
    let best = null;
    for (const [lv, roleId] of Object.entries(ls.levelRoles)) {
      if (Number(lv) <= level && (best === null || Number(lv) > best.level)) best = { level: Number(lv), roleId };
    }
    return best;
  }

  return {
    requiredMessages,
    levelFromMessages,
    progress,
    statusTier,
    rewardCoins,
    barBand,
    levelRoleFor,
    maxLevel,
    xpSpeed: speed,
  };
}

module.exports = { makeMath, xpSpeedOf };
