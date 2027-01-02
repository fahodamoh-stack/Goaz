'use strict';

// The daily XP cap and the daily game/coin counters roll over at midnight in
// Cairo, not UTC. This file covers the new boundary and the one-off changeover:
// the first Cairo day after the move must not hand a second allowance to a
// player who already spent one in the window between the two boundaries, and it
// must not lock out a player who has not spent anything yet.
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const { dayKey, utcDayKey, dayStart, ROLLOVER_TIMEZONE } = require('../src/systems/xpRules');

// 2027-01-01 22:30 UTC = 2027-01-02 00:30 in Cairo (winter, UTC+2).
const IN_GAP = Date.parse('2027-01-01T22:30:00Z');
// 2027-01-01 21:00 UTC = 23:00 Cairo, still the old day.
const BEFORE_GAP = Date.parse('2027-01-01T21:00:00Z');
// 2027-01-01 10:00 UTC = 12:00 Cairo, same Cairo day as BEFORE_GAP.
const EARLY_IN_DAY = Date.parse('2027-01-01T10:00:00Z');

test('xp day: the key and the day start are Cairo, in winter and in summer', () => {
  eq(ROLLOVER_TIMEZONE, 'Africa/Cairo', 'the timezone is pinned next to the helper');
  eq(dayKey(BEFORE_GAP), '2027-01-01');
  eq(dayKey(IN_GAP), '2027-01-02', 'Cairo has already rolled over');
  eq(utcDayKey(IN_GAP), '2027-01-01', 'UTC has not');
  eq(new Date(dayStart(IN_GAP)).toISOString(), '2027-01-01T22:00:00.000Z', 'winter midnight is 22:00 UTC');

  const summerGap = Date.parse('2027-07-01T21:30:00Z');
  eq(dayKey(summerGap), '2027-07-02');
  eq(new Date(dayStart(summerGap)).toISOString(), '2027-07-01T21:00:00.000Z', 'summer midnight is 21:00 UTC');
});

test('xp cap: a spent UTC day is not spent twice on the first Cairo day', async () => {
  const w = createWorld();
  const { levels } = w.app;
  const guildId = w.guild.id;
  const userId = w.user.id;
  const cap = Number(w.config.levelSystem.xpRules?.dailyMessageCap) || 0;
  assert(cap > 0, 'the shipped config has a daily cap');

  // The player spent the whole allowance at 23:00 Cairo on the old key, then
  // keeps talking at 00:30 Cairo, after the boundary moved.
  const rec = levels.user(guildId, userId);
  rec.xpDay = utcDayKey(IN_GAP);
  rec.xpDayCount = cap;
  rec.lastTextXpAt = BEFORE_GAP;
  levels.save(guildId, userId, rec);
  const xpBefore = levels.user(guildId, userId).xp;

  const m = w.say(w.user, w.chat, 'still talking after midnight');
  await levels.handleText(m, IN_GAP + 5000);
  eq(levels.user(guildId, userId).xp, xpBefore, 'no second allowance in the same night');
  eq(levels.user(guildId, userId).xpDay, '2027-01-02', 'the record moved to the Cairo day');

  // The rest of that Cairo day stays capped too.
  await levels.handleText(m, IN_GAP + 40000);
  eq(levels.user(guildId, userId).xp, xpBefore, 'still capped later the same day');

  // But the allowance is not lost: it unlocks 24 hours after the spend, which
  // is still inside the new Cairo day, so the player never waits past midnight.
  const unlock = BEFORE_GAP + 24 * 60 * 60 * 1000;
  assert(unlock < Date.parse('2027-01-02T22:00:00Z'), 'the unlock lands inside the new Cairo day');
  await levels.handleText(m, unlock + 2000);
  assert(levels.user(guildId, userId).xp > xpBefore, 'the held allowance is paid out that same day');
  eq(levels.user(guildId, userId).xpDayUnlockAt, 0, 'the changeover marker is cleared');
  w.cleanup();
});

test('xp cap: a player who spent nothing is not locked out by the move', async () => {
  const w = createWorld();
  const { levels } = w.app;
  const guildId = w.guild.id;
  const userId = w.user.id;

  // Last XP was at noon Cairo, well before the boundary, and the count was left
  // at the cap from an older day: that is a stale record, not today's spending.
  const rec = levels.user(guildId, userId);
  rec.xpDay = utcDayKey(IN_GAP);
  rec.xpDayCount = 0;
  rec.lastTextXpAt = EARLY_IN_DAY;
  levels.save(guildId, userId, rec);
  const xpBefore = levels.user(guildId, userId).xp;

  const m = w.say(w.user, w.chat, 'good morning');
  await levels.handleText(m, IN_GAP + 5000);
  assert(levels.user(guildId, userId).xp > xpBefore, 'the new Cairo day pays out');
  eq(levels.user(guildId, userId).xpDayCount, 1, 'and the count restarts at one');
  w.cleanup();
});

test('xp cap: a normal day change still resets', async () => {
  const w = createWorld();
  const { levels } = w.app;
  const guildId = w.guild.id;
  const userId = w.user.id;
  const cap = Number(w.config.levelSystem.xpRules?.dailyMessageCap) || 0;

  const rec = levels.user(guildId, userId);
  rec.xpDay = '2026-12-30';
  rec.xpDayCount = cap;
  rec.lastTextXpAt = Date.parse('2026-12-30T12:00:00Z');
  levels.save(guildId, userId, rec);
  const xpBefore = levels.user(guildId, userId).xp;

  const m = w.say(w.user, w.chat, 'a new day');
  await levels.handleText(m, IN_GAP + 5000);
  assert(levels.user(guildId, userId).xp > xpBefore, 'an old day never carries over');
  w.cleanup();
});

test('game coin cap: a grant made on the old boundary is not paid twice', async () => {
  const w = createWorld();
  const games = w.app.games.engine;
  const guildId = w.guild.id;
  const userId = w.user.id;
  const session = { guildId, sessionId: 's-changeover', game: 'ttt', players: [userId, 'other'] };
  const realNow = Date.now;

  // The player earned game coins at 23:00 Cairo, before the boundary moved.
  w.app.store.setPath(`games.dailyAt.${guildId}.${userId}`, { day: utcDayKey(IN_GAP), at: BEFORE_GAP });
  Date.now = () => IN_GAP;
  const held = await games.rewardOnce(session, userId, 100, 'test');
  eq(held.granted, 0, 'nothing is paid again in the same night');
  eq(held.reason, 'cap');

  // 24 hours after that grant the allowance opens again, still inside the new
  // Cairo day, so the day is not lost.
  const unlock = BEFORE_GAP + 24 * 60 * 60 * 1000;
  assert(unlock < Date.parse('2027-01-02T22:00:00Z'), 'the unlock lands inside the new Cairo day');
  Date.now = () => unlock + 2000;
  const paid = await games.rewardOnce({ ...session, sessionId: 's-after' }, userId, 100, 'test');
  assert(paid.granted > 0, 'the held allowance is paid the same day');
  Date.now = realNow;
  w.cleanup();
});

test('forum post reward: a reward paid on the old boundary is not paid twice', () => {
  const w = createWorld();
  const { postReward } = require('../src/systems/forum');
  const guildId = w.guild.id;
  const userId = w.user.id;

  // 5000 coins were paid at 23:00 Cairo, under the old UTC key.
  w.app.store.setPath(`forumPostRewardsAt.${guildId}.${userId}`, { day: utcDayKey(IN_GAP), at: BEFORE_GAP });
  eq(postReward(w.app, guildId, userId, IN_GAP), 0, 'no second reward in the same night');

  const unlock = BEFORE_GAP + 24 * 60 * 60 * 1000;
  assert(postReward(w.app, guildId, userId, unlock + 2000) > 0, 'the reward comes back the same day');
  w.cleanup();
});

run('daily rollover');