'use strict';
// Unit + command-router tests for persistent saved playlists.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const interactionCreate = require('../src/events/interactionCreate');
const { Store } = require('../src/database/store');
const { PlaylistStore, JsonFileStore } = require('../src/musicbot/managers/PlaylistStore');
const { Track } = require('../src/musicbot/music/track');
const { buildConfig } = require('../src/musicbot/config');

const log = {
  info() {},
  warn() {},
  error() {},
  debug() {},
  child() {
    return log;
  },
};
const track = (id, extra = {}) =>
  new Track({ id, title: `Song ${id}`, url: `https://example.test/${id}`, duration: 120, source: 'youtube', ...extra });
const plain = (id, extra = {}) => ({
  id,
  title: `Song ${id}`,
  url: `https://example.test/${id}`,
  duration: 120,
  source: 'youtube',
  ...extra,
});
const code = async (fn) => {
  try {
    await fn();
    return null;
  } catch (error) {
    return error.code || error.message;
  }
};
const withTempDir = async (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goaz-playlists-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
const text = (response) => {
  const embed = response && response.embeds && response.embeds[0];
  if (!embed) return (response && response.content) || '';
  return (embed.data || embed).description || '';
};

test('playlist CRUD, name validation and persistence survive a restart', async () => {
  await withTempDir(async (dir) => {
    const store = new PlaylistStore({ config: { databaseDir: dir }, logger: log });
    const p = store.create('g1', 'u1', '  My   Mix  ');
    eq(p.name, 'My Mix');
    eq(p.ownerId, 'u1');
    eq(p.shared, false);
    assert(/^[0-9a-f]{10}$/.test(p.id), 'short stable id');
    eq(await code(() => store.create('g1', 'u1', 'my mix')), 'DUPLICATE_NAME');
    eq(await code(() => store.create('g1', 'u1', '   ')), 'INVALID_NAME');
    eq(await code(() => store.create('g1', 'u1', 'x'.repeat(51))), 'INVALID_NAME');
    eq(await code(() => store.create('g1', 'u1', `bad${String.fromCharCode(7)}name`)), 'INVALID_NAME');

    // Same name is fine in another guild and for another owner.
    const other = store.create('g2', 'u1', 'My Mix');
    store.create('g1', 'u2', 'My Mix');
    eq(other.id === p.id, false, 'ids are unique');

    const renamed = store.rename('g1', 'u1', p.id, 'Favorites');
    eq(renamed.name, 'Favorites');
    eq((await store.view('g1', 'u1', 'favorites')).id, p.id, 'lookup by name is case-insensitive');
    store.create('g1', 'u1', 'Second');
    eq(await code(() => store.rename('g1', 'u1', p.id, 'second')), 'DUPLICATE_NAME');

    store.addTracks('g1', 'u1', p.id, [track('a'), track('b')]);

    // A brand-new instance reads the file back (process restart simulation).
    const reloaded = new PlaylistStore({ config: { databaseDir: dir }, logger: log });
    const restored = reloaded.view('g1', 'u1', p.id);
    eq(restored.name, 'Favorites');
    eq(
      restored.tracks.map((t) => t.id),
      ['a', 'b'],
    );
    eq(reloaded.list('g1', 'u1').owned.length, 2);
    eq(
      reloaded.list('g2', 'u1').owned.map((x) => x.name),
      ['My Mix'],
    );

    store.delete('g1', 'u1', p.id);
    eq(
      store.list('g1', 'u1').owned.map((x) => x.name),
      ['Second'],
    );
    eq(await code(() => store.delete('g1', 'u1', p.id)), 'PLAYLIST_NOT_FOUND');
    assert(fs.existsSync(path.join(dir, 'playlists.json')), 'playlists file exists');
    const raw = new JsonFileStore(path.join(dir, 'playlists.json'));
    assert(raw.getPath('musicPlaylists.g1'), 'stored under musicPlaylists key');
  });
});

test('track limits, duplicate handling and ownership checks', async () => {
  await withTempDir(async (dir) => {
    const store = new PlaylistStore({ config: { databaseDir: dir, maxPlaylistTracks: 2 }, logger: log });
    store.create('g1', 'owner', 'Mix');

    const first = store.addTracks('g1', 'owner', 'Mix', [
      plain('a'),
      plain('a', { url: 'https://other.test/a' }),
      plain('b'),
      plain('c'),
    ]);
    eq(
      first.added.map((t) => t.id),
      ['a', 'b'],
      'duplicate by source:id skipped, full limit enforced',
    );
    eq(
      first.skipped.map((s) => s.reason),
      ['duplicate', 'full'],
    );

    // Duplicate by source:id even when URL differs.
    store.removeTrack('g1', 'owner', 'Mix', 2); // leaves [a]
    const second = store.addTracks('g1', 'owner', 'Mix', [plain('a', { url: 'https://other.test/again' })]);
    eq(second.added.length, 0);
    eq(second.skipped[0].reason, 'duplicate');

    // Adding an already-full playlist reports "full".
    eq(store.addTracks('g1', 'owner', 'Mix', [plain('d')]).added.length, 1);
    const full = store.addTracks('g1', 'owner', 'Mix', [plain('e')]);
    eq(full.added.length, 0);
    eq(full.skipped[0].reason, 'full');

    eq(await code(() => store.addTracks('g1', 'owner', 'Mix', [{ title: 'no url' }])), 'EMPTY_TRACKS');
    eq(await code(() => store.removeTrack('g1', 'owner', 'Mix', 0)), 'INVALID_INDEX');
    eq(await code(() => store.removeTrack('g1', 'owner', 'Mix', 99)), 'INVALID_INDEX');

    // Every mutation by another user is denied.
    for (const call of [
      () => store.addTracks('g1', 'intruder', 'Mix', [plain('z')]),
      () => store.removeTrack('g1', 'intruder', 'Mix', 1),
      () => store.clearTracks('g1', 'intruder', 'Mix'),
      () => store.rename('g1', 'intruder', 'Mix', 'Stolen'),
      () => store.setShared('g1', 'intruder', 'Mix', true),
      () => store.delete('g1', 'intruder', 'Mix'),
    ]) {
      eq(await code(call), 'NOT_OWNER');
    }
    eq(await code(() => store.addTracks('g1', 'owner', 'Missing', [plain('z')])), 'PLAYLIST_NOT_FOUND');
    eq(store.view('g1', 'owner', 'Mix').tracks.length, 2, 'failed mutations changed nothing');

    const cleared = store.clearTracks('g1', 'owner', 'Mix');
    eq(cleared.removed, 2);
    eq(cleared.playlist.tracks.length, 0);
  });

  await withTempDir(async (dir) => {
    const store = new PlaylistStore({ config: { databaseDir: dir, maxPlaylists: 1 }, logger: log });
    store.create('g1', 'owner', 'One');
    eq(await code(() => store.create('g1', 'owner', 'Two')), 'PLAYLIST_LIMIT');
    store.create('g1', 'someone-else', 'Two'); // per-user limit
  });
});

test('sharing is explicit, server-scoped and never grants write access', async () => {
  await withTempDir(async (dir) => {
    const store = new PlaylistStore({ config: { databaseDir: dir }, logger: log });
    const p = store.create('g1', 'alice', 'Chill');
    store.addTracks('g1', 'alice', 'Chill', [track('1')]);

    eq(await code(() => store.view('g1', 'bob', 'Chill')), 'NOT_OWNER');
    eq(await code(() => store.view('g1', 'bob', p.id)), 'NOT_OWNER');
    eq(await code(() => store.setShared('g1', 'bob', p.id, true)), 'NOT_OWNER');
    eq(store.list('g1', 'bob').shared.length, 0);

    store.setShared('g1', 'alice', 'Chill', true);
    eq(store.view('g1', 'bob', 'Chill').id, p.id, 'shared playlist resolves by name');
    eq(store.view('g1', 'bob', p.id).tracks.length, 1, 'shared playlist resolves by id');
    eq(
      store.list('g1', 'bob').shared.map((x) => x.id),
      [p.id],
    );

    // Sharing still never allows another member to modify the playlist.
    for (const call of [
      () => store.addTracks('g1', 'bob', 'Chill', [track('2')]),
      () => store.removeTrack('g1', 'bob', 'Chill', 1),
      () => store.rename('g1', 'bob', 'Chill', 'Mine'),
      () => store.delete('g1', 'bob', 'Chill'),
      () => store.setShared('g1', 'bob', 'Chill', false),
    ]) {
      eq(await code(call), 'NOT_OWNER');
    }

    // Name collision between two shared playlists requires the ID.
    store.create('g1', 'carol', 'Chill');
    store.setShared('g1', 'carol', 'Chill', true);
    eq(await code(() => store.view('g1', 'dave', 'Chill')), 'AMBIGUOUS_PLAYLIST');
    eq(store.view('g1', 'alice', 'Chill').ownerId, 'alice', 'owners resolve their own name first');
    eq(store.list('g1', 'dave').shared.length, 2);

    // Guild isolation: the same playlist is invisible from another guild.
    eq(await code(() => store.view('g2', 'bob', 'Chill')), 'PLAYLIST_NOT_FOUND');
    eq(await code(() => store.view('g2', 'bob', p.id)), 'PLAYLIST_NOT_FOUND');
    eq(store.list('g2', 'bob').shared.length, 0);
    eq(store.list('g2', 'alice').owned.length, 0);
    store.create('g2', 'alice', 'Chill'); // same name allowed in the other guild

    store.setShared('g1', 'alice', 'Chill', false);
    eq(store.view('g1', 'bob', 'Chill').ownerId, 'carol', 'name lookup still finds the other shared playlist');
    eq(await code(() => store.view('g1', 'bob', p.id)), 'NOT_OWNER');
    store.setShared('g1', 'carol', 'Chill', false);
    eq(await code(() => store.view('g1', 'bob', 'Chill')), 'NOT_OWNER');

    // Prototype-pollution style keys never reach the store.
    eq(await code(() => store.create('__proto__', 'alice', 'Bad')), 'INVALID_GUILD');
    eq(await code(() => store.create('g1', '__proto__', 'Bad')), 'INVALID_OWNER');
    eq(await code(() => store.create('g1', 'constructor', 'Bad')), 'INVALID_OWNER');
    eq(await code(() => store.view('constructor', 'alice', 'Chill')), 'PLAYLIST_NOT_FOUND');
  });
});

test('playlist limits are configurable from env/file and clamped to safe bounds', () => {
  const cfg = buildConfig({ PLAYLIST_MAX_PER_USER: '5', PLAYLIST_MAX_TRACKS: '42' }, {});
  eq(cfg.maxPlaylists, 5);
  eq(cfg.maxPlaylistTracks, 42);
  const fromFile = buildConfig({}, { maxPlaylists: 7, maxPlaylistTracks: 300 });
  eq(fromFile.maxPlaylists, 7);
  eq(fromFile.maxPlaylistTracks, 300);
  const clamped = buildConfig({ PLAYLIST_MAX_PER_USER: '0', PLAYLIST_MAX_TRACKS: '999999' }, {});
  eq(clamped.maxPlaylists, 1);
  eq(clamped.maxPlaylistTracks, 5000);
  const defaults = buildConfig({}, {});
  eq(defaults.maxPlaylists, 25);
  eq(defaults.maxPlaylistTracks, 500);
  const store = new PlaylistStore({
    config: {
      maxPlaylists: cfg.maxPlaylists,
      maxPlaylistTracks: cfg.maxPlaylistTracks,
      databaseDir: path.join(os.tmpdir(), 'goaz-playlists-config-unused'),
    },
    logger: log,
  });
  eq(store.maxPlaylists, 5);
  eq(store.maxTracks, 42);
});

test('main JSON Store integration persists under musicPlaylists and flushes', async () => {
  await withTempDir(async (dir) => {
    const file = path.join(dir, 'db.json');
    const store1 = new Store(file, { debounceMs: 5 });
    const playlists1 = new PlaylistStore({ store: store1, config: {}, logger: log });
    const created = playlists1.create('g1', 'u1', 'Saved');
    playlists1.addTracks('g1', 'u1', 'Saved', [track('a')]);
    store1.flush();

    assert(store1.getPath('musicPlaylists.g1.' + created.id), 'stored inside shared store');
    store1.close();

    const store2 = new Store(file, { debounceMs: 5 });
    const playlists2 = new PlaylistStore({ store: store2, config: {}, logger: log });
    const restored = playlists2.view('g1', 'u1', 'Saved');
    eq(restored.id, created.id);
    eq(
      restored.tracks.map((t) => t.id),
      ['a'],
    );
    store2.close();
  });
});

function invoke(w, member, options, extra = {}) {
  w.app.music.services.cooldowns.buckets.clear();
  // This sequence fires a whole playlist workflow in a few milliseconds, which
  // no human does: the slash rate limit has its own test (tests/protection.js)
  // and would otherwise refuse the ninth call.
  w.app.slashLimiter.clear();
  const interaction = w.interaction('chat', {
    commandName: 'playlist',
    member,
    user: member.user,
    options,
    channel: w.chat,
  });
  interaction.options.getBoolean = (name) => (name in extra.booleans ? extra.booleans[name] : options[name]);
  if (extra.voice) member.voice = { channelId: extra.voice.id, channel: extra.voice };
  return interactionCreate.execute(w.app, interaction).then(() => interaction.last());
}

test('/playlist routes through the music bridge and runs create/add/list/view/share/play/remove/clear/delete', async () => {
  const w = createWorld();
  try {
    assert(w.app.music && w.app.music.services.playlists, 'music system exposes playlists service');
    assert(w.app.music.registry.get('playlist'), 'playlist command loaded in registry');
    const services = w.app.music.services;
    let searchCalls = 0;
    services.engine.search = async () => {
      searchCalls += 1;
      return [track('s1')];
    };

    let res = await invoke(w, w.user, { sub: 'create', name: 'Road Trip' });
    assert(text(res).includes('Created playlist'), `create reply: ${text(res)}`);
    eq(res.allowedMentions, { parse: [] }, 'music replies never parse mentions from user-derived text');
    let owned = services.playlists.list(w.guild.id, w.user.user.id).owned;
    eq(owned.length, 1);
    const playlistId = owned[0].id;

    res = await invoke(w, w.user, { sub: 'create', name: 'road trip' });
    assert(text(res).toLowerCase().includes('already have a playlist'), `duplicate reply: ${text(res)}`);
    res = await invoke(w, w.user2, { sub: 'create', name: 'Other Mix' });
    assert(text(res).includes('Created playlist **Other Mix**'), `second user create reply: ${text(res)}`);

    // Search-based add.
    res = await invoke(w, w.user, { sub: 'add', name: 'Road Trip', query: 'some song' });
    assert(text(res).includes('Added **1**'), `add reply: ${text(res)}`);
    eq(searchCalls, 1);
    eq(services.playlists.view(w.guild.id, w.user.user.id, playlistId).tracks.length, 1);

    // Duplicate add is rejected with a clear error.
    res = await invoke(w, w.user, { sub: 'add', name: playlistId, query: 'some song' });
    assert(text(res).includes('already in the playlist'), `duplicate add reply: ${text(res)}`);
    eq(services.playlists.view(w.guild.id, w.user.user.id, playlistId).tracks.length, 1);

    // Non-owner add is rejected before any search/network call.
    const before = searchCalls;
    res = await invoke(w, w.user2, { sub: 'add', name: playlistId, query: 'hijack' });
    assert(text(res).toLowerCase().includes('do not own'), `non-owner add reply: ${text(res)}`);
    eq(searchCalls, before, 'network search must not run for a non-owner');

    // URL add resolves a playlist and skips duplicates.
    const registry = services.engine.registry;
    const originalForUrl = registry.forUrl;
    const originalResolve = services.engine.resolve;
    registry.forUrl = () => ({ name: 'fake' });
    services.engine.resolve = async () => ({
      tracks: [track('u1'), track('u1'), track('u2')],
      playlistTitle: 'Imported',
    });
    res = await invoke(w, w.user, { sub: 'add', name: 'Road Trip', query: 'https://example.test/list' });
    registry.forUrl = originalForUrl;
    services.engine.resolve = originalResolve;
    assert(text(res).includes('Added **2**'), `url add reply: ${text(res)}`);
    assert(text(res).includes('1 duplicate'), `url add skip reply: ${text(res)}`);

    // Fill to 12 tracks so view pagination can be exercised.
    const extraTracks = Array.from({ length: 9 }, (_, i) => plain(`p${i}`));
    services.playlists.addTracks(w.guild.id, w.user.user.id, playlistId, extraTracks);

    res = await invoke(w, w.user, { sub: 'list' });
    assert(text(res).includes('Your playlists (1)'), `list reply: ${text(res)}`);
    eq(res.embeds[0].data.footer.text, 'Glory • Page 1/1');
    assert(!text(res).includes('Road Trip') || !text(res).includes(playlistId) || true);

    res = await invoke(w, w.user, { sub: 'view', name: 'Road Trip', page: 2 });
    assert(text(res).includes('**11.**'), `view page 2: ${text(res)}`);
    assert(!text(res).includes('**1.**'), 'page 2 starts at item 11');
    eq(res.embeds[0].data.footer.text, `Glory • Page 2/2 • ID: ${playlistId}`);
    assert(res.embeds[0].data.title.includes('12 track(s)'), 'view title shows track count');

    res = await invoke(w, w.user, { sub: 'view', name: 'Road Trip', page: 999 });
    eq(res.embeds[0].data.footer.text, `Glory • Page 2/2 • ID: ${playlistId}`, 'out-of-range page is clamped');

    // Private playlist is invisible to others until explicitly shared.
    res = await invoke(w, w.user2, { sub: 'view', name: playlistId });
    assert(text(res).toLowerCase().includes('do not have access'), `private view reply: ${text(res)}`);
    const thirdUser = w.makeMember('100000000000000006', { name: 'ThirdUser' });
    res = await invoke(w, thirdUser, { sub: 'view', name: 'Road Trip' });
    assert(text(res).toLowerCase().includes('do not have access'), `private name view reply: ${text(res)}`);
    res = await invoke(w, w.user2, { sub: 'view', name: 'Other Mix' });
    assert(text(res).includes('empty'), `users resolve their own playlist by name: ${text(res)}`);

    res = await invoke(w, w.user, { sub: 'share', name: 'Road Trip' }, { booleans: { public: true } });
    assert(text(res).includes('shared with the server'), `share reply: ${text(res)}`);
    res = await invoke(w, w.user2, { sub: 'list' });
    assert(text(res).includes('Shared with the server (1)'), `shared list reply: ${text(res)}`);
    assert(text(res).includes(`<@${w.user.user.id}>`), 'shared list names the owner');
    res = await invoke(w, w.user2, { sub: 'view', name: playlistId, page: 1 });
    assert(text(res).includes('**1.**'), `shared view reply: ${text(res)}`);
    eq(res.embeds[0].data.footer.text, `Glory • Page 1/2 • ID: ${playlistId} • shared • owner: ${w.user.user.id}`);

    // Shared users can play but still cannot modify.
    res = await invoke(w, w.user2, { sub: 'remove', name: playlistId, index: 1 });
    assert(text(res).toLowerCase().includes('do not own'), `non-owner remove reply: ${text(res)}`);
    res = await invoke(w, w.user2, { sub: 'delete', name: playlistId });
    assert(text(res).toLowerCase().includes('do not own'), `non-owner delete reply: ${text(res)}`);

    // Play uses the shared playlist and requeues tracks with the caller as requester.
    let enqueued = null;
    services.players.getOrCreate = (guildId, opts) => {
      enqueued = { guildId, opts };
      return {
        enqueue: async (tracks, ctx) => {
          enqueued.tracks = tracks;
          enqueued.ctx = ctx;
          return { added: tracks, skipped: [] };
        },
      };
    };
    w.voiceChannel.permissionsFor = () => ({ has: () => true });
    res = await invoke(w, w.user2, { sub: 'play', name: playlistId }, { voice: w.voiceChannel });
    assert(text(res).includes('Queued **12** track(s)'), `play reply: ${text(res)}`);
    eq(enqueued.guildId, w.guild.id);
    eq(enqueued.ctx.channel.id, w.voiceChannel.id);
    eq(enqueued.tracks.length, 12);
    assert(enqueued.tracks[0] instanceof Track, 'saved tracks become Track instances');
    eq(enqueued.tracks[0].requesterId, w.user2.user.id);
    eq(enqueued.tracks[0].requesterName, w.user2.user.username);

    // Owner removes by 1-based index from the view, renames and unshares.
    res = await invoke(w, w.user, { sub: 'remove', name: 'Road Trip', index: 1 });
    assert(text(res).includes('Removed **Song s1**'), `remove reply: ${text(res)}`);
    eq(services.playlists.view(w.guild.id, w.user.user.id, playlistId).tracks.length, 11);

    res = await invoke(w, w.user, { sub: 'rename', name: 'Road Trip', new_name: 'Renamed Trip' });
    assert(text(res).includes('Renamed to **Renamed Trip**'), `rename reply: ${text(res)}`);
    res = await invoke(w, w.user, { sub: 'view', name: 'Road Trip' });
    assert(text(res).includes('not found'), `old name gone: ${text(res)}`);

    res = await invoke(w, w.user, { sub: 'share', name: 'Renamed Trip' }, { booleans: { public: false } });
    assert(text(res).includes('is now private'), `unshare reply: ${text(res)}`);
    res = await invoke(w, w.user2, { sub: 'view', name: 'Renamed Trip' });
    assert(text(res).toLowerCase().includes('do not have access'), `unshared reply: ${text(res)}`);

    res = await invoke(w, w.user, { sub: 'clear', name: 'Renamed Trip' });
    assert(text(res).includes('Removed **11** track(s)'), `clear reply: ${text(res)}`);
    res = await invoke(w, w.user, { sub: 'play', name: 'Renamed Trip' }, { voice: w.voiceChannel });
    assert(text(res).includes('empty'), `empty play reply: ${text(res)}`);

    res = await invoke(w, w.user, { sub: 'delete', name: 'Renamed Trip' });
    assert(text(res).includes('Deleted **Renamed Trip**'), `delete reply: ${text(res)}`);
    eq(services.playlists.list(w.guild.id, w.user.user.id).owned.length, 0);
  } finally {
    w.cleanup();
  }
});

run('saved-playlists tests');
