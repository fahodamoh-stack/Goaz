'use strict';
// Voice stability: the production log flood was an unhandled rejection from the
// IP discovery step (the library re-emits a socket close as an 'error' event,
// and an 'error' event with no listener throws). These tests pin the listener,
// the backoff, the give-up, and the log throttle.
const { EventEmitter } = require('node:events');
const { test, assert, eq, run } = require('./helpers/harness');
const { VoiceManager } = require('../src/voice/voice');
const { VoiceManager: MusicVoiceManager } = require('../src/musicbot/music/voice-manager');
const { handleUnhandledRejection, resetRejectionLog, rejectionSignature } = require('../src/utils/processHandlers');

const log = {
  info() {},
  warn() {},
  error() {},
  debug() {},
  child() {
    return log;
  },
};
const IP_ERROR = () => new Error('Cannot perform IP discovery - socket closed');

function fakeLib({ ready = false, errorOnJoin = null } = {}) {
  const calls = [];
  const connections = [];
  const lib = {
    VoiceConnectionStatus: {
      Ready: 'ready',
      Signalling: 'signalling',
      Connecting: 'connecting',
      Disconnected: 'disconnected',
      Destroyed: 'destroyed',
      StateChange: 'stateChange',
    },
    _conn: null,
    getVoiceConnection: () => lib._conn,
    joinVoiceChannel: (options) => {
      calls.push(options);
      const connection = new EventEmitter();
      connection.state = { status: 'connecting' };
      connection.joinConfig = { channelId: options.channelId };
      connection.destroy = () => {
        connection.state.status = 'destroyed';
        connection.emit('destroyed');
      };
      lib._conn = connection;
      connections.push(connection);
      // The real library emits this from a socket close handler, asynchronously.
      if (errorOnJoin) setImmediate(() => connection.emit('error', errorOnJoin));
      return connection;
    },
    entersState: async (connection, status) => {
      if (connection.listenerCount('error') === 0) {
        throw new Error('the error listener must exist before the handshake');
      }
      if (ready) {
        connection.state.status = status;
        return;
      }
      throw errorOnJoin || new Error('voice connect timed out');
    },
  };
  lib._calls = calls;
  lib._connections = connections;
  return lib;
}

function appStub(overrides = {}) {
  const channel = {
    id: 'chan1',
    name: 'music',
    isVoiceBased: () => true,
    guild: { roles: { everyone: { id: 'everyone' } }, permissionOverwrites: { cache: { get: () => null } } },
  };
  const guild = {
    id: 'g1',
    channels: { cache: new Map([['chan1', channel]]), fetch: async () => channel },
    voiceAdapterCreator: () => {},
  };
  return {
    guildId: 'g1',
    client: { guilds: { cache: new Map([['g1', guild]]), first: () => guild } },
    config: { voice: { watchdogMs: 30000, retryMs: 1000, joinTimeoutMs: 500, maxRetries: 3, maxRetryMs: 8000 } },
    store: { setPath() {}, getPath: () => 'chan1' },
    settings: { voiceChannel: 'chan1' },
    ...overrides,
  };
}

/** Collect unhandled rejections for the duration of a test. */
function watchRejections() {
  const seen = [];
  const handler = (reason) => seen.push(reason);
  process.on('unhandledRejection', handler);
  return {
    seen,
    stop: () => process.off('unhandledRejection', handler),
    settle: () => new Promise((resolve) => setTimeout(resolve, 30)),
  };
}

test('24/7 voice: a socket error during the handshake cannot escape as an unhandled rejection', async () => {
  const watch = watchRejections();
  try {
    const lib = fakeLib({ errorOnJoin: IP_ERROR() });
    const manager = new VoiceManager(appStub(), lib);
    const joined = await manager.join('chan1');
    eq(joined, false, 'the join reports failure instead of throwing');
    await watch.settle();
    eq(watch.seen.length, 0, `no unhandled rejection: ${watch.seen.map((e) => e.message).join(', ')}`);
    assert(lib._connections[0].listenerCount('error') > 0, 'the connection has an error listener');
    assert(manager.failures >= 1, 'the failure is counted');
  } finally {
    watch.stop();
  }
});

test('24/7 voice: retries back off, are capped, and stop instead of hammering', async () => {
  const lib = fakeLib({ errorOnJoin: IP_ERROR() });
  const manager = new VoiceManager(appStub(), lib);

  const delays = [];
  for (let attempt = 1; attempt <= 5; attempt += 1) delays.push(manager.retryDelay(attempt));
  eq(delays, [1000, 2000, 4000, 8000, 8000], 'exponential, capped at maxRetryMs');
  const slow = new VoiceManager(appStub({ config: { voice: { retryMs: 5000, maxRetryMs: 300000 } } }), fakeLib());
  eq([slow.retryDelay(1), slow.retryDelay(2), slow.retryDelay(3), slow.retryDelay(9)], [5000, 10000, 20000, 300000]);

  await manager.join('chan1');
  const firstNext = manager.nextAttemptAt;
  assert(firstNext > Date.now(), 'the next attempt is scheduled in the future');

  // An automatic retry inside the backoff window does not even try...
  const callsBefore = lib._calls.length;
  eq(await manager.join('chan1', { automatic: true }), false);
  eq(lib._calls.length, callsBefore, 'no automatic attempt during the backoff');
  // ...but a person asking to join still gets an attempt.
  await manager.join('chan1');
  eq(lib._calls.length, callsBefore + 1, 'a manual join is not blocked by the backoff');

  // Force the attempts through: after maxRetries the manager gives up for a while.
  for (let i = 0; i < 3; i += 1) await manager.join('chan1', { force: true });
  assert(manager.givenUpUntil > Date.now(), 'it gives up after the cap');
  const callsAtGiveUp = lib._calls.length;
  eq(await manager.join('chan1', { automatic: true }), false, 'automatic joins are refused while given up');
  eq(lib._calls.length, callsAtGiveUp, 'and nothing is attempted');
  eq(await manager.tick(), false, 'the watchdog respects the give-up too');
  eq(lib._calls.length, callsAtGiveUp, 'the watchdog does not attempt during the give-up');
});

test('24/7 voice: a success clears the backoff', async () => {
  const lib = fakeLib({ ready: true });
  const manager = new VoiceManager(appStub(), lib);
  manager.failures = 4;
  manager.nextAttemptAt = Date.now() + 60000;
  manager.givenUpUntil = Date.now() + 60000;
  eq(await manager.join('chan1', { force: true }), true);
  eq(manager.failures, 0, 'failures reset');
  eq(manager.nextAttemptAt, 0, 'backoff cleared');
  eq(manager.givenUpUntil, 0, 'give-up cleared');
});

test('24/7 voice: repeated connection errors are logged once, not per event', () => {
  const lines = [];
  const warnFn = (scope, message) => lines.push(`${scope}: ${message}`);
  const lib = fakeLib({ ready: true });
  const manager = new VoiceManager(appStub(), lib, warnFn);
  const connection = lib.joinVoiceChannel({ channelId: 'chan1', guildId: 'g1' });
  manager.attach(connection, 'chan1');
  for (let i = 0; i < 50; i += 1) connection.emit('error', IP_ERROR());
  eq(lines.length, 1, `50 events produce one line, got ${lines.length}`);
  assert(lines[0].includes('IP discovery'), 'the line names the error');
});

test('music voice: the error listener exists before the handshake and join fails cleanly', async () => {
  const watch = watchRejections();
  try {
    const lib = fakeLib({ errorOnJoin: IP_ERROR() });
    const manager = new MusicVoiceManager({ config: { streamTimeoutMs: 30000 }, logger: log, lib });
    const channel = { id: 'chan1', guild: { id: 'g1', voiceAdapterCreator: () => {} } };
    const result = await manager.join(channel).then(
      () => 'joined',
      (error) => error.code || error.message,
    );
    eq(result, 'VOICE_TIMEOUT', 'the join fails with a clear error');
    await watch.settle();
    eq(watch.seen.length, 0, 'no unhandled rejection from the music path either');
    assert(lib._connections[0].listenerCount('error') > 0, 'error listener attached before the handshake');
  } finally {
    watch.stop();
  }
});

test('process handlers: the same rejection is logged once with its stack', () => {
  resetRejectionLog();
  const lines = [];
  const logger = { error: (message) => lines.push(message) };
  const error = IP_ERROR();
  let now = 1000;
  for (let i = 0; i < 25; i += 1) {
    const result = handleUnhandledRejection(error, logger, { now });
    if (i === 0) eq(result.suppressed, false, 'the first one is not marked suppressed');
    if (i > 0) eq(result.suppressed, true, 'the repeats are suppressed');
  }
  eq(lines.length, 1, '25 identical rejections produce one line');
  assert(lines[0].includes('IP discovery'), 'the message is there');
  assert(lines[0].includes('at '), 'the stack is there');

  // A different error is a different signature and is logged immediately.
  handleUnhandledRejection(new Error('something else'), logger, { now });
  eq(lines.length, 2, 'a new error is not suppressed');

  // After the interval a single summary line reports the repeats.
  handleUnhandledRejection(error, logger, { now: now + 61000 });
  eq(lines.length, 3, 'one summary line after the interval');
  assert(lines[2].includes('repeated'), `summary wording: ${lines[2]}`);
  assert(lines[2].includes('x26'), `the summary carries the count: ${lines[2]}`);

  eq(rejectionSignature(IP_ERROR()), rejectionSignature(IP_ERROR()), 'signatures are stable');
  resetRejectionLog();
  handleUnhandledRejection(error, logger, { now });
  eq(lines.length, 4, 'reset clears the count so it logs again');
});

run('voice stability tests');
