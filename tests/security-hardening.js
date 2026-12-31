'use strict';

// Regression tests for the P1 hardening work:
// - SSRF-safe fetcher (src/utils/safeFetch.js)
// - component interaction rate limiter (src/utils/componentRateLimiter.js + interactionCreate)
// - backup verification before restore (src/database/backups.js)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const safeFetch = require('../src/utils/safeFetch');
const { ComponentRateLimiter, SlidingWindow, namespaceOf } = require('../src/utils/componentRateLimiter');
const backupsApi = require('../src/database/backups');
const interactionCreate = require('../src/events/interactionCreate');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'glory-sec-'));

async function rejects(promise, code, label) {
  let err = null;
  try {
    await promise;
  } catch (e) {
    err = e;
  }
  assert(err, `${label || 'call'} should reject`);
  if (code) eq(err.code, code, `${label || 'call'} error code`);
  return err;
}

const setUtimes = (file, ms) => {
  const t = new Date(ms);
  fs.utimesSync(file, t, t);
};

test('safeFetch: unsafe schemes, ports, credentials, private IPs and internal hostnames are refused', () => {
  const { validateHttpUrl, isBlockedAddress, SafeFetchError } = safeFetch;
  const blockedUrls = [
    'http://127.0.0.1/a.png',
    'http://127.1.2.3/a',
    'http://localhost/a',
    'http://foo.localhost/a',
    'http://service.local/a',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5/a.png',
    'http://172.16.5.4/a.png',
    'http://172.31.255.255/a.png',
    'http://192.168.1.10/a.png',
    'http://100.64.0.1/a.png',
    'http://100.127.255.254/a.png',
    'http://0.0.0.0/a.png',
    'http://[::1]/a.png',
    'http://[::]/a.png',
    'http://[fe80::1]/a.png',
    'http://[fc00::1]/a.png',
    'http://[fd12:3456::1]/a.png',
    'http://[::ffff:127.0.0.1]/a.png',
    'http://[::ffff:169.254.169.254]/a.png',
    'http://[::ffff:10.0.0.1]/a.png',
    'http://[64:ff9b::7f00:1]/a.png',
    'http://[2002:7f00:1::]/a.png',
    'http://[2001:db8::1]/a.png',
    'http://[2001:0::1]/a.png',
    'ftp://cdn.example.com/a.png',
    'file:///etc/passwd',
    'data:image/png;base64,AAAA',
    'gopher://example.com/_x',
    'http://user:pass@cdn.example.com/a.png',
    'http://2130706433/a.png',
    'http://0x7f000001/a.png',
    'http://0177.0.0.1/a.png',
    'http://[::ffff:7f00:1]/a.png',
    'http://[0:0:0:0:0:ffff:10.0.0.1]/a.png',
    'http://cdn.example.com:8080/a.png',
    'http://cdn.example.com:22/a.png',
    'http://intranet/a.png',
    'not a url',
    '',
  ];
  for (const url of blockedUrls) {
    let err = null;
    try {
      validateHttpUrl(url);
    } catch (e) {
      err = e;
    }
    assert(err, `URL must be blocked: ${url}`);
    assert(err instanceof SafeFetchError, `blocked URL throws SafeFetchError: ${url}`);
  }
  // Public targets still pass.
  eq(validateHttpUrl('https://cdn.example.com/a.png').port, 443);
  eq(validateHttpUrl('http://cdn.example.com/a.png').port, 80);
  eq(validateHttpUrl('https://cdn.example.com:443/a.png').port, 443);
  eq(validateHttpUrl('https://8.8.8.8/a.png').ipLiteral, '8.8.8.8');
  eq(validateHttpUrl('http://[2606:4700:4700::1111]/a.png').ipLiteral, '2606:4700:4700::1111');
  // 172.32+ and 100.128+ are public, not private/CGNAT.
  eq(isBlockedAddress('172.32.0.1'), false);
  eq(isBlockedAddress('100.128.0.1'), false);
  eq(isBlockedAddress('93.184.216.34'), false);
  // Extra custom ports can be allowed explicitly by the caller only.
  eq(validateHttpUrl('http://cdn.example.com:8080/a.png', { allowedPorts: [8080] }).port, 8080);
});

test('safeFetch: every DNS answer is checked and the validated address is pinned into the request', async () => {
  const lookupMixed = async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '10.0.0.7', family: 4 },
  ];
  await rejects(
    safeFetch.assertSafeHttpUrl('https://cdn.example.com/a.png', { lookup: lookupMixed }),
    'ERR_UNSAFE_URL',
    'mixed DNS answer',
  );

  const lookupPrivate = async () => [{ address: '127.0.0.1', family: 4 }];
  await rejects(
    safeFetch.assertSafeHttpUrl('https://rebind.example.com/a.png', { lookup: lookupPrivate }),
    'ERR_UNSAFE_URL',
    'private A record',
  );

  const lookupV6 = async () => [{ address: '::1', family: 6 }];
  await rejects(
    safeFetch.assertSafeHttpUrl('https://v6.example.com/a.png', { lookup: lookupV6 }),
    'ERR_UNSAFE_URL',
    'loopback AAAA',
  );

  const lookupFail = async () => {
    throw new Error('ENOTFOUND');
  };
  await rejects(
    safeFetch.assertSafeHttpUrl('https://missing.example.com/a.png', { lookup: lookupFail }),
    'ERR_DNS',
    'DNS failure',
  );

  const lookupPublic = async () => [{ address: '93.184.216.34', family: 4 }];
  const calls = [];
  const body = await safeFetch.safeFetchBuffer('https://cdn.example.com/img.png?x=1', {
    lookup: lookupPublic,
    request: async (opts) => {
      calls.push(opts);
      return { statusCode: 200, headers: {}, body: Buffer.from('PNGDATA') };
    },
  });
  eq(body.toString(), 'PNGDATA');
  eq(calls.length, 1);
  eq(calls[0].address, '93.184.216.34');
  eq(calls[0].url.hostname, 'cdn.example.com');
  eq(calls[0].url.pathname, '/img.png');
  // Dual-stack host: IPv4 is tried first; a connection-level failure falls
  // through to the other validated address (IPv6), still pinned.
  const tried = [];
  const dualBody = await safeFetch.safeFetchBuffer('https://dual.example.com/x', {
    lookup: async () => [
      { address: '2606:4700:4700::1111', family: 6 },
      { address: '93.184.216.34', family: 4 },
    ],
    request: async (opts) => {
      tried.push(opts.address);
      if (opts.address === '93.184.216.34') throw new Error('ENETUNREACH');
      return { statusCode: 200, headers: {}, body: Buffer.from('v6-ok') };
    },
  });
  eq(dualBody.toString(), 'v6-ok');
  eq(tried, ['93.184.216.34', '2606:4700:4700::1111'], 'IPv4 preferred, IPv6 used as fallback');
  // A policy error (SafeFetchError) is never retried on another address.
  let attempts = 0;
  await rejects(
    safeFetch.safeFetchBuffer('https://dual.example.com/x', {
      lookup: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '2606:4700:4700::1111', family: 6 },
      ],
      request: async () => {
        attempts += 1;
        throw new safeFetch.SafeFetchError('Response too large', 'ERR_TOO_LARGE');
      },
    }),
    'ERR_TOO_LARGE',
    'policy error',
  );
  eq(attempts, 1, 'SafeFetchError is not retried');

  // An IP literal skips DNS entirely.
  let lookedUp = false;
  const ipBody = await safeFetch.safeFetchBuffer('https://93.184.216.34/x', {
    lookup: async () => {
      lookedUp = true;
      return [];
    },
    request: async () => ({ statusCode: 200, headers: {}, body: Buffer.from('ok') }),
  });
  eq(ipBody.toString(), 'ok');
  eq(lookedUp, false, 'IP literal does not trigger DNS');
});

test('safeFetch: redirects are re-validated at every hop; status, redirect count and size are enforced', async () => {
  const lookupPublic = async () => [{ address: '93.184.216.34', family: 4 }];
  // Redirect to cloud metadata must be refused before a second request.
  let requests = 0;
  await rejects(
    safeFetch.safeFetchBuffer('https://cdn.example.com/start', {
      lookup: lookupPublic,
      request: async () => {
        requests += 1;
        return {
          statusCode: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
          body: Buffer.alloc(0),
        };
      },
    }),
    'ERR_UNSAFE_URL',
    'redirect to metadata',
  );
  eq(requests, 1, 'blocked redirect is never requested');

  // Redirect to another public host is followed and re-validated.
  const seen = [];
  const body = await safeFetch.safeFetchBuffer('https://cdn.example.com/start', {
    lookup: lookupPublic,
    request: async (opts) => {
      seen.push(opts.url.href);
      if (opts.url.pathname === '/start')
        return { statusCode: 301, headers: { location: '/next' }, body: Buffer.alloc(0) };
      return { statusCode: 200, headers: {}, body: Buffer.from('final') };
    },
  });
  eq(body.toString(), 'final');
  eq(seen, ['https://cdn.example.com/start', 'https://cdn.example.com/next']);

  // Relative redirect to a private IP literal.
  await rejects(
    safeFetch.safeFetchBuffer('https://cdn.example.com/start', {
      lookup: lookupPublic,
      request: async () => ({
        statusCode: 302,
        headers: { location: 'http://10.1.2.3/secret' },
        body: Buffer.alloc(0),
      }),
    }),
    'ERR_UNSAFE_URL',
    'redirect to private IP',
  );

  // Redirect loop stops after maxRedirects.
  let hops = 0;
  await rejects(
    safeFetch.safeFetchBuffer('https://cdn.example.com/loop', {
      lookup: lookupPublic,
      maxRedirects: 2,
      request: async () => {
        hops += 1;
        return { statusCode: 302, headers: { location: 'https://cdn.example.com/loop' }, body: Buffer.alloc(0) };
      },
    }),
    'ERR_TOO_MANY_REDIRECTS',
    'redirect loop',
  );
  eq(hops, 3, 'initial request + maxRedirects hops');

  // Non-2xx status.
  await rejects(
    safeFetch.safeFetchBuffer('https://cdn.example.com/missing', {
      lookup: lookupPublic,
      request: async () => ({ statusCode: 404, headers: {}, body: Buffer.from('no') }),
    }),
    'ERR_HTTP_STATUS',
    '404',
  );

  // Oversized body.
  await rejects(
    safeFetch.safeFetchBuffer('https://cdn.example.com/big', {
      lookup: lookupPublic,
      maxBytes: 4,
      request: async () => ({ statusCode: 200, headers: {}, body: Buffer.from('123456789') }),
    }),
    'ERR_TOO_LARGE',
    'oversized body',
  );
});

test('safeFetch: default downloader refuses internal URLs without any network access', async () => {
  await rejects(safeFetch.safeFetchBuffer('http://127.0.0.1:1/x'), 'ERR_UNSAFE_URL', 'loopback');
  await rejects(safeFetch.safeFetchBuffer('http://169.254.169.254/latest/meta-data/'), 'ERR_UNSAFE_URL', 'metadata');
  await rejects(safeFetch.safeFetchBuffer('file:///etc/passwd'), 'ERR_UNSAFE_URL', 'file scheme');
});

test('component rate limiter: per-user window, per-namespace window and duplicate interaction ids', () => {
  const now = 1_000_000;
  const userLimit = new ComponentRateLimiter({ limit: 3, windowMs: 5000, actionLimit: 100, actionWindowMs: 5000 });
  const inter = (n, customId = 'games:toggle:1') => ({ id: `i${n}`, customId, user: { id: 'u1' } });
  eq(userLimit.check(inter(1), now).allowed, true);
  eq(userLimit.check(inter(2), now).allowed, true);
  eq(userLimit.check(inter(3), now).allowed, true);
  const fourth = userLimit.check(inter(4), now);
  eq(fourth.allowed, false);
  assert(fourth.retryAfterMs > 0 && fourth.retryAfterMs <= 5000, 'retryAfterMs is reported');
  eq(userLimit.check(inter(5), now + 5001).allowed, true, 'window slides open again');

  const nsLimit = new ComponentRateLimiter({ limit: 100, windowMs: 5000, actionLimit: 2, actionWindowMs: 2000 });
  eq(nsLimit.check({ id: 'a', customId: 'games:toggle', user: { id: 'u2' } }, now).allowed, true);
  eq(nsLimit.check({ id: 'b', customId: 'games:toggle', user: { id: 'u2' } }, now).allowed, true);
  eq(
    nsLimit.check({ id: 'c', customId: 'games:toggle', user: { id: 'u2' } }, now).allowed,
    false,
    'same namespace blocked',
  );
  eq(
    nsLimit.check({ id: 'd', customId: 'shop:buy', user: { id: 'u2' } }, now).allowed,
    true,
    'other namespace still allowed',
  );
  eq(
    nsLimit.check({ id: 'e', customId: 'games:toggle', user: { id: 'u3' } }, now).allowed,
    true,
    'other user unaffected',
  );

  const dup = new ComponentRateLimiter({ limit: 100, windowMs: 5000, actionLimit: 100, actionWindowMs: 2000 });
  const same = { id: 'interaction-42', customId: 'games:toggle', user: { id: 'u4' } };
  eq(dup.check(same, now).allowed, true);
  const second = dup.check(same, now);
  eq(second.allowed, false);
  eq(second.duplicate, true, 'same interaction id is flagged as duplicate');
  dup.clear();
  eq(dup.check(same, now).allowed, true, 'clear resets all windows');

  const m = new SlidingWindow(2, 1000);
  eq(m.hit('k', now).allowed, true);
  eq(m.hit('k', now).allowed, true);
  eq(m.hit('k', now).allowed, false);
  eq(m.hit('k', now + 1001).allowed, true);
  eq(namespaceOf('games:btn'), 'games');
  eq(namespaceOf('give_yes'), 'give_yes');
  eq(namespaceOf(''), 'unknown');
});

test('component rate limiter: wired into interactionCreate, slash commands bypass, duplicates are ignored', async () => {
  const w = await createWorld();
  try {
    w.app.componentLimiter = new ComponentRateLimiter({
      limit: 2,
      windowMs: 60000,
      actionLimit: 10,
      actionWindowMs: 60000,
    });
    const mk = (id, customId = 'noop:test') => {
      const i = w.interaction('button', { customId, user: w.user.user, member: w.user });
      i.id = id;
      return i;
    };
    const a = mk('int-a');
    await interactionCreate.execute(w.app, a);
    const b = mk('int-b');
    await interactionCreate.execute(w.app, b);
    const c = mk('int-c');
    await interactionCreate.execute(w.app, c);
    eq(c.responses.length, 1, 'third interaction in the window is answered with a notice');
    eq(c.last().type, 'reply');
    assert(String(c.last().content).includes('Too many interactions'), 'slow-down notice is shown');
    eq(c.last().flags, 64, 'notice is ephemeral');
    eq(c.last().allowedMentions, { parse: [] }, 'notice cannot mention anyone');
    eq((a.responses || []).length, 0, 'allowed unknown interaction just passes through');

    // Same interaction id processed twice (Discord retry) is ignored silently the second time.
    w.app.componentLimiter = new ComponentRateLimiter({
      limit: 100,
      windowMs: 60000,
      actionLimit: 100,
      actionWindowMs: 60000,
    });
    const first = mk('int-same');
    await interactionCreate.execute(w.app, first);
    await interactionCreate.execute(w.app, first);
    const dup = mk('int-same');
    await interactionCreate.execute(w.app, dup);
    eq(dup.responses.length, 0, 'duplicate interaction id gets no second response');

    // Admin confirm-style modal/select are covered too.
    const sel = w.interaction('select', { customId: 'noop:select', user: w.user.user, member: w.user, values: ['x'] });
    sel.id = 'int-sel';
    await interactionCreate.execute(w.app, sel);

    // Slash (chat input) commands must not consume the component limiter.
    let checks = 0;
    w.app.componentLimiter = {
      check() {
        checks += 1;
        return { allowed: false };
      },
    };
    const chat = w.interaction('chat', { commandName: 'not-a-real-command', user: w.user.user, member: w.user });
    chat.id = 'int-chat';
    await interactionCreate.execute(w.app, chat);
    eq(checks, 0, 'chat-input commands bypass the component limiter');
  } finally {
    w.cleanup();
  }
});

test('backup verification: corrupt/truncated JSON backups never overwrite live data and newest-valid is chosen', () => {
  const dir = tmp();
  try {
    const live = path.join(dir, 'milan-db.json');
    fs.writeFileSync(live, JSON.stringify({ live: true, coins: { g: { u: 9 } } }));
    const backupDir = path.join(dir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const older = path.join(backupDir, 'milan-db.json.2026-01-01T00-00-00-000Z.bak');
    const newer = path.join(backupDir, 'milan-db.json.2026-01-02T00-00-00-000Z.bak');
    fs.writeFileSync(older, JSON.stringify({ coins: { g: { u: 1 } }, from: 'older' }));
    fs.writeFileSync(newer, '{"coins": {"g": {"u": 2'); // truncated JSON
    setUtimes(older, Date.parse('2026-01-01T00:00:00Z'));
    setUtimes(newer, Date.parse('2026-01-02T00:00:00Z'));

    eq(backupsApi.verifyBackupFile(older).ok, true, 'valid JSON backup accepted');
    eq(backupsApi.verifyBackupFile(newer).ok, false, 'truncated JSON backup rejected');
    eq(backupsApi.verifyJsonBackupFile(older).ok, true);
    eq(backupsApi.verifyJsonBackupFile(newer).ok, false);

    // A non-object JSON root is not a valid store file.
    const arr = path.join(backupDir, 'milan-db.json.arr.bak');
    fs.writeFileSync(arr, '[1,2,3]');
    eq(backupsApi.verifyJsonBackupFile(arr).ok, false, 'array root rejected');
    fs.writeFileSync(arr, 'null');
    eq(backupsApi.verifyJsonBackupFile(arr).ok, false, 'null root rejected');

    // Explicit restore of the corrupt backup throws and leaves the live file byte-identical.
    const before = fs.readFileSync(live, 'utf8');
    let err = null;
    try {
      backupsApi.restoreFileBackup(live, newer, { type: 'json' });
    } catch (e) {
      err = e;
    }
    assert(err && /verification failed/.test(err.message), 'restore rejects corrupt backup');
    eq(fs.readFileSync(live, 'utf8'), before, 'live file untouched after rejected restore');
    eq(fs.readdirSync(dir).filter((f) => f.includes('.corrupt-')).length, 0, 'no safety copy for rejected restore');
    eq(fs.readdirSync(dir).filter((f) => f.includes('.restore.tmp')).length, 0, 'no temp files left behind');

    // restoreLatestBackup skips the newer corrupt file and restores the older valid one.
    const restored = backupsApi.restoreLatestBackup(live, { type: 'auto' });
    eq(restored, live, 'restore reports the restored live path');
    eq(JSON.parse(fs.readFileSync(live, 'utf8')).from, 'older', 'live file now has the valid backup content');
    eq(
      fs.readdirSync(dir).filter((f) => f.startsWith('milan-db.json.corrupt-')).length,
      1,
      'previous live file kept as safety copy',
    );
    eq(fs.readdirSync(dir).filter((f) => f.includes('.restore.tmp')).length, 0, 'atomic restore leaves no temp file');

    // Backups that are all invalid -> nothing restored and live file untouched.
    fs.writeFileSync(older, 'not json at all');
    fs.writeFileSync(newer, '');
    const live2 = fs.readFileSync(live, 'utf8');
    eq(backupsApi.restoreLatestBackup(live, { type: 'json' }), null);
    eq(fs.readFileSync(live, 'utf8'), live2, 'no valid backup means live data is untouched');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('backup verification: SQLite backups are header/integrity checked and corrupt restores keep the live DB', () => {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch (_) {
    return;
  }
  const dir = tmp();
  try {
    const sqlite = new DatabaseSync(path.join(dir, '777.db'));
    sqlite.exec('CREATE TABLE kv (k TEXT PRIMARY KEY, v INTEGER)');
    sqlite.prepare('INSERT INTO kv (k, v) VALUES (?, ?)').run('coins', 77);
    const dest = backupsApi.backupSqlite(sqlite, path.join(dir, '777.db'), { label: '777', keep: 2 });
    assert(dest && fs.existsSync(dest), 'snapshot created');
    // Verify the backup while the DB is still open (read-only check).
    eq(backupsApi.verifySqliteBackupFile(dest).ok, true, 'consistent snapshot passes verification');
    sqlite.close();

    // Garbage with a .db name is rejected.
    const text = path.join(dir, '777.db.fake.bak');
    fs.writeFileSync(text, 'this is not sqlite');
    eq(backupsApi.verifySqliteBackupFile(text).ok, false);
    // Correct 16-byte header but truncated body is rejected.
    const headerOnly = path.join(dir, '777.db.header.bak');
    fs.writeFileSync(headerOnly, Buffer.concat([Buffer.from('SQLite format 3\0', 'latin1'), Buffer.alloc(40)]));
    eq(backupsApi.verifySqliteBackupFile(headerOnly).ok, false);
    // A SQLite file with flipped bytes fails integrity_check.
    const corrupt = path.join(dir, '777.db.corrupt.bak');
    const bytes = Buffer.from(fs.readFileSync(dest));
    for (let i = 100; i < bytes.length; i += 7) bytes[i] ^= 0xff;
    fs.writeFileSync(corrupt, bytes);
    eq(backupsApi.verifySqliteBackupFile(corrupt).ok, false, 'flipped bytes fail integrity check');

    // Live DB with a WAL sidecar: a rejected restore must not touch the DB or delete the WAL.
    fs.writeFileSync(path.join(dir, '777.db'), fs.readFileSync(dest));
    fs.writeFileSync(path.join(dir, '777.db-wal'), 'wal-sidecar');
    const liveBytes = fs.readFileSync(path.join(dir, '777.db'));
    let err = null;
    try {
      backupsApi.restoreSqliteBackup(path.join(dir, '777.db'), corrupt);
    } catch (e) {
      err = e;
    }
    assert(err && /sqlite backup verification failed/.test(err.message), 'corrupt SQLite restore rejected');
    assert(fs.readFileSync(path.join(dir, '777.db')).equals(liveBytes), 'live SQLite file untouched');
    assert(fs.existsSync(path.join(dir, '777.db-wal')), 'WAL sidecar kept when restore is rejected');

    // Valid restore still works and removes stale WAL/SHM.
    backupsApi.restoreSqliteBackup(path.join(dir, '777.db'), dest);
    assert(
      !fs.existsSync(path.join(dir, '777.db-wal')) && !fs.existsSync(path.join(dir, '777.db-shm')),
      'sidecars removed after valid restore',
    );
    const check = new DatabaseSync(path.join(dir, '777.db'));
    eq(Number(check.prepare('SELECT v FROM kv WHERE k = ?').get('coins').v), 77);
    check.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('shop: mediaFromUrl refuses internal image URLs before storing or downloading', async () => {
  const w = await createWorld();
  try {
    eq(await w.app.shop.mediaFromUrl('http://127.0.0.1/secret.png', 'r1'), null);
    eq(await w.app.shop.mediaFromUrl('http://169.254.169.254/latest/meta-data/x.gif', 'r1'), null);
    eq(await w.app.shop.mediaFromUrl('file:///etc/passwd', 'r1'), null);
    eq(await w.app.shop.mediaFromUrl('not a url', 'r1'), null);
  } finally {
    w.cleanup();
  }
});

// The music path hands a member's link to yt-dlp, a process that will fetch
// anything. Checking only the literal URL let a public-looking name that
// resolves to a private address through, so the hostname is resolved too.
test('music: a link whose name resolves to a private address is refused before yt-dlp runs', async () => {
  const { YouTubeSource } = require('../src/musicbot/music/sources/youtube');
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const base = { ffmpegPath: 'ffmpeg', databaseDir: os.tmpdir(), searchTimeoutMs: 200, streamTimeoutMs: 200 };
  const inside = new YouTubeSource({
    config: { ...base, lookup: async () => [{ address: '10.1.2.3', family: 4 }] },
    logger,
  });
  const outside = new YouTubeSource({
    config: { ...base, lookup: async () => [{ address: '93.184.216.34', family: 4 }] },
    logger,
  });

  // A public-looking name that answers with a private address is refused.
  eq(await inside.assertPlayableUrl('http://media.example.com/song'), false, 'a private answer is refused');
  eq(
    await inside.resolve('http://media.example.com/song', {}).then(
      () => 'resolved',
      (e) => e.code,
    ),
    'BLOCKED_URL',
    'resolve refuses it too, before any child process',
  );

  // The same name with a public answer is allowed, and the known music hosts
  // need no lookup at all.
  eq(await outside.assertPlayableUrl('http://media.example.com/song'), true, 'a public answer is allowed');
  eq(await outside.assertPlayableUrl('https://soundcloud.com/artist/track'), true, 'a known music host is allowed');
  eq(await outside.assertPlayableUrl('http://127.0.0.1:8080/admin'), false, 'loopback is still refused');
});

run('security hardening tests');
