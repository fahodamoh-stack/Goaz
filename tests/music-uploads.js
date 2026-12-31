'use strict';
// Uploaded audio: real files generated with the bundled ffmpeg, probed, played
// from disk, seeked, and cleaned up. Nothing here is mocked except the network.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test, assert, eq, run } = require('./helpers/harness');
const { buildConfig } = require('../src/musicbot/config');
const { UploadStore, looksLikeAudio, titleFromFilename } = require('../src/musicbot/music/uploads');
const { LocalFileSource } = require('../src/musicbot/music/sources/local');
const { AudioEngine } = require('../src/musicbot/music/engine');
const { createRegistry } = require('../src/musicbot/music/sources');
const { GuildPlayer } = require('../src/musicbot/music/player');
const { KeyedLock } = require('../src/musicbot/utils/lock');
const { queueUpload, handleMessageUploads, describeUpload } = require('../src/musicbot/music/uploadPlay');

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
const FFMPEG = config.ffmpegPath;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'goaz-uploads-'));
const fixtures = path.join(tmpRoot, 'fixtures');
fs.mkdirSync(fixtures, { recursive: true });

// One real 3-second tone per container/codec we claim to support.
const FORMATS = {
  'tone.mp3': ['-c:a', 'libmp3lame', '-b:a', '128k'],
  'tone.m4a': ['-c:a', 'aac', '-b:a', '128k'],
  'tone.wav': ['-c:a', 'pcm_s16le'],
  'tone.flac': ['-c:a', 'flac'],
  'tone.ogg': ['-c:a', 'libvorbis', '-q:a', '4'],
  'tone.opus': ['-c:a', 'libopus', '-b:a', '64k'],
  'tone.webm': ['-c:a', 'libopus', '-b:a', '64k'],
};

function generate() {
  for (const [name, args] of Object.entries(FORMATS)) {
    const out = path.join(fixtures, name);
    execFileSync(
      FFMPEG,
      ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', ...args, out],
      { stdio: 'ignore' },
    );
  }
  // A video with no audio track at all, and a file that is not audio at all.
  execFileSync(
    FFMPEG,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=64x64:d=2',
      '-c:v',
      'libx264',
      path.join(fixtures, 'silent.mp4'),
    ],
    { stdio: 'ignore' },
  );
  fs.writeFileSync(path.join(fixtures, 'broken.mp3'), Buffer.from('this is not audio at all'));
}
generate();

function store(overrides = {}) {
  return new UploadStore({
    config: {
      ...config,
      ...overrides,
      databaseDir: path.join(tmpRoot, 'data'),
      uploadsDir: path.join(tmpRoot, 'uploads'),
    },
    logger: log,
  });
}

/** A fetch stub that serves a local file as a real Response (web stream body). */
function fetchServing(file, { headers = {}, status = 200 } = {}) {
  const body = fs.readFileSync(file);
  return async () => new Response(body, { status, headers });
}

const attachmentFor = (name, extra = {}) => ({
  name,
  contentType: 'audio/mpeg',
  size: fs.statSync(path.join(fixtures, name)).size,
  url: `https://cdn.test/${name}`,
  ...extra,
});

test('uploads: what counts as audio', () => {
  assert(looksLikeAudio({ name: 'a.mp3' }), 'mp3 by extension');
  assert(looksLikeAudio({ name: 'voice', contentType: 'audio/ogg' }), 'audio/* by content type');
  assert(looksLikeAudio({ name: 'clip.mp4', contentType: 'video/mp4' }), 'mp4 is worth probing');
  assert(!looksLikeAudio({ name: 'cat.png', contentType: 'image/png' }), 'images are refused');
  assert(!looksLikeAudio({ name: 'doc.pdf' }), 'pdfs are refused');
  eq(titleFromFilename('My_Song (1).mp3'), 'My Song (1)');
});

test('uploads: every real format is probed for codec and duration', async () => {
  const s = store();
  const seen = {};
  for (const name of Object.keys(FORMATS)) {
    const info = await s.probe(path.join(fixtures, name));
    seen[name] = info.codec;
    assert(info.codec.length > 0, `${name}: codec detected`);
    assert(
      Math.abs(info.durationMs - 3000) < 300,
      `${name}: duration close to 3s (got ${info.durationMs}ms, codec ${info.codec})`,
    );
    assert(info.sampleRate > 0, `${name}: sample rate read`);
    if (name.endsWith('.opus') || name.endsWith('.webm')) eq(info.sampleRate, 48000, `${name}: opus is 48 kHz`);
    else eq(info.sampleRate, 44100, `${name}: sample rate read`);
  }
  eq(seen['tone.mp3'], 'mp3');
  eq(seen['tone.flac'], 'flac');
  assert(['opus', 'libopus'].includes(seen['tone.opus']), `opus codec: ${seen['tone.opus']}`);
});

test('uploads: files without audio and broken files are refused, not played', async () => {
  const s = store();
  const noAudio = await (async () => {
    try {
      await s.probe(path.join(fixtures, 'silent.mp4'));
      return null;
    } catch (error) {
      return error.code;
    }
  })();
  eq(noAudio, 'UPLOAD_NO_AUDIO', 'a video with no audio track is refused');
  const broken = await (async () => {
    try {
      await s.probe(path.join(fixtures, 'broken.mp3'));
      return null;
    } catch (error) {
      return error.code;
    }
  })();
  eq(broken, 'UPLOAD_NO_AUDIO', 'a fake mp3 is refused');
});

test('uploads: the size cap is enforced on what actually arrives', async () => {
  const small = store({ maxUploadMb: 1 });
  const big = path.join(fixtures, 'big.mp3');
  execFileSync(
    FFMPEG,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=60',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '192k',
      big,
    ],
    { stdio: 'ignore' },
  );
  assert(fs.statSync(big).size > 1024 * 1024, 'the fixture is over 1 MB');

  const declared = await (async () => {
    small.fetch = fetchServing(big);
    try {
      await small.accept(attachmentFor('big.mp3', { size: 2 * 1024 * 1024 }));
      return null;
    } catch (error) {
      return error.code;
    }
  })();
  eq(declared, 'UPLOAD_TOO_LARGE', 'a declared size over the cap is refused before download');

  // A file that lies about its size still cannot get past the byte counter.
  const lying = await (async () => {
    small.fetch = fetchServing(big, { headers: { length: '1024' } });
    try {
      await small.accept({ name: 'big.mp3', contentType: 'audio/mpeg', size: 1024, url: 'https://cdn.test/big.mp3' });
      return null;
    } catch (error) {
      return error.code;
    }
  })();
  eq(lying, 'UPLOAD_TOO_LARGE', 'a streamed file over the cap is stopped');
  const leftovers = fs.readdirSync(small.dir).filter((f) => f.endsWith('.mp3'));
  eq(leftovers.length, 0, 'a refused upload leaves no file behind');
});

test('uploads: the cache as a whole has a ceiling, so a member cannot fill the disk', async () => {
  const dir = path.join(tmpRoot, 'budget-uploads');
  fs.mkdirSync(dir, { recursive: true });
  const s = new UploadStore({
    config: {
      ...config,
      databaseDir: path.join(tmpRoot, 'budget-data'),
      uploadsDir: dir,
      maxUploadMb: 5,
      maxUploadTotalMb: 1, // 1 MB for the whole cache
    },
    logger: log,
  });
  const filler = path.join(dir, 'already-there.mp3');
  fs.writeFileSync(filler, Buffer.alloc(1040000));
  s.fetch = fetchServing(path.join(fixtures, 'tone.mp3'));

  const full = await s.accept(attachmentFor('tone.mp3')).then(
    () => null,
    (error) => error.code,
  );
  eq(full, 'UPLOAD_STORAGE_FULL', 'a full cache refuses the next upload before downloading it');
  eq(fs.readdirSync(dir).length, 1, 'and leaves no partial file behind');

  // An expired file is swept first, so the cache makes room for itself.
  const old = new Date(Date.now() - 10 * 60 * 60 * 1000);
  fs.utimesSync(filler, old, old);
  const track = await s.accept(attachmentFor('tone.mp3'));
  assert(track && track.localPath, 'the upload goes through once the old file is swept');
  eq(fs.existsSync(filler), false, 'the expired file is gone');
  s.release(track);
});

test('uploads: a real file becomes a playable track and is cleaned up', async () => {
  const s = store();
  s.fetch = fetchServing(path.join(fixtures, 'tone.ogg'));
  const track = await s.accept(attachmentFor('tone.ogg', { contentType: 'audio/ogg' }), {
    requester: { id: 'u1', name: 'fahd' },
  });
  eq(track.source, 'file');
  eq(track.title, 'tone');
  assert(track.localPath && fs.existsSync(track.localPath), 'the file is on disk');
  assert(Math.abs(track.durationMs - 3000) < 300, `duration from ffmpeg: ${track.durationMs}`);
  eq(track.requesterId, 'u1');
  assert(describeUpload(track).includes('vorbis'), `the codec is described: ${describeUpload(track)}`);

  const onDisk = track.localPath;
  eq(s.release(track), true, 'release deletes the file');
  eq(fs.existsSync(onDisk), false, 'the cached file is gone');
});

test('uploads: old files age out, fresh ones stay', async () => {
  const s = store({ uploadTtlMinutes: 60 });
  s.ensureDir();
  const old = path.join(s.dir, 'old.mp3');
  const fresh = path.join(s.dir, 'fresh.mp3');
  fs.writeFileSync(old, 'x');
  fs.writeFileSync(fresh, 'x');
  const past = Date.now() - 3 * 60 * 60 * 1000;
  fs.utimesSync(old, past / 1000, past / 1000);
  eq(s.sweep(), 1, 'only the old file is swept');
  eq(fs.existsSync(old), false);
  eq(fs.existsSync(fresh), true);
});

test('uploads: the file source decodes to PCM and seeks inside the file', async () => {
  const source = new LocalFileSource({ config, logger: log });
  const file = path.join(fixtures, 'tone.mp3');
  const track = { localPath: file, source: 'file', title: 'tone' };

  const collect = async (handle, bytes) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      handle.stream.on('data', (chunk) => {
        chunks.push(chunk);
        total += chunk.length;
        if (total >= bytes) {
          handle.stop();
          resolve(Buffer.concat(chunks));
        }
      });
      handle.onError(reject);
      handle.onEnd(() => resolve(Buffer.concat(chunks)));
    });

  const full = await source.createStream(track, {});
  const head = await collect(full, 48000 * 4);
  assert(head.length > 0, 'ffmpeg produced audio');
  let nonZero = 0;
  for (let i = 0; i + 1 < head.length; i += 2) if (head.readInt16LE(i) !== 0) nonZero += 1;
  assert(nonZero > head.length / 8, 'the output is real audio, not silence');

  // 3-second tone: the whole thing is about 3 * 48000 * 4 bytes of PCM.
  const all = await collect(await source.createStream(track, {}), Number.MAX_SAFE_INTEGER);
  const fullBytes = all.length;
  assert(fullBytes > 48000 * 4 * 2, `full decode produced ${fullBytes} bytes`);

  // Seeking two seconds in leaves roughly a second of audio.
  const tail = await collect(await source.createStream(track, { seekMs: 2000 }), Number.MAX_SAFE_INTEGER);
  assert(tail.length < fullBytes * 0.6, `seek produced less audio (${tail.length} vs ${fullBytes})`);
  assert(tail.length > fullBytes * 0.2, `seek kept the tail (${tail.length} vs ${fullBytes})`);
});

test('uploads: a missing or corrupt file fails with a plain error', async () => {
  const source = new LocalFileSource({ config, logger: log });
  const missing = await (async () => {
    try {
      await source.createStream({ localPath: '/nonexistent/x.mp3', source: 'file' }, {});
      return null;
    } catch (error) {
      return error.code;
    }
  })();
  eq(missing, 'UPLOAD_MISSING');

  const corrupt = path.join(fixtures, 'broken.mp3');
  const errorCode = await new Promise((resolve) => {
    source
      .createStream({ localPath: corrupt, source: 'file' }, { timeoutMs: 5000 })
      .then((handle) => {
        handle.onError((error) => resolve(error.code));
        handle.onEnd(() => resolve('ENDED'));
      })
      .catch((error) => resolve(error.code));
  });
  eq(errorCode, 'UPLOAD_UNDECODABLE', 'a corrupt file reports a decode error');
});

test('uploads: the engine plays a file at the chosen quality', async () => {
  const registry = createRegistry({ config, logger: log });
  const engine = new AudioEngine({ config, logger: log, registry });
  const track = { localPath: path.join(fixtures, 'tone.flac'), source: 'file', title: 'tone', duration: 3 };
  const handle = await engine.createResource(track, { quality: 'hd' });
  eq(handle.quality, 'hd');
  eq(handle.bitrate, 128000);
  assert(handle.resource, 'a resource was built');
  handle.stop();
});

test('uploads: the player queues it, seeks it and shows it on the panel', async () => {
  const calls = [];
  const released = [];
  const uploads = {
    release: (track) => {
      released.push(track.title);
      return true;
    },
    sweep: () => 0,
  };
  const player = new GuildPlayer({
    guildId: 'g1',
    config,
    logger: log,
    lock: new KeyedLock(),
    settings: {},
    uploads,
    voice: { join: async () => null, destroy() {} },
    panel: { schedule() {}, client: null },
    engine: {
      createResource: async (track, options) => {
        calls.push({ title: track.title, options });
        return { resource: {}, stop() {}, setVolume() {} };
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

  const track = { title: 'tone', source: 'file', localPath: '/tmp/tone.mp3', duration: 3, durationMs: 3000 };
  await player.enqueue([track]);
  eq(player.current.title, 'tone');
  eq(calls[0].options.seekMs, 0);
  player.audioPlayer.state.status = 'playing';

  const applied = await player.seekTo(2000);
  eq(applied, 2000);
  eq(calls[calls.length - 1].options.seekMs, 2000, 'a seek on an upload restarts it at the offset');
  eq(player.elapsedMs, 2000);

  const snapshot = player.snapshot();
  eq(snapshot.current.title, 'tone');
  await player.clearQueue();
  await player.destroy({ leave: false });
  assert(released.includes('tone'), 'the upload is released when the player goes away');
});

test('uploads: /play takes an attached file through the same path', async () => {
  const s = store();
  s.fetch = fetchServing(path.join(fixtures, 'tone.m4a'));
  const enqueued = [];
  const services = {
    config,
    uploads: s,
    logger: log,
    players: {
      getOrCreate: () => ({
        enqueue: async (tracks) => {
          enqueued.push(...tracks);
          return { added: tracks, skipped: [] };
        },
      }),
    },
  };
  let reply = null;
  const interaction = {
    guildId: 'g1',
    channelId: 'c1',
    user: { id: 'u1', username: 'fahd' },
    guild: {
      channels: { cache: new Map(), fetch: async () => null },
      members: { me: { id: 'bot' } },
      roles: { everyone: { id: 'everyone' } },
    },
    member: {
      voice: {
        channel: {
          id: 'v1',
          guild: { roles: { everyone: { id: 'everyone' } } },
          permissionsFor: () => ({ has: () => true }),
        },
      },
    },
    options: {
      getAttachment: () => attachmentFor('tone.m4a', { contentType: 'audio/mp4' }),
      getString: () => null,
    },
    deferred: true,
    editReply: async (payload) => {
      reply = payload;
    },
  };
  const play = require('../src/musicbot/commands/play');
  await play.execute({ interaction, services });
  eq(enqueued.length, 1, 'the upload was queued');
  eq(enqueued[0].source, 'file');
  assert(reply.embeds[0].data.description.includes('Added'), 'the user is told it was added');
  s.release(enqueued[0]);
});

test('uploads: a file posted in chat plays; a non-audio file is ignored', async () => {
  const s = store();
  s.fetch = fetchServing(path.join(fixtures, 'tone.wav'));
  const enqueued = [];
  const sent = [];
  const app = {
    music: {
      services: {
        config,
        uploads: s,
        players: {
          getOrCreate: () => ({
            enqueue: async (tracks) => {
              enqueued.push(...tracks);
              return { added: tracks, skipped: [] };
            },
          }),
        },
      },
    },
  };
  const message = {
    guild: { id: 'g1' },
    channelId: 'c1',
    channel: { send: async (payload) => sent.push(payload) },
    author: { id: 'u1', username: 'fahd' },
    attachments: new Map([['a', attachmentFor('tone.wav', { contentType: 'audio/wav' })]]),
  };
  const handled = await handleMessageUploads({ app, message, resolveChannel: async () => ({ id: 'v1' }) });
  eq(handled, true);
  eq(enqueued.length, 1, 'the posted file was queued');
  assert(sent[0].content.includes('▶'), 'the channel gets a short confirmation');
  s.release(enqueued[0]);

  const ignored = await handleMessageUploads({
    app,
    message: {
      ...message,
      attachments: new Map([['b', { name: 'cat.png', contentType: 'image/png', url: 'x', size: 10 }]]),
    },
    resolveChannel: async () => ({ id: 'v1' }),
  });
  eq(ignored, false, 'a picture is not queued');

  const noVoice = await handleMessageUploads({
    app,
    message: { ...message, attachments: new Map([['c', attachmentFor('tone.wav', { contentType: 'audio/wav' })]]) },
    resolveChannel: async () => null,
  });
  eq(noVoice, false, 'without a voice channel nothing is queued');
});

test('uploads: queueUpload frees the file when the queue refuses it', async () => {
  const s = store();
  s.fetch = fetchServing(path.join(fixtures, 'tone.mp3'));
  const services = {
    config,
    uploads: s,
    players: {
      getOrCreate: () => ({
        enqueue: async () => {
          throw new Error('queue is closed');
        },
      }),
    },
  };
  const before = fs.existsSync(s.dir) ? fs.readdirSync(s.dir).length : 0;
  const code = await (async () => {
    try {
      await queueUpload({
        services,
        guildId: 'g1',
        channel: null,
        textChannelId: 'c1',
        attachment: attachmentFor('tone.mp3'),
      });
      return null;
    } catch (error) {
      return error.message;
    }
  })();
  eq(code, 'queue is closed');
  eq(fs.readdirSync(s.dir).length, before, 'the rejected file is not left on disk');
});

run('music upload tests');
