'use strict';

// The daily statistics message used to be reachable only during the two
// 30-second ticks of 23:59 local time: a restart (or a busy event loop) in that
// window lost the day's report for good, because the next tick only ever looks
// at the new day. These tests pin the window and the catch-up.

const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const stats = require('../src/systems/stats');

const localTime = (y, m, d, hh, mm) => new Date(y, m - 1, d, hh, mm, 0, 0);
const sentToStats = (w) => w.sentTo(w.config.channels.dailyStats);

test('daily stats: 23:59 sends that day, and only once', async () => {
  const w = createWorld();
  const at = localTime(2026, 5, 14, 23, 59);
  eq(await stats.runDailyStatsCheck(w.app, at), true, '23:59 posts the report');
  eq(sentToStats(w).length, 1);
  eq(Object.keys(w.store.getPath('dailyStatsSent')?.[w.guild.id] || {}), ['2026-05-14'], 'the day is marked as sent');
  eq(await stats.runDailyStatsCheck(w.app, localTime(2026, 5, 14, 23, 59)), false, 'a second tick sends nothing');
  eq(sentToStats(w).length, 1);
  w.cleanup();
});

test('daily stats: nothing is sent before 23:59', async () => {
  const w = createWorld();
  for (const [hh, mm] of [
    [12, 0],
    [23, 30],
    [23, 58],
    [0, 30],
  ]) {
    eq(await stats.runDailyStatsCheck(w.app, localTime(2026, 5, 14, hh, mm)), false, `${hh}:${mm} sends nothing`);
  }
  eq(sentToStats(w).length, 0);
  w.cleanup();
});

test('daily stats: a missed 23:59 window is caught up on the next morning', async () => {
  const w = createWorld();
  // Yesterday happened, with real activity, but the 23:59 tick was missed.
  const yesterdayKey = stats.todayKey(localTime(2026, 5, 14, 10, 0));
  w.store.setPath(`dailyStats.${w.guild.id}.${yesterdayKey}`, {
    joins: 2,
    leaves: 1,
    messages: 42,
    active: { [w.user.id]: 42 },
  });
  assert(w.store.getPath(`dailyStats.${w.guild.id}.${yesterdayKey}`), 'yesterday has a record');
  eq(w.store.getPath(`dailyStatsSent.${w.guild.id}.${yesterdayKey}`), undefined, 'and was never reported');

  // 00:30 the next day: the previous day's report still goes out.
  const nextMorning = localTime(2026, 5, 15, 0, 30);
  eq(await stats.runDailyStatsCheck(w.app, nextMorning), true, 'the missed day is caught up');
  eq(sentToStats(w).length, 1);
  assert(
    String(sentToStats(w)[0].payload.embeds[0].data.footer.text).includes(yesterdayKey),
    'the caught-up card is labelled with the missed day, not today',
  );
  eq(await stats.runDailyStatsCheck(w.app, localTime(2026, 5, 15, 0, 31)), false, 'the catch-up happens once');
  eq(sentToStats(w).length, 1);
  w.cleanup();
});

test('daily stats: no catch-up for a day the bot was offline, and none after the window', async () => {
  const w = createWorld();
  // Yesterday has no record at all (the bot was down all day).
  eq(await stats.runDailyStatsCheck(w.app, localTime(2026, 5, 15, 0, 30)), false, 'no empty report is posted');
  eq(sentToStats(w).length, 0);

  // A record from three days ago is outside the catch-up window.
  w.store.setPath(`dailyStats.${w.guild.id}.2026-06-12`, { joins: 1, leaves: 0, messages: 5, active: {} });
  eq(await stats.runDailyStatsCheck(w.app, localTime(2026, 5, 15, 5, 0)), false, 'nothing at 05:00');
  eq(sentToStats(w).length, 0);
  w.cleanup();
});

run('daily stats tests');
