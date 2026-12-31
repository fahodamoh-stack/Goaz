'use strict';
// Regression tests for the /artist, /repeat and Spotify playlist features.
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const interactionCreate = require('../src/events/interactionCreate');
const { YouTubeSource } = require('../src/musicbot/music/sources/youtube');
const { GuildPlayer } = require('../src/musicbot/music/player');
const { Track } = require('../src/musicbot/music/track');
const { KeyedLock } = require('../src/musicbot/utils/lock');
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
const track = (t) => new Track({ id: t, title: t, url: `https://x/${t}`, duration: 100 });
const code = async (fn) => {
  try {
    await fn();
    return null;
  } catch (e) {
    return e.code;
  }
};

function player() {
  return new GuildPlayer({
    guildId: 'g',
    config: buildConfig({}, {}),
    logger: log,
    lock: new KeyedLock(),
    settings: {},
    voice: {},
    panel: { schedule() {}, client: null },
    engine: {
      createResource: async (t) => {
        if (t.title.startsWith('bad')) throw new Error('nope');
        return { resource: {}, stop() {} };
      },
      search: async () => [],
    },
    createPlayer: () => ({
      state: { status: 'idle' },
      on() {},
      play() {
        this.state.status = 'playing';
      },
      stop() {
        this.state.status = 'idle';
      },
    }),
  });
}

async function spotify(handler, fn) {
  const real = global.fetch;
  global.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.hostname === 'accounts.spotify.com')
      return { ok: true, json: async () => ({ access_token: 't', expires_in: 3600 }) };
    const [status, body] = handler(u);
    return { ok: status < 400, status, headers: { get: () => '0.01' }, json: async () => body, text: async () => '' };
  };
  try {
    return await fn(
      new YouTubeSource({
        config: { databaseDir: '/tmp/glory-qa', spotifyClientId: 'a', spotifyClientSecret: 'b' },
        logger: log,
      }),
    );
  } finally {
    global.fetch = real;
  }
}
const artistApi = (albumStatus) => (u) => {
  if (u.pathname.endsWith('/artists/A')) return [200, { name: 'N' }];
  if (u.pathname.endsWith('/artists/A/albums')) {
    if (Number(u.searchParams.get('limit')) > 10) return [400, {}];
    return [
      200,
      {
        items: [
          { id: 'new', release_date: '2020' },
          { id: 'old', release_date: '2001' },
        ],
        next: null,
      },
    ];
  }
  const id = u.pathname.split('/').at(-2);
  return [
    albumStatus,
    {
      items: [
        { id: `${id}2`, name: `${id} two`, track_number: 2 },
        { id: `${id}1`, name: `${id} one`, track_number: 1 },
      ],
      next: null,
    },
  ];
};

test('/artist and /repeat reach their handlers through the app router', async () => {
  const w = createWorld();
  for (const commandName of ['artist', 'repeat']) {
    let replies = 0;
    const respond = async () => {
      replies += 1;
    };
    await interactionCreate.execute(w.app, {
      commandName,
      isChatInputCommand: () => true,
      guild: w.guild,
      guildId: w.guild.id,
      channelId: w.chat.id,
      user: w.user.user,
      member: w.user,
      options: { getString: () => null },
      reply: respond,
      deferReply: async () => {},
      editReply: respond,
      followUp: respond,
    });
    eq(replies, 1, `/${commandName} answers`);
  }
  w.cleanup();
});

test('/repeat and /loop without a mode require the same voice channel', async () => {
  for (const name of ['repeat', 'loop']) {
    let cycled = false;
    const services = {
      players: {
        get: () => ({
          connection: { joinConfig: { channelId: 'v' } },
          cycleLoop: async () => {
            cycled = true;
          },
        }),
      },
    };
    const command = require(`../src/musicbot/commands/${name}`);
    eq(
      await code(() => command.execute({ interaction: { member: {}, options: { getString: () => null } }, services })),
      'NO_VOICE',
    );
    assert(!cycled, `${name} must not change the mode`);
  }
});

test('artist tracks: allowed page size, oldest album first, track order kept', async () => {
  await spotify(artistApi(200), async (s) => {
    const r = await s.resolveSpotify('https://open.spotify.com/intl-ar/artist/A');
    eq(
      r.tracks.map((t) => t.title),
      ['old one', 'old two', 'new one', 'new two'],
    );
  });
});

test('API failures are not reported as an empty artist', async () => {
  await spotify(artistApi(429), async (s) => eq(await code(() => s.resolveSpotifyArtist('A')), 'SPOTIFY_API_ERROR'));
});

test('playlist uses the /items endpoint and its response shape', async () => {
  await spotify(
    (u) => {
      if (u.pathname.endsWith('/playlists/P')) return [200, { name: 'Mix' }];
      if (!u.pathname.endsWith('/playlists/P/items')) return [403, {}];
      return [
        200,
        { items: [{ item: { id: '1', name: 'a' } }, { item: null }, { item: { id: '1', name: 'a' } }], next: null },
      ];
    },
    async (s) =>
      eq(
        (await s.resolveSpotifyPlaylist('P')).tracks.map((t) => t.title),
        ['a'],
      ),
  );
});

test('one unplayable track does not stall the queue', async () => {
  const p = player();
  await p.enqueue([track('one'), track('bad'), track('three')]);
  p.audioPlayer.state.status = 'idle';
  await p.handleTrackEnd();
  eq(p.current.title, 'three');
});

test('replay keeps a real Track', async () => {
  const p = player();
  await p.enqueue([track('a')]);
  await p.replay();
  eq(p.current.durationMs, 100000);
});

test('a failed add can be retried; a successful one is rate limited', async () => {
  const p = player();
  eq(await code(() => p.enqueue([track('bad')], { sourceUrl: 'u' })), 'PLAY_FAILED');
  eq(await code(() => p.enqueue([track('good')], { sourceUrl: 'u' })), null);
  eq(await code(() => p.enqueue([track('other')], { sourceUrl: 'u' })), 'DUPLICATE_PLAYLIST');
});

test('/queue page buttons rebuild for the new page instead of reusing stale controls', async () => {
  const queueButton = require('../src/musicbot/buttons/queue');
  const tracks = Array.from({ length: 25 }, (_, n) => ({
    title: `Track ${n + 1}`,
    durationMs: 60000,
    artist: 'Artist',
    requesterId: 'u9',
  }));
  const services = {
    players: {
      get: () => ({ snapshot: () => ({ current: null, elapsedMs: 0, status: 'idle', queue: tracks }) }),
    },
  };
  const staleRow = {
    type: 1,
    components: [
      { type: 2, style: 2, label: 'Previous', custom_id: 'queue:page:0', disabled: true },
      { type: 2, style: 2, label: 'Next', custom_id: 'queue:page:2', disabled: false },
    ],
  };
  const jumpRow = {
    type: 1,
    components: [
      { type: 3, custom_id: 'queue:jump:u1', placeholder: 'Jump to a track', options: [{ label: 'x', value: '0' }] },
    ],
  };
  const click = async (page) => {
    let payload = null;
    const interaction = {
      guildId: 'g',
      customId: `queue:page:${page}`,
      user: { id: 'u1' },
      message: { components: [staleRow, jumpRow] },
      update: async (p) => {
        payload = p;
      },
    };
    await queueButton.handle({ interaction, services });
    const rows = payload.components.map((row) => (row.toJSON ? row.toJSON() : row));
    return {
      payload,
      buttons: rows[0].components,
      rows,
      description: payload.embeds[0].toJSON().description,
      footer: payload.embeds[0].toJSON().footer.text,
    };
  };

  // 25 tracks, eight a page -> four pages.
  const second = await click(2);
  eq(second.footer, 'Glory • Page 2/4 • 25 upcoming • 25:00 total');
  eq(second.buttons[0].custom_id, 'queue:page:1', 'previous on page 2 goes to page 1');
  eq(second.buttons[0].disabled, false, 'previous enabled on page 2');
  eq(second.buttons[1].custom_id, 'queue:page:3', 'next on page 2 goes to page 3');
  eq(second.buttons[1].disabled, false, 'next enabled on page 2');
  eq(second.rows.length, 2, 'page row + jump row');
  eq(second.rows[1].components[0].custom_id, 'queue:jump:u1', 'the jump menu keeps its owner');
  eq(second.rows[1].components[0].options[0].value, '8', 'the jump menu on page 2 starts at the first track of page 2');
  assert(second.description.includes('**9.** Track 9'), 'page 2 starts at track 9');
  assert(!second.description.includes('**1.** Track 1'), 'page 1 tracks are not repeated');

  const last = await click(4);
  eq(last.footer, 'Glory • Page 4/4 • 25 upcoming • 25:00 total');
  eq(last.buttons[1].disabled, true, 'next disabled on the last page');
  eq(last.rows[1].components[0].options[0].value, '24', 'last page menu points at track 25');

  const first = await click(1);
  eq(first.buttons[0].disabled, true, 'previous disabled on page 1');
  assert(first.description.includes('**Now playing**'), 'the queue starts with the now-playing block');
  assert(first.description.includes('-# `1:00` • <@u9>'), 'each line carries length and requester');
});

run('artist-playlist tests');
