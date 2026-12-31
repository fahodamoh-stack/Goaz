'use strict';

// Periodic cache sweep (src/systems/cacheSweeper.js):
// - config block, clamping and validation
// - what a sweep frees (message/member/presence/user caches, stale timers)
// - the guard: live games, open tickets and temp voice rooms are never touched
// - nothing persistent is written, gc is optional, the log line is one line
// - the owner-only manual command
const { Collection } = require('discord.js');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld, ROOT } = require('./helpers/mocks');
const { loadConfig, validateConfig } = require('../src/utils/config');
const {
  CacheSweeper,
  startCacheSweeper,
  normalizeOptions,
  summaryLine,
  formatBytes,
  DEFAULTS,
} = require('../src/systems/cacheSweeper');
const messageCreate = require('../src/events/messageCreate');
const start = require('../start');

const config = loadConfig(ROOT);

function newWorld(options = {}) {
  const w = createWorld();
  w.app.cacheSweeper = new CacheSweeper(w.app, options);
  return w;
}

const silent = (sweeper) => {
  sweeper.log = () => {};
  return sweeper;
};

const channelWithMessages = (w, key, count = 3) => {
  const ch = w.ch(key);
  ch.messages.cache = new Map();
  for (let i = 0; i < count; i += 1) ch.messages.cache.set(`m${i}`, { id: `m${i}` });
  return ch;
};

const longTimer = () => {
  const t = setTimeout(() => {}, 60 * 60 * 1000);
  if (typeof t.unref === 'function') t.unref();
  return t;
};

test('cacheSweep config: shipped defaults are valid and sane', () => {
  eq(validateConfig(config), [], 'config.json validates with the cacheSweep block');
  const block = config.cacheSweep;
  assert(block && typeof block === 'object', 'cacheSweep block exists');
  eq(block.enabled, true, 'the sweep is on by default');
  eq(block.intervalMinutes, 30, 'default interval is 30 minutes');
  eq(normalizeOptions(block).memberCacheLimit, block.memberCacheLimit);
});

test('cacheSweep config: bad values are reported, not silently accepted', () => {
  const withBlock = (cacheSweep) => validateConfig({ ...config, cacheSweep });
  assert(
    withBlock({ intervalMinutes: 1 }).some((p) => p.includes('cacheSweep.intervalMinutes')),
    'an interval under 5 minutes is a config problem',
  );
  assert(
    withBlock({ intervalMinutes: 12.5 }).some((p) => p.includes('cacheSweep.intervalMinutes')),
    'a fractional interval is a config problem',
  );
  assert(
    withBlock({ memberCacheLimit: 5 }).some((p) => p.includes('cacheSweep.memberCacheLimit')),
    'a member cap under 100 is a config problem',
  );
  assert(
    withBlock({ enabled: 'yes' }).some((p) => p.includes('cacheSweep.enabled')),
    'a non-boolean switch is a config problem',
  );
  assert(
    withBlock('on').some((p) => p === 'cacheSweep must be an object'),
    'a non-object block is a config problem',
  );
});

test('cacheSweep options: numbers are clamped so a hand-edited config cannot hammer the host', () => {
  const clamped = normalizeOptions({ intervalMinutes: 0, memberCacheLimit: 1, forceGc: 'yes' });
  eq(clamped.intervalMinutes, 5, 'interval clamps up to the 5 minute floor');
  eq(clamped.memberCacheLimit, 100, 'member cap clamps up to the floor');
  eq(clamped.forceGc, DEFAULTS.forceGc, 'a non-boolean keeps the default');
  eq(normalizeOptions({ intervalMinutes: 100000 }).intervalMinutes, 1440, 'interval clamps down to a day');
  eq(normalizeOptions(undefined).intervalMinutes, DEFAULTS.intervalMinutes, 'no block uses the defaults');
});

test('sweep frees message caches but keeps channels with a live session', async () => {
  const w = newWorld({ memberCacheLimit: 100 });
  const chat = channelWithMessages(w, 'chat', 4);
  const ticketChannel = channelWithMessages(w, 'ticketPanel', 2);
  const gameChannel = channelWithMessages(w, 'logs', 5);
  const room = channelWithMessages(w, 'voice247', 2);

  w.app.tickets.records.set(ticketChannel.id, {
    schemaVersion: 3,
    channelId: ticketChannel.id,
    guildId: w.guild.id,
    userId: '100000000000000101',
    type: 'support',
    status: 'open',
  });
  w.app.games.engine.sessions.set(`${w.guild.id}:g1`, {
    guildId: w.guild.id,
    sessionId: 'g1',
    channelId: gameChannel.id,
    ownerId: '100000000000000102',
    players: ['100000000000000102'],
    status: 'active',
  });
  w.app.tempVoice.saveRecord({ channelId: room.id, guildId: w.guild.id, ownerId: '100000000000000103', trusted: [] });

  const report = await silent(w.app.cacheSweeper).sweep({ reason: 'test' });

  eq(chat.messages.cache.size, 0, 'a plain channel message cache is cleared');
  eq(report.freed.messages, 4, 'only the plain channel counted as freed');
  eq(ticketChannel.messages.cache.size, 2, 'an open ticket channel keeps its messages');
  eq(gameChannel.messages.cache.size, 5, 'a live game channel keeps its messages');
  eq(room.messages.cache.size, 2, 'a temp voice room keeps its messages');
  eq(report.skipped.tickets, 1);
  eq(report.skipped.games, 1);
  eq(report.skipped.rooms, 1);
});

test('sweep prunes members beyond the cap and never drops anyone in a live session', async () => {
  const w = newWorld({ memberCacheLimit: 100 });
  // Kept members are created first so the prune loop meets them before the cap.
  const owner = w.makeMember(w.guild.ownerId, { name: 'owner' });
  const inGame = w.makeMember('100000000000001001', { name: 'gamer' });
  const ticketUser = w.makeMember('100000000000001002', { name: 'ticketuser' });
  const roomOwner = w.makeMember('100000000000001003', { name: 'roomowner' });
  const inVoice = w.makeMember('100000000000001004', { name: 'voiceuser' });
  inVoice.voice.channelId = w.ch('voice247').id;
  for (let i = 0; i < 130; i += 1) w.makeMember(`1000000000000020${String(i).padStart(2, '0')}`, { name: `m${i}` });

  w.app.games.engine.sessions.set(`${w.guild.id}:g2`, {
    guildId: w.guild.id,
    sessionId: 'g2',
    channelId: w.ch('logs').id,
    ownerId: inGame.id,
    players: [inGame.id],
    status: 'lobby',
  });
  w.app.tickets.records.set(w.ch('chat').id, {
    channelId: w.ch('chat').id,
    guildId: w.guild.id,
    userId: ticketUser.id,
    status: 'open',
  });
  w.app.tempVoice.saveRecord({ channelId: w.ch('voice247').id, guildId: w.guild.id, ownerId: roomOwner.id });

  const before = w.guild.members.cache.size;
  const report = await silent(w.app.cacheSweeper).sweep({ reason: 'test' });
  const after = w.guild.members.cache.size;

  eq(after, 100, 'the member cache is pruned down to the configured cap');
  eq(report.freed.members, before - 100);
  assert(w.guild.members.cache.has(inGame.id), 'a player in a live game stays cached');
  assert(w.guild.members.cache.has(ticketUser.id), 'the user of an open ticket stays cached');
  assert(w.guild.members.cache.has(roomOwner.id), 'the owner of a temp voice room stays cached');
  assert(w.guild.members.cache.has(inVoice.id), 'a member sitting in voice stays cached');
  assert(w.guild.members.cache.has(w.bot.id), 'the bot itself stays cached');
  assert(w.guild.members.cache.has(owner.id), 'the guild owner stays cached');
});

test('sweep clears presences and orphaned users, and leaves the store untouched', async () => {
  const w = newWorld({ memberCacheLimit: 100 });
  w.guild.presences = { cache: new Collection() };
  const kept = w.makeMember('100000000000003001', { name: 'kept' });
  w.guild.presences.cache.set(kept.id, { user: { id: kept.id } });
  w.guild.presences.cache.set('100000000000003999', { user: { id: '100000000000003999' } });
  w.client.users.cache.set('100000000000003999', { id: '100000000000003999', bot: false });
  w.app.games.engine.sessions.set(`${w.guild.id}:g3`, {
    guildId: w.guild.id,
    sessionId: 'g3',
    channelId: w.ch('logs').id,
    ownerId: kept.id,
    players: [kept.id],
    status: 'active',
  });

  const storeBefore = JSON.stringify(w.store.data);
  const report = await silent(w.app.cacheSweeper).sweep({ reason: 'test' });

  assert(w.guild.presences.cache.has(kept.id), 'the presence of a live-game player is kept');
  eq(w.guild.presences.cache.has('100000000000003999'), false, 'an unneeded presence is dropped');
  eq(w.client.users.cache.has('100000000000003999'), false, 'an orphaned user entry is dropped');
  eq(report.freed.presences, 1);
  assert(report.freed.users >= 1);
  eq(JSON.stringify(w.store.data), storeBefore, 'a sweep never writes to the store');
});

test('sweep drops only timers whose game, ticket or room is gone', async () => {
  const w = newWorld({ memberCacheLimit: 100 });
  const live = w.ch('chat');
  const gone = w.ch('logs');

  // tickets: open (keep), closed with a live channel (keep), orphan (drop)
  w.app.tickets.records.set(live.id, { channelId: live.id, guildId: w.guild.id, userId: '1', status: 'open' });
  w.app.tickets.deleteTimers.set(live.id, longTimer());
  const closed = w.ch('moderationLogs');
  w.app.tickets.records.set(closed.id, { channelId: closed.id, guildId: w.guild.id, userId: '2', status: 'closed' });
  w.app.tickets.deleteTimers.set(closed.id, longTimer());
  const orphan = '100000000000004001';
  w.app.tickets.expireTimers.set(orphan, longTimer());

  // games: a timer with a session (keep) and one without (drop)
  const sessionKey = `${w.guild.id}:g4`;
  w.app.games.engine.sessions.set(sessionKey, {
    guildId: w.guild.id,
    sessionId: 'g4',
    channelId: live.id,
    ownerId: '3',
    players: ['3'],
    status: 'active',
  });
  w.app.games.engine.timers.set(sessionKey, longTimer());
  w.app.games.engine.timers.set(`${w.guild.id}:dead`, longTimer());

  // temp voice: a room that still exists (keep) and a record whose channel is gone (drop)
  w.app.tempVoice.saveRecord({ channelId: gone.id, guildId: w.guild.id, ownerId: '4', expiresAt: Date.now() + 60000 });
  w.app.tempVoice.timers.set(gone.id, longTimer());
  w.app.tempVoice.saveRecord({ channelId: '100000000000004002', guildId: w.guild.id, ownerId: '5' });
  w.app.tempVoice.timers.set('100000000000004002', longTimer());

  const report = await silent(w.app.cacheSweeper).sweep({ reason: 'test' });

  assert(w.app.tickets.deleteTimers.has(live.id), 'an open ticket keeps its timers');
  assert(w.app.tickets.deleteTimers.has(closed.id), 'a closed ticket that still has a channel keeps its delete timer');
  eq(w.app.tickets.expireTimers.has(orphan), false, 'a timer with no ticket record is dropped');
  assert(w.app.games.engine.timers.has(sessionKey), 'a live game keeps its timer');
  eq(w.app.games.engine.timers.has(`${w.guild.id}:dead`), false, 'a timer with no session is dropped');
  assert(w.app.tempVoice.timers.has(gone.id), 'an existing temp voice room keeps its expiry timer');
  eq(w.app.tempVoice.timers.has('100000000000004002'), false, 'a room record whose channel is gone loses its timer');
  eq(report.freed.timers, 3);
});

test('sweep clears rebuildable image caches and expired music sessions', async () => {
  const w = newWorld({ memberCacheLimit: 100 });
  const draw = require('../src/utils/draw');
  const rankCard = require('../src/systems/rankCard');
  w.app.assets.imageCache.set('assets/x.png', { image: {}, bytes: 10 });
  w.app.assets._cacheBytes = 10;
  w.app.cooldowns.map.set('1:ping', Date.now() - 1000);
  if (w.app.music?.services) {
    w.app.music.services.searchSessions.sessions.set('s1', { id: 's1', expiresAt: Date.now() - 1000 });
    w.app.music.services.cooldowns.buckets.set('1:play', Date.now() - 1000);
  }

  const report = await silent(w.app.cacheSweeper).sweep({ reason: 'test' });

  eq(w.app.assets.imageCache.size, 0, 'decoded asset images are dropped');
  eq(w.app.cooldowns.map.size, 0, 'expired cooldown entries are dropped');
  assert(report.freed.caches >= 1, 'the report counts the caches it touched');
  eq(typeof draw.clearAvatarCache, 'function', 'the avatar cache exposes a clear hook');
  eq(
    typeof rankCard.clearEmojiImages,
    'undefined',
    'the text rank card keeps no emoji image cache, so there is nothing to clear',
  );
  if (w.app.music?.services) {
    eq(w.app.music.services.searchSessions.size, 0, 'expired music search sessions are dropped');
    eq(w.app.music.services.cooldowns.buckets.size, 0, 'expired music cooldowns are dropped');
  }
});

test('forced gc runs only when the runtime exposes it', async () => {
  const w = newWorld({ memberCacheLimit: 100 });
  const sweeper = silent(w.app.cacheSweeper);

  const original = global.gc;
  try {
    delete global.gc;
    const without = await sweeper.sweep({ reason: 'test' });
    eq(without.gc, false, 'no global.gc means the sweep skips collection silently');

    let calls = 0;
    global.gc = () => {
      calls += 1;
    };
    const withGc = await sweeper.sweep({ reason: 'test' });
    eq(withGc.gc, true, 'global.gc is called when it exists');
    eq(calls, 1);

    const off = new CacheSweeper(w.app, { forceGc: false });
    off.log = () => {};
    eq((await off.sweep({ reason: 'test' })).gc, false, 'forceGc=false never collects');
  } finally {
    if (original) global.gc = original;
    else delete global.gc;
  }
});

test('the summary is one line with the freed counts and heap before -> after', async () => {
  const w = newWorld({ memberCacheLimit: 100 });
  channelWithMessages(w, 'chat', 2);
  const report = await silent(w.app.cacheSweeper).sweep({ reason: 'test' });
  const line = summaryLine(report);

  assert(!line.includes('\n'), 'the summary is a single line');
  assert(line.startsWith('[cache-sweep] reason=test'), 'the summary names the reason');
  assert(line.includes('messages=2'), 'the summary reports freed messages');
  assert(/heap [\d.]+MB -> [\d.]+MB/.test(line), 'the summary shows heap before and after');
  assert(line.includes('skipped games='), 'the summary reports what it skipped');
  assert(/gc=(on|off)/.test(line), 'the summary says whether gc ran');
  eq(formatBytes(1024 * 1024), '1MB');
  eq(formatBytes(null), 'n/a');
});

test('a sweep never throws, even on a half-built app', async () => {
  const empty = new CacheSweeper({}, {});
  empty.log = () => {};
  const report = await empty.sweep({ reason: 'bare' });
  eq(report.freed.messages, 0);
  eq(report.errors, []);
  assert(report.heapBefore && report.heapAfter, 'heap numbers come from process.memoryUsage');
});

test('the interval starts, stops, and stays off when disabled', () => {
  const w = newWorld({ memberCacheLimit: 100 });
  const on = new CacheSweeper(w.app, { enabled: true, intervalMinutes: 5 });
  eq(on.running, false);
  eq(on.start(), true);
  eq(on.running, true);
  assert(w.app.timers.includes(on.timer), 'the sweep timer is tracked for shutdown');
  eq(on.start(), true, 'starting twice keeps one timer');
  eq(on.stop(), true);
  eq(on.running, false);
  eq(w.app.timers.includes(on.timer), false);

  const off = new CacheSweeper(w.app, { enabled: false });
  eq(off.start(), false, 'a disabled sweep never schedules');
  eq(off.running, false);
});

test('startCacheSweeper wires the app from config and honours the switch', () => {
  const w = newWorld({ memberCacheLimit: 100 });
  const wired = startCacheSweeper(w.app);
  assert(w.app.cacheSweeper === wired, 'the sweeper is reachable as app.cacheSweeper');
  eq(wired.options.intervalMinutes, config.cacheSweep.intervalMinutes);
  eq(wired.running, true);
  wired.stop();

  const disabledApp = { ...w.app, config: { ...w.config, cacheSweep: { ...config.cacheSweep, enabled: false } } };
  const off = startCacheSweeper(disabledApp);
  eq(off.running, false, 'enabled=false in config.json leaves the sweep off');
});

test('.sweep is owner-only and reports the sweep line', async () => {
  const w = newWorld({ memberCacheLimit: 100 });
  const owner = w.makeMember(w.guild.ownerId, { name: 'owner' });
  const member = w.makeMember('100000000000005001', { name: 'member' });
  const channel = w.ch('chat');

  w.app.cooldowns.clear();
  await messageCreate.execute(w.app, w.say(member, channel, '.sweep'));
  const denied = w.lastSent(channel.id);
  eq(denied.payload.content, "You don't have permission!", 'a non-owner is refused');

  w.app.cooldowns.clear();
  await messageCreate.execute(w.app, w.say(owner, channel, '.sweep'));
  const allowed = w.lastSent(channel.id);
  assert(allowed.payload.content.includes('[cache-sweep]'), 'the owner gets the sweep summary');
  assert(allowed.payload.content.includes('reason=manual'), 'the manual sweep is labelled as such');

  w.app.cooldowns.clear();
  await messageCreate.execute(w.app, w.say(owner, channel, '.cachesweep'));
  assert(w.lastSent(channel.id).payload.content.includes('[cache-sweep]'), 'the alias works too');
});

test('start.js exposes gc only on request, once', () => {
  eq(start.wantsGcExposure({ GLORY_EXPOSE_GC: '1' }, false), true, 'GLORY_EXPOSE_GC=1 asks for --expose-gc');
  eq(start.wantsGcExposure({ GLORY_EXPOSE_GC: 'true' }, false), true, 'the word form works');
  eq(start.wantsGcExposure({}, false), false, 'it is off by default');
  eq(start.wantsGcExposure({ GLORY_EXPOSE_GC: '1', GLORY_GC_REEXEC: '1' }, false), false, 'it never re-executes twice');
  eq(start.wantsGcExposure({ GLORY_EXPOSE_GC: '1' }, true), false, 'nothing to do when gc is already exposed');
});

run('cache-sweeper tests');
