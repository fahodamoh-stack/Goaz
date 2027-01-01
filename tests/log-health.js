'use strict';

// Logging health: one room per emitted route, rooms the bot cannot post in are
// not left behind, a stale channel id is repaired instead of failing with
// Unknown Channel (10003) on every event, and a log line always names a person.
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const { ensureLogChannels, verifyLogChannels, LOG_ROOMS, ROUTE_KEYS } = require('../src/logs/logChannels');
const { sendLog } = require('../src/logs/logger');
const { resolveMemberName } = require('../src/logs/memberName');
const { buildCard } = require('../src/logs/card');
const catalog = require('../src/logs/catalog');
const { handlers } = require('../src/logs/events');

const fresh = () => createWorld();

const roomsIn = (w, categoryId) =>
  [...w.guild.channels.cache.values()].filter((ch) => ch.parentId === categoryId && ch.type === 0);

test('every route the build emits has its own room inside the logs category', async () => {
  const w = fresh();
  const category = w.ch('logCategory');
  await ensureLogChannels(w.app, w.guild);

  const ids = new Set();
  const roomRoutes = LOG_ROOMS.flatMap((room) => room.routes);
  for (const route of roomRoutes) {
    const id = w.app.settings.logChannel(route);
    assert(id, `${route} has a room`);
    const room = w.guild.channels.cache.get(id);
    assert(room, `${route} points at a live channel`);
    eq(room.parentId, category.id, `${route} sits in the logs category`);
    eq(room.type, 0, `${route} is a text room`);
    assert(room.name.startsWith('logs-'), `${route} room is named clearly (${room.name})`);
    ids.add(id);
  }
  eq(ids.size, LOG_ROOMS.length, 'no two routes share a room');
  eq(roomsIn(w, category.id).length, LOG_ROOMS.length, 'exactly one room per log type');

  // The eight dispatcher categories and the five legacy senders are covered,
  // plus the general room the logger falls back to.
  for (const key of ['members', 'messages', 'voice', 'actions', 'channels', 'server', 'roles', 'mod']) {
    assert(ROUTE_KEYS.includes(key), `${key} category is routed`);
  }
  for (const key of ['ticketLogs', 'protectionLogs', 'securityLogs', 'moderationLogs', 'bulkDeleteLogs']) {
    assert(ROUTE_KEYS.includes(key), `${key} legacy route is routed`);
  }
  assert(!ROUTE_KEYS.includes('logs'), 'the general room is the logger fallback, not a room made here');
  eq(
    w.app.settings.logChannel('moderationLogs'),
    w.app.settings.logChannel('mod'),
    'mod and moderation share one room',
  );
  w.cleanup();
});

test('a room the bot cannot post in is removed again and reported', async () => {
  const w = fresh();
  const category = w.ch('logCategory');
  const realCreate = w.guild.channels.create.bind(w.guild.channels);
  w.guild.channels.create = async (opts) => {
    const ch = await realCreate(opts);
    if (opts.name === 'logs-voice') {
      ch.permissionsFor = () => ({ has: (p) => p !== 'SendMessages' });
    }
    return ch;
  };

  const r = await ensureLogChannels(w.app, w.guild);
  assert(
    r.failed.some((f) => f.key === 'voice'),
    'the room that cannot be posted in is reported as failed',
  );
  const made = [...w.guild.channels.cache.values()].filter((ch) => ch.name === 'logs-voice');
  eq(made.length, 0, 'the unpostable room is not left behind');
  assert((w.channelsDeleted || []).length === 1, 'the unpostable room was deleted again');
  assert(!w.app.settings.logChannel('voice'), 'its route was not saved');
  eq(roomsIn(w, category.id).length, LOG_ROOMS.length - 1, 'the other rooms are still there');
  w.cleanup();
});

test('a stale id is repaired on the startup check and the new id is saved', async () => {
  const w = fresh();
  const category = w.ch('logCategory');
  // His live failure: the stored channel no longer exists.
  w.store.setPath('settings.logChannels.bulkDeleteLogs', '1585000000000000001');
  w.store.setPath('settings.logChannels.ticketLogs', '1585000000000000002');
  w.store.setPath('settings.logChannels.moderationLogs', '1585000000000000003');

  const r = await verifyLogChannels(w.app, w.guild);
  for (const key of ['bulkDeleteLogs', 'ticketLogs', 'moderationLogs']) {
    const id = w.app.settings.logChannel(key);
    assert(
      id && id !== '1585000000000000001' && id !== '1585000000000000002' && id !== '1585000000000000003',
      `${key} was moved off its stale id`,
    );
    const room = w.guild.channels.cache.get(id);
    assert(room && room.parentId === category.id, `${key} points at a live room in the category`);
  }
  assert(r.repaired.length >= 1, 'the repair ran (one setup pass fixes every stale route at once)');
  eq(r.missing.length, 0, 'nothing is left missing');

  // A second check finds everything healthy and heals nothing.
  const again = await verifyLogChannels(w.app, w.guild);
  eq(again.repaired.length, 0, 'no repair on the second check');
  eq(again.missing.length, 0, 'still nothing missing');
  w.cleanup();
});

test('a log line still lands after its channel disappears, through the release repair', async () => {
  const w = fresh();
  const category = w.ch('logCategory');
  await ensureLogChannels(w.app, w.guild);
  w.app._guildId = w.guild.id; // ready.js sets this; the repair looks the guild up by it
  const roomId = w.app.settings.logChannel('ticketLogs');
  await w.guild.channels.cache.get(roomId).delete();
  assert(!w.guild.channels.cache.get(roomId), 'the room is gone');

  const first = await sendLog(w.app, 'ticketLogs', { content: 'ticket one' });
  assert(first, 'the line was written somewhere');
  const healedId = w.app.settings.logChannel('ticketLogs');
  assert(healedId && healedId !== roomId, 'the route was re-pointed at a new room');
  assert(w.guild.channels.cache.get(healedId), 'the new room exists');
  eq(w.guild.channels.cache.get(healedId).parentId, category.id, 'the new room is in the category');
  eq(w.lastSent(healedId).payload.content, 'ticket one', 'the line landed in the new room');

  const second = await sendLog(w.app, 'ticketLogs', { content: 'ticket two' });
  assert(second, 'the second line went out');
  eq(w.lastSent(healedId).payload.content, 'ticket two', 'it reused the repaired room');
  eq(roomsIn(w, category.id).length, LOG_ROOMS.length, 'no duplicate room was made');
  w.cleanup();
});

test('a route that cannot be repaired writes one warning, not one per event', async () => {
  const w = fresh();
  const category = w.ch('logCategory');
  await ensureLogChannels(w.app, w.guild);
  w.app._guildId = w.guild.id;
  // Nothing to rebuild into and no general room either: every send fails.
  const categoryChannel = w.guild.channels.cache.get(category.id);
  const generalChannel = w.guild.channels.cache.get(w.config.channels.logs);
  w.guild.channels.cache.delete(category.id);
  w.client.channels.cache.delete(category.id);
  w.guild.channels.cache.delete(w.config.channels.logs);
  w.client.channels.cache.delete(w.config.channels.logs);
  w.store.setPath('settings.logChannels.ticketLogs', '1585000000000000010');

  const warnings = [];
  const realWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  let first;
  let second;
  try {
    first = await sendLog(w.app, 'ticketLogs', { content: 'one' });
    second = await sendLog(w.app, 'ticketLogs', { content: 'two' });
  } finally {
    console.warn = realWarn;
  }
  assert(!first && !second, 'nothing could be written');
  const afterTwo = warnings.filter((line) => line.includes('ticketLogs')).length;
  assert(afterTwo >= 1, 'the failure is reported');
  // A third event adds nothing: the same failure is said once per route.
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    await sendLog(w.app, 'ticketLogs', { content: 'three' });
  } finally {
    console.warn = realWarn;
  }
  eq(warnings.filter((line) => line.includes('ticketLogs')).length, afterTwo, 'no warning per event');
  w.guild.channels.cache.set(category.id, categoryChannel);
  if (generalChannel) w.guild.channels.cache.set(generalChannel.id, generalChannel);
  w.cleanup();
});

test('when its own room cannot be made, the line goes to the general log room', async () => {
  const w = fresh();
  await ensureLogChannels(w.app, w.guild);
  w.app._guildId = w.guild.id;
  const realCreate = w.guild.channels.create.bind(w.guild.channels);
  w.guild.channels.create = async (opts) => {
    if (opts.name === 'logs-protection') throw new Error('Missing Permissions');
    return realCreate(opts);
  };
  // The old protection room is gone, its room inside the category is gone too,
  // and the room cannot be made again: the line has to land in the general room.
  const legacy = w.ch('protectionLogs');
  const ownRoomId = w.app.settings.logChannel('protectionLogs');
  for (const id of [legacy.id, ownRoomId]) {
    w.guild.channels.cache.delete(id);
    w.client.channels.cache.delete(id);
  }
  w.store.setPath('settings.logChannels.protectionLogs', legacy.id);

  const sent = await sendLog(w.app, 'protectionLogs', { content: 'anti-nuke fired' });
  assert(sent, 'the line was not dropped');
  const generalId = w.config.channels.logs;
  eq(w.lastSent(generalId).payload.content, 'anti-nuke fired', 'the line landed in the general log room');
  w.cleanup();
});

test('the card names the member: cached, fetched, owner, no nickname, or gone', async () => {
  const w = fresh();
  // The rooms exist first, the way they do on a server that ran /logs.
  await ensureLogChannels(w.app, w.guild);
  const ev = catalog.event('messageDelete');
  const nameIn = async (ctx) => {
    const payload = await buildCard(w.app, ev, { guild: w.guild, ...ctx });
    // The card is a Components V2 row layout: every string the reader sees.
    return JSON.stringify(payload.components[0].toJSON());
  };

  // Cached member with a nickname.
  const cached = w.makeMember('300000000000007001', { name: 'Nickname Person' });
  assert((await nameIn({ member: cached })).includes('Nickname Person'), 'a cached member is named');

  // Joined while the bot was offline: not cached, one fetch finds them.
  const offline = w.makeMember('300000000000007002', { name: 'Late Joiner' });
  w.guild.members.cache.delete(offline.id);
  const realFetch = w.guild.members.fetch;
  w.guild.members.fetch = async (id) => {
    if (id === offline.id) return offline;
    return realFetch(id);
  };
  assert((await nameIn({ member: { id: offline.id } })).includes('Late Joiner'), 'a member fetched by id is named');

  // The guild owner.
  const owner = w.makeMember(w.guild.ownerId, { name: 'Server Owner' });
  assert((await nameIn({ member: owner })).includes('Server Owner'), 'the owner is named');

  // No nickname at all: the username is the name.
  const plain = w.makeMember('300000000000007003', { name: '' });
  assert(
    (await nameIn({ member: plain })).includes('user7003'),
    'a member with no nickname falls back to the username',
  );

  // Left the guild: only the user record is left.
  const gone = '300000000000007004';
  const text = await nameIn({ member: { id: gone } });
  assert(!text.includes('ضيف') && !/guest/i.test(text), 'no placeholder label is ever used');
  assert(text.includes(`<@${gone}>`), 'the mention is still there');

  // A deleted message card carries the name.
  const author = w.makeMember('300000000000007005', { name: 'Writer Person' });
  const msg = w.say(author, w.chat, 'hello');
  await handlers.messageDelete(w.app, msg);
  const room = w.app.settings.logChannel('messages');
  const sent = w.lastSent(room).payload;
  const card = sent.components ? sent.components[0].toJSON() : sent.embeds[0].data;
  assert(JSON.stringify(card).includes('Writer Person'), 'the log card shows the member name');
  w.cleanup();
});

test('resolveMemberName reports null only when nothing resolves, never a label', async () => {
  const w = fresh();
  eq(await resolveMemberName(w.app, w.guild, null), null);
  eq(await resolveMemberName(w.app, w.guild, '300000000000008001'), 'user8001', 'a user fetch is the last resort');
  const member = w.makeMember('300000000000008002', { name: 'Named Member' });
  eq(await resolveMemberName(w.app, w.guild, member), 'Named Member');
  eq(await resolveMemberName(w.app, w.guild, member.id), 'Named Member', 'a bare id resolves too');
  w.cleanup();
});

run('log health');
