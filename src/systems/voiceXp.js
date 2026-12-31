'use strict';

// Pure voice-XP accounting.
//
// Voice XP is paid per whole minute of credited time. Time is only credited
// while the member sits in a voice room with at least one other human, so
// sitting alone earns nothing. A session shorter than `minSessionMs` earns
// nothing either, which stops join/leave farming.

function minutesFrom(ms) {
  const n = Math.max(0, Number(ms) || 0);
  return Math.floor(n / 60000);
}

/**
 * How many whole minutes this session has earned but not been paid for.
 * @param {number} creditedMs time credited while not alone
 * @param {number} awardedMs  time already paid for
 * @param {number} perMinute  XP per credited minute
 * @param {number} minSessionMs shortest session that pays anything
 */
function voiceAward(creditedMs, awardedMs, perMinute, minSessionMs = 60000) {
  const credited = Math.max(0, Number(creditedMs) || 0);
  const awarded = Math.max(0, Number(awardedMs) || 0);
  const rate = Math.max(0, Number(perMinute) || 0);
  if (credited < Math.max(0, Number(minSessionMs) || 0)) {
    return { minutes: 0, xp: 0, awardedMs: awarded };
  }
  const minutes = Math.max(0, minutesFrom(credited) - minutesFrom(awarded));
  if (minutes <= 0) return { minutes: 0, xp: 0, awardedMs: awarded };
  return { minutes, xp: minutes * rate, awardedMs: awarded + minutes * 60000 };
}

/** True when the member is not sitting alone: someone else shares the room. */
function hasCompany(otherHumans) {
  return Math.max(0, Number(otherHumans) || 0) > 0;
}

module.exports = { voiceAward, minutesFrom, hasCompany };
