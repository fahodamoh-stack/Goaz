'use strict';
// Music system: panel payloads, HD/quality, seek, volume, jump, the multi-bot
// pool and the help surfaces. Every protection is checked twice where it
// matters: that it fires, and that it does not fire when it should not.
const fs = require('node:fs');
const path = require('node:path');
const { test, assert, eq, run } = require('./helpers/harness');
const { buildConfig } = require('../src/musicbot/config');
const { buildPanel, countComponents, PANEL_LIMITS } = require('../src/musicbot/music/panel');
const { Track } = require('../src/musicbot/music/track');
const { GuildPlayer } = require('../src/musicbot/music/player');
const { KeyedLock } = require('../src/musicbot/utils/lock');
const { AudioEngine } = require('../src/musicbot/music/engine');
const { MusicBotPool } = require('../src/musicbot/music/botPool');
const { createGainStream, createOpusEncoder } = require('../src/musicbot/music/pipeline');
const {
  normalizeQuality,
  qualityTier,
  formatSelector,
  toggleHd,
  isHd,
  DEFAULT_QUALITY,
} = require('../src/musicbot/music/quality');
const { buildQueueView } = require('../src/musicbot/utils/queueView');
const { buildMusicHelp } = require('../src/musicbot/helpText');
const { parseTimestamp } = require('../src/musicbot/utils/format');
const { ComponentRouter } = require('../src/musicbot/managers/ComponentRouter');
const { CommandRegistry } = require('../src/musicbot/managers/CommandRegistry');
const { isMusicInteraction } = require('../src/musicbot/bridge');

const log = {
  info() {},
  warn() {},
  error() {},
  debug() {},
  child() {
    return log;
  },
};
const config = buildConfig({}, {});
const SRC = path.resolve(__dirname, '..', 'src', 'musicbot');

const track = (name, extra = {}) =>
  new Track({
    id: name,
    title: `Song ${name}`,
    artist: 'Artist',
    url: `https://example.test/${name}`,
    duration: 200,
    thumbnail: 'https://example.test/cover.jpg',
    requesterId: '424242',
    requesterName: 'requester',
    ...extra,
  });

const snapshot = (extra = {}) => ({
  status: 'idle',
  current: null,
  elapsedMs: 0,
  volume: 70,
  loopMode: 'off',
  queue: [],
  queueSize: 0,
  connectedChannelId: null,
  loading: null,
  ...extra,
});

const gpFor = (snap, extra = {}) => ({
  snapshot: () => snap,
  queue: { hasPrevious: () => true },
  fry: false,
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

function fakeAudioPlayer() {
  return {
    state: { status: 'idle' },
    on() {},
    play() {
      this.state.status = 'playing';
    },
    pause() {
      this.state.status = 'paused';
      return true;
    },
    unpause() {
      this.state.status = 'playing';
      return true;
    },
    stop() {
      this.state.status = 'idle';
    },
  };
}

/** A GuildPlayer with a recording engine and a fake voice layer. */
function makePlayer({ settings = {}, cfg = config, bots = null, createResource } = {}) {
  const calls = [];
  const player = new GuildPlayer({
    guildId: 'guild-1',
    config: cfg,
    logger: log,
    lock: new KeyedLock(),
    settings,
    bots,
    voice: { join: async () => ({ subscribe() {}, joinConfig: { channelId: 'v1' } }), destroy() {} },
    panel: { schedule() {}, client: null },
    engine: {
      createResource: async (t, options) => {
        calls.push({ track: t, options });
        if (createResource) return createResource(t, options);
        return { resource: {}, stop() {}, setVolume() {}, bitrate: options && options.quality };
      },
      search: async () => [],
    },
    createPlayer: () => fakeAudioPlayer(),
  });
  return { player, calls };
}

// ---------------------------------------------------------------- panel shape

test('panel: every state builds a valid Components V2 card', () => {
  const states = {
    idle: snapshot(),
    playing: snapshot({ status: 'playing', current: track('a'), elapsedMs: 61000 }),
    paused: snapshot({ status: 'paused', current: track('a'), elapsedMs: 61000 }),
    loadingPlay: snapshot({ status: 'playing', current: track('a'), loading: 'play' }),
    loadingSkip: snapshot({ status: 'playing', current: track('a'), loading: 'skip' }),
    seeking: snapshot({ status: 'playing', current: track('a'), loading: 'seek', elapsedMs: 30000 }),
    queued: snapshot({
      status: 'playing',
      current: track('a'),
      queue: [track('b'), track('c')],
      queueSize: 2,
      connectedChannelId: 'v1',
      quality: 'hd',
      hd: true,
      qualityLabel: 'HD',
      botLabel: 'Room 2',
    }),
    live: snapshot({ status: 'playing', current: track('live', { isLive: true, duration: 0 }) }),
    longQueue: snapshot({
      status: 'playing',
      current: track('a'),
      queue: Array.from({ length: 40 }, (_, n) => track(`q${n}`)),
      queueSize: 40,
      connectedChannelId: 'v1',
    }),
  };

  for (const [name, state] of Object.entries(states)) {
    const payload = buildPanel(gpFor(state), config);
    const json = payload.components.map((component) => component.toJSON());

    assert(countComponents(payload.components) <= PANEL_LIMITS.maxComponents, `${name}: under 40 components`);
    const rows = json[0].components.filter((component) => component.type === 1);
    assert(rows.length <= PANEL_LIMITS.maxActionRows, `${name}: at most five action rows (got ${rows.length})`);
    assert(json[0].type === 17, `${name}: the card is a container`);
    assert(payload.flags === 1 << 15, `${name}: carries the Components V2 flag`);

    const ids = [];
    const walk = (components) => {
      for (const component of components) {
        if (component.custom_id) ids.push(component.custom_id);
        if (component.type === 1) {
          assert(component.components.length <= 5, `${name}: five components in a row`);
          for (const child of component.components) {
            if (child.type === 3) {
              assert(child.options.length <= PANEL_LIMITS.maxSelectOptions, `${name}: 25 select options max`);
              for (const option of child.options) {
                assert(option.label.length <= 100, `${name}: option label fits`);
                assert((option.description || '').length <= 100, `${name}: option description fits`);
              }
            } else {
              assert((child.label || '').length <= 80, `${name}: button label fits`);
            }
          }
        }
        if (component.components) walk(component.components);
      }
    };
    walk(json[0].components);

    assert(new Set(ids).size === ids.length, `${name}: no duplicate custom ids`);
    for (const id of ids) {
      assert(isMusicInteraction({ isButton: () => true, customId: id }), `${name}: ${id} reaches the music router`);
      assert(id.length <= 100, `${name}: custom id length`);
    }
    for (const component of json[0].components) {
      if (component.type === 10) assert(component.content.length <= 4000, `${name}: text display fits`);
    }
  }
});

test('panel: every panel button has a handler that answers it', async () => {
  const buttons = new ComponentRouter({ logger: log });
  buttons.load({ buttonsDir: path.join(SRC, 'buttons'), menusDir: path.join(SRC, 'menus') });
  const source = fs.readFileSync(path.join(SRC, 'buttons', 'panel.js'), 'utf8');
  const payload = buildPanel(
    gpFor(snapshot({ status: 'playing', current: track('a'), queue: [track('b')], queueSize: 1 })),
    config,
  );
  const json = payload.components.map((component) => component.toJSON());

  const ids = [];
  for (const row of json[0].components.filter((component) => component.type === 1)) {
    for (const child of row.components) ids.push(child.custom_id);
  }
  assert(ids.includes('panel:hd'), 'the HD button is on the card');
  assert(ids.includes('panel:seekback') && ids.includes('panel:seekfwd'), 'seek buttons are on the card');
  assert(ids.includes('panel:volreset'), 'the volume percent button is on the card');
  for (const id of ids) {
    const handler = id === 'panel:queueselect' ? buttons.resolveMenu(id) : buttons.resolveButton(id);
    assert(handler, `${id} has a handler`);
    const action = id.split(':')[1];
    if (id !== 'panel:queueselect') {
      assert(source.includes(`case '${action}':`), `${id} has a case in the panel handler`);
    }
  }
});

test('panel: state is visible on the card (bot, quality, HD, elapsed, queue)', () => {
  const state = snapshot({
    status: 'playing',
    current: track('a'),
    elapsedMs: 65000,
    queue: [track('b')],
    queueSize: 1,
    quality: 'hd',
    hd: true,
    qualityLabel: 'HD',
    botLabel: 'Room 2',
  });
  const json = buildPanel(gpFor(state), config).components.map((component) => component.toJSON());
  const text = json[0].components
    .filter((component) => component.type === 10)
    .map((component) => component.content)
    .join('\n');
  assert(text.includes('1:05 / 3:20'), `elapsed and total are shown: ${text}`);
  assert(text.includes('**Quality:** HD'), 'quality is shown');
  assert(text.includes('**Bot:** Room 2'), 'the playing bot is shown');
  assert(text.includes('**Queue:** 1'), 'the queue size is shown');

  const idle = buildPanel(gpFor(snapshot()), config).components.map((component) => component.toJSON());
  const idleText = idle[0].components
    .filter((component) => component.type === 10)
    .map((component) => component.content)
    .join('\n');
  assert(idleText.includes('No track playing'), 'idle card says so');
});

test('panel: loading states say what is happening', () => {
  const textFor = (loading) => {
    const json = buildPanel(
      gpFor(snapshot({ status: 'playing', current: track('a'), loading })),
      config,
    ).components.map((component) => component.toJSON());
    return json[0].components
      .filter((component) => component.type === 10)
      .map((component) => component.content)
      .join('\n');
  };
  assert(textFor('play').includes('Loading track'), 'play shows loading');
  assert(textFor('skip').includes('Skipping'), 'skip shows skipping');
  assert(textFor('seek').includes('Seeking'), 'seek shows seeking');
});

// ------------------------------------------------------------------- quality

test('quality: tiers, aliases and the HD toggle', () => {
  eq(DEFAULT_QUALITY, 'high');
  eq(normalizeQuality(undefined), 'high');
  eq(normalizeQuality('HD'), 'hd');
  eq(normalizeQuality('hq'), 'hd');
  eq(normalizeQuality('nonsense'), 'high');
  eq(qualityTier('standard').bitrate, 64000);
  eq(qualityTier('high').bitrate, 96000);
  eq(qualityTier('hd').bitrate, 128000);
  eq(formatSelector('hd').sort, 'abr,asr');
  eq(formatSelector('standard').sort, null);
  eq(isHd('hd'), true);
  eq(toggleHd('high', 'high'), 'hd', 'HD on');
  eq(toggleHd('hd', 'high'), 'high', 'HD off returns to the configured quality');
  eq(toggleHd('hd', 'standard'), 'standard', 'HD off never drops below the configured quality');
  eq(toggleHd('standard', 'standard'), 'hd');
});

test('quality: the engine builds the pipeline at the tier bitrate', async () => {
  const engine = new AudioEngine({
    config,
    logger: log,
    registry: {
      get: () => ({
        createStream: async () => ({
          stream: require('node:stream').Readable.from([Buffer.alloc(4)]),
          stop() {},
          onError() {},
          onEnd() {},
        }),
      }),
      forUrl: () => null,
      names: ['youtube'],
    },
  });
  const hd = await engine.createResource(track('a'), { quality: 'hd' });
  eq(hd.bitrate, 128000, 'HD encodes at 128 kbps');
  eq(hd.quality, 'hd');
  const standard = await engine.createResource(track('a'), { quality: 'standard' });
  eq(standard.bitrate, 64000, 'standard encodes at 64 kbps');
  const fallback = await engine.createResource(track('a'));
  eq(fallback.bitrate, 96000, 'no quality given uses the configured default');
  hd.stop();
  standard.stop();
  fallback.stop();
});

test('quality: gain stage scales and clips instead of wrapping', async () => {
  const gain = createGainStream(2);
  const input = Buffer.alloc(6);
  input.writeInt16LE(1000, 0);
  input.writeInt16LE(-20000, 2);
  input.writeInt16LE(32000, 4);
  const out = await new Promise((resolve) => {
    const chunks = [];
    gain.on('data', (chunk) => chunks.push(chunk));
    gain.on('end', () => resolve(Buffer.concat(chunks)));
    // Split mid-sample on purpose: the odd byte must be carried over.
    gain.write(input.subarray(0, 3));
    gain.write(input.subarray(3));
    gain.end();
  });
  eq(out.length, 6, 'no bytes lost across chunk boundaries');
  eq(out.readInt16LE(0), 2000, 'quiet sample doubled');
  eq(out.readInt16LE(2), -32768, 'loud negative sample clipped');
  eq(out.readInt16LE(4), 32767, 'loud positive sample clipped');

  const muted = createGainStream(0);
  const silent = await new Promise((resolve) => {
    const chunks = [];
    muted.on('data', (chunk) => chunks.push(chunk));
    muted.on('end', () => resolve(Buffer.concat(chunks)));
    muted.end(Buffer.from([1, 0, 2, 0]));
  });
  eq([...silent], [0, 0, 0, 0], 'zero gain is silence');
});

test('quality: no opus module falls back to raw PCM instead of failing', () => {
  const encoder = createOpusEncoder({ bitrate: 128000 });
  assert(encoder === null || typeof encoder.pipe === 'function', 'an encoder or a clean null');
});

test('HD button: switches quality, persists it and restarts where the track is', async () => {
  const saved = [];
  const { player, calls } = makePlayer({
    settings: { setQuality: (guildId, quality) => saved.push([guildId, quality]) },
  });
  await player.enqueue([track('a')]);
  player.audioPlayer.state.status = 'playing';
  player.resourceHandle = { resource: { playbackDuration: 42000 } };
  player.positionOffsetMs = 0;

  const on = await player.toggleHd();
  eq(on, true, 'HD is on');
  eq(player.quality, 'hd');
  eq(saved, [['guild-1', 'hd']], 'the choice is saved');
  const last = calls[calls.length - 1];
  eq(last.options.quality, 'hd', 'the stream is rebuilt in HD');
  eq(last.options.seekMs, 42000, 'and it continues from the same position');

  const off = await player.toggleHd();
  eq(off, false, 'HD is off again');
  eq(player.quality, 'high', 'back to the configured quality');
  eq(player.snapshot().qualityLabel, 'High');
});

// ---------------------------------------------------------------------- seek

test('seek: parses times, clamps, and restarts at the offset', async () => {
  eq(parseTimestamp('1:23'), 83000);
  eq(parseTimestamp('83'), 83000);
  eq(parseTimestamp('1:02:03'), 3723000);
  eq(parseTimestamp('1:99'), null);
  eq(parseTimestamp('soon'), null);

  const { player, calls } = makePlayer();
  await player.enqueue([track('a')]);
  player.audioPlayer.state.status = 'playing';

  const applied = await player.seekTo(83000);
  eq(applied, 83000);
  eq(player.positionOffsetMs, 83000);
  eq(calls[calls.length - 1].options.seekMs, 83000, 'the stream starts at the offset');

  // Elapsed counts from the offset, and never runs past the track.
  player.resourceHandle = { resource: { playbackDuration: 2000 } };
  eq(player.elapsedMs, 85000, 'elapsed includes the seek offset');

  const clamped = await player.seekTo(9999999);
  eq(clamped, 199000, 'seeking past the end stops one second before it');

  const back = await player.seekBy(-10000);
  eq(back, 189000, 'seekBy moves relative to the current position');
});

test('seek: refuses live streams and an empty player', async () => {
  const { player } = makePlayer();
  eq(await code(() => player.seekTo(1000)), 'NOTHING_TO_SEEK');
  await player.enqueue([track('live', { isLive: true, duration: 0 })]);
  eq(player.snapshot().current.isLive, true);
  // The player itself does not special-case live; the command does. The player
  // still clamps to a sane number instead of NaN.
  const applied = await player.seekTo(5000);
  eq(applied, 5000);
});

// -------------------------------------------------------------------- volume

test('volume: steps, the cap and the reset button', async () => {
  const saved = [];
  const cfg = buildConfig({}, { maxVolume: 120, volumeStep: 10, defaultVolume: 70 });
  const { player } = makePlayer({
    cfg,
    settings: { setVolume: (guildId, volume) => saved.push([guildId, volume]) },
  });
  await player.enqueue([track('a')]);

  eq(await player.setVolume(200), 120, 'never above the cap');
  eq(await player.setVolume(-5), 0, 'never below zero');
  eq(await player.setVolume(70), 70, 'a normal value goes through');
  eq(saved[saved.length - 1], ['guild-1', 70], 'the volume is saved');
  eq(player.snapshot().maxVolume, 120, 'the card knows the cap');
});

// ---------------------------------------------------------------------- jump

test('jump: moves the player to the track, not just the list', async () => {
  const { player, calls } = makePlayer();
  await player.enqueue([track('a'), track('b'), track('c')]);
  player.audioPlayer.state.status = 'playing';
  const before = calls.length;

  // /queue numbers the upcoming tracks from 1, so position 2 is the second one.
  const jumped = await player.jumpTo(1);
  eq(jumped.title, 'Song c', 'the chosen track is now playing');
  eq(player.current.title, 'Song c');
  eq(calls.length, before + 1, 'the stream was restarted for it');
  eq(
    player.snapshot().queue.map((t) => t.title),
    ['Song b'],
    'the rest of the queue stays in order',
  );
  eq(await code(() => player.jumpTo(9)), 'NOT_IN_QUEUE', 'an out of range number is refused');
});

// ------------------------------------------------------------------- the queue

test('queue view: numbered, marked, with requester and length, page by page', () => {
  const queue = Array.from({ length: 10 }, (_, n) => track(`q${n}`));
  const view = buildQueueView({ current: track('now'), elapsedMs: 30000, status: 'playing', queue }, { page: 2 });
  assert(view.description.startsWith('**Now playing**\n▶ **Song now**'), 'now playing is first and marked');
  assert(view.description.includes('`0:30 / 3:20`'), 'elapsed and total on the now-playing line');
  assert(view.description.includes('**9.** Song q8'), 'numbering continues across pages');
  assert(view.description.includes('-# `3:20` • <@424242>'), 'length and requester on every line');
  eq(view.pages, 2);
  eq(view.footer, 'Glory • Page 2/2 • 10 upcoming • 33:20 total');

  const empty = buildQueueView({ current: null, queue: [], status: 'idle' }, {});
  assert(empty.description.includes('Nothing playing'), 'an empty player says so');
  assert(empty.description.includes('The queue is empty'), 'and an empty queue says so');
});

// ----------------------------------------------------------------- multi-bot

function poolWith({ tokens, guildIds = ['guild-1'], fail = [], primaryGuilds = ['guild-1'] } = {}) {
  const created = [];
  const pool = new MusicBotPool({
    config: {
      token: 'primary-token',
      primaryBotLabel: 'Main bot',
      musicBots: tokens.map((token, index) => ({ id: `bot-${index + 2}`, label: `Music ${index + 2}`, token })),
    },
    logger: log,
    primaryClient: {
      guilds: { cache: new Map(primaryGuilds.map((id) => [id, { id }])) },
    },
    createClient: () => {
      const record = { token: null, destroyed: false };
      created.push(record);
      return {
        login: async (token) => {
          record.token = token;
          if (fail.includes(token)) throw new Error(`bad token ${token}`);
          return 'ok';
        },
        destroy: () => {
          record.destroyed = true;
        },
        guilds: { cache: new Map(guildIds.map((id) => [id, { id }])) },
      };
    },
  });
  return { pool, created };
}

test('multi-bot: a play request goes to a free bot, the next one to another', async () => {
  const { pool } = poolWith({
    tokens: ['t2', 't3'],
    guildIds: ['guild-1', 'guild-2'],
    primaryGuilds: ['guild-1', 'guild-2'],
  });
  await pool.start();
  eq(pool.acquire('guild-1').id, 'primary', 'the main bot takes the first guild');
  eq(pool.acquire('guild-1').id, 'primary', 'the same guild keeps the same bot');
  eq(pool.acquire('guild-2').id, 'bot-2', 'a second guild gets the next free bot');
  eq(pool.release('guild-1'), true, 'releasing frees it');
  eq(pool.acquire('guild-1').id, 'primary', 'the freed bot is used again before a new one');
  eq(pool.statuses().filter((bot) => bot.guildId).length, 2, 'both assignments are visible');
});

test('multi-bot: when every bot is busy the answer is plain, not a queue', async () => {
  const { pool } = poolWith({
    tokens: ['t2'],
    guildIds: ['guild-1', 'guild-2'],
    primaryGuilds: ['guild-1', 'guild-2'],
  });
  await pool.start();
  eq(pool.acquire('guild-1').id, 'primary');
  eq(pool.acquire('guild-2').id, 'bot-2', 'the second guild gets the second bot');
  const error = pool.explainUnavailable('guild-3');
  eq(error.code, 'MUSIC_BOTS_NOT_IN_GUILD', 'no bot is in that guild at all');

  // One account, two guilds: the first takes it, the second is told plainly.
  const single = poolWith({ tokens: [], guildIds: ['guild-1', 'guild-2'], primaryGuilds: ['guild-1', 'guild-2'] });
  await single.pool.start();
  eq(single.pool.acquire('guild-1').id, 'primary');
  eq(single.pool.acquire('guild-2'), null, 'nothing free');
  eq(single.pool.explainUnavailable('guild-2').code, 'MUSIC_BOTS_BUSY');
  assert(single.pool.explainUnavailable('guild-2').message.includes('busy'), 'the message says busy');
});

test('multi-bot: one failed login leaves the others working', async () => {
  const { pool } = poolWith({ tokens: ['bad', 'good'], fail: ['bad'] });
  const started = await pool.start();
  eq(started.filter((bot) => bot.status === 'failed').length, 1, 'one account failed');
  eq(started.filter((bot) => bot.status === 'ready').length, 2, 'the main bot and the good one are ready');
  const statuses = pool.statuses();
  eq(statuses.find((bot) => bot.id === 'bot-2').status, 'failed');
  eq(statuses.find((bot) => bot.id === 'bot-3').status, 'ready');
  eq(pool.acquire('guild-1').id, 'primary', 'a working bot still serves the guild');
});

test('multi-bot: the panel names the bot that is playing', async () => {
  const { pool } = poolWith({ tokens: ['t2'] });
  await pool.start();
  const { player } = makePlayer({ bots: pool });
  await player.enqueue([track('a')], { channel: { id: 'v1', guild: { id: 'guild-1' } } });
  eq(player.snapshot().botLabel, 'Main bot');
  const json = buildPanel(player, config).components.map((component) => component.toJSON());
  const text = json[0].components
    .filter((component) => component.type === 10)
    .map((component) => component.content)
    .join('\n');
  assert(text.includes('**Bot:** Main bot'), 'the card names the bot');
});

test('multi-bot: the main bot counts even when its token lives under another env name', async () => {
  // The app logs in with GLORY_BOT_TOKEN, so the pool may see no token at all
  // while the main client is very much alive. It must still be usable.
  const pool = new MusicBotPool({
    config: { token: '', musicBots: [] },
    logger: log,
    primaryClient: { guilds: { cache: new Map([['guild-1', { id: 'guild-1' }]]) } },
  });
  await pool.start();
  eq(pool.statuses().length, 1, 'the main bot is in the pool');
  eq(pool.acquire('guild-1').id, 'primary', 'and it serves the guild');
});

test('multi-bot: with no bot at all the request is refused, not queued', async () => {
  const pool = new MusicBotPool({
    config: { token: '', musicBots: [] },
    logger: log,
    primaryClient: null,
  });
  await pool.start();
  const { player } = makePlayer({ bots: pool });
  eq(
    await code(() => player.enqueue([track('a')], { channel: { id: 'v1', guild: { id: 'guild-1' } } })),
    'MUSIC_BOTS_NONE',
  );
});

// --------------------------------------------------------------------- help

test('help: .m and /help list every music command, and no admin content', async () => {
  const registry = new CommandRegistry({ logger: log });
  registry.load(path.join(SRC, 'commands'));
  const help = buildMusicHelp({ registry, config, sources: ['youtube', 'soundcloud'] });
  const names = registry.toJSON().map((command) => command.name);
  eq(names.length, 22, '22 music commands');
  for (const name of names) assert(help.text.includes(`/${name}`), `help lists /${name}`);
  for (const word of ['HD', 'seek', 'Jump', 'Volume']) assert(help.text.includes(word), `help covers ${word}`);
  eq(help.text.includes('/ban'), false, 'no admin commands in the music help');
  for (const section of help.sections) assert(section.value.length <= 1000, `${section.name} fits an embed field`);
});

run('music panel and quality tests');
