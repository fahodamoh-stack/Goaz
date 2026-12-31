'use strict';

// The site's HTTP routes (not just the service layer): who may call what, and
// that nothing is rendered for the wrong caller.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, eq, run } = require('./helpers/harness');
const { Accounts, hashLicenceKey } = require('../web/accounts/service');
const licenceKeys = require('../src/licensing/keys');
const { createRoutes } = require('../web/accounts/routes');

const BASE = 'http://127.0.0.1:8787';

function fakeRes(w) {
  return {
    status: null,
    headers: {},
    writeHead(status, headers) {
      this.status = status;
      Object.assign(this.headers, headers || {});
      w.sent.push({ status, payload: '', headers: this.headers });
    },
    end() {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
  };
}

function makeWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goaz-routes-'));
  const botStorePath = path.join(dir, 'milan-db.json');
  const key = licenceKeys.generate().key;
  fs.writeFileSync(
    botStorePath,
    JSON.stringify({
      licenseKeys: {
        [hashLicenceKey(key)]: {
          id: hashLicenceKey(key).slice(0, 10),
          hash: hashLicenceKey(key),
          prefix: key.slice(0, 6),
          plan: 'pro',
          termDays: 30,
          graceDays: 3,
          revoked: false,
          activations: [],
        },
      },
    }),
  );
  const configFile = path.join(dir, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({ superusers: ['1093503191951347783'] }));
  const accounts = new Accounts({ dbPath: path.join(dir, 'accounts.db'), botStorePath, configFile });
  accounts.upsertAccount('500000000000000001', 'customer');
  const routes = createRoutes({ accounts, env: {} });
  const sent = [];
  let limitedVerdict = 0;
  let body = {};
  const ctxFor = (session, extra = {}) => ({
    load: () => ({ entries: [] }),
    send: (res, status, payload, headers) => {
      sent.push({ status, payload, headers });
      return true;
    },
    readBody: async () => JSON.stringify(body),
    limited: () => limitedVerdict,
    cookie: (name, value) => `${name}=${encodeURIComponent(value)}`,
    parseCookies: () => ({}),
    makeSession: () => 'signed',
    discord: async () => ({ json: {} }),
    BASE_URL: BASE,
    SESSION_TTL_MS: 1000,
    ...extra,
  });
  return {
    dir,
    key,
    accounts,
    routes,
    sent,
    ctxFor,
    setBody: (v) => {
      body = v;
    },
    setLimited: (v) => {
      limitedVerdict = v;
    },
    last: () => sent[sent.length - 1],
    cleanup: () => {
      accounts.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const customer = { id: '500000000000000001', name: 'customer' };
const owner = { id: '1093503191951347783', name: 'owner' };

test('routes: the licence API refuses no session, a foreign origin, and a rate-limited caller', async () => {
  const w = makeWorld();
  try {
    const url = new URL(`${BASE}/api/account/licence`);
    const pathname = '/api/account/licence';
    const req = (headers = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers } });
    w.setBody({ key: w.key });

    await w.routes.handle(req(), {}, { ...w.ctxFor(null), url, pathname, session: null });
    eq(w.last().status, 401, 'no session is refused');

    await w.routes.handle(
      req({ origin: 'https://evil.example' }),
      {},
      { ...w.ctxFor(customer), url, pathname, session: customer },
    );
    eq(w.last().status, 403, 'a foreign origin is refused');

    w.setLimited(7);
    await w.routes.handle(req({ origin: BASE }), {}, { ...w.ctxFor(customer), url, pathname, session: customer });
    eq(w.last().status, 429, 'a rate-limited caller is refused');
    w.setLimited(0);

    await w.routes.handle(req({ origin: BASE }), {}, { ...w.ctxFor(customer), url, pathname, session: customer });
    eq(w.last().status, 200, 'a valid key activates');
    eq(w.last().payload.plan, 'pro');
    eq(w.accounts.accountByDiscordId(customer.id).plan, 'pro');
  } finally {
    w.cleanup();
  }
});

test('routes: /api/account only ever answers for the signed-in account', async () => {
  const w = makeWorld();
  try {
    const url = new URL(`${BASE}/api/account`);
    const pathname = '/api/account';
    await w.routes.handle({ method: 'GET', headers: {} }, {}, { ...w.ctxFor(null), url, pathname, session: null });
    eq(w.last().status, 401, 'no session is refused');

    await w.routes.handle(
      { method: 'GET', headers: {} },
      {},
      { ...w.ctxFor(customer), url, pathname, session: customer },
    );
    eq(w.last().status, 200);
    eq(w.last().payload.account.discordId, customer.id, 'the answer is the caller, never another account');
    assert(!JSON.stringify(w.last().payload).includes(w.key), 'the licence key text is never echoed');
  } finally {
    w.cleanup();
  }
});

test('routes: /claim never renders the key for a signed-out caller and escapes it in HTML', async () => {
  const w = makeWorld();
  try {
    const key = '<script>alert(1)</script>';
    const url = new URL(`${BASE}/claim?key=${encodeURIComponent(key)}`);
    const pathname = '/claim';
    await w.routes.handle({ method: 'GET', headers: {} }, fakeRes(w), {
      ...w.ctxFor(null),
      url,
      pathname,
      session: null,
    });
    eq(w.last().status, 302, 'a redirect, not a page');
    assert(String(w.last().headers['Set-Cookie'] || '').startsWith('goaz_claim='), 'the key waits in a cookie');
    assert(!JSON.stringify(w.last().payload || '').includes('<script>'), 'the key is not rendered to a stranger');

    await w.routes.handle(
      { method: 'GET', headers: {} },
      {},
      { ...w.ctxFor(customer), url, pathname, session: customer },
    );
    eq(w.last().status, 200);
    assert(!String(w.last().payload).includes('<script>alert'), 'a key is HTML-escaped, never injected');
    assert(String(w.last().payload).includes('&lt;script&gt;'), 'and still shown, escaped');
  } finally {
    w.cleanup();
  }
});

test('routes: pricing and /join are public, and /join without Discord credentials says so', async () => {
  const w = makeWorld();
  try {
    const pricing = new URL(`${BASE}/pricing`);
    await w.routes.handle(
      { method: 'GET', headers: {} },
      {},
      { ...w.ctxFor(null), url: pricing, pathname: '/pricing', session: null },
    );
    eq(w.last().status, 200, 'pricing is public');
    assert(String(w.last().payload).includes('$5'), 'the Pro price is shown');

    const join = new URL(`${BASE}/join`);
    await w.routes.handle(
      { method: 'GET', headers: {} },
      {},
      { ...w.ctxFor(null), url: join, pathname: '/join', session: null },
    );
    eq(w.last().status, 200, 'the sign-in page is public');

    const go = new URL(`${BASE}/join?go=1`);
    await w.routes.handle(
      { method: 'GET', headers: {} },
      {},
      { ...w.ctxFor(null), url: go, pathname: '/join', session: null },
    );
    eq(w.last().status, 500, 'without DISCORD_CLIENT_ID/SECRET it refuses instead of half-signing in');
  } finally {
    w.cleanup();
  }
});

test('routes: an unknown path is not answered by the accounts module', async () => {
  const w = makeWorld();
  try {
    const url = new URL(`${BASE}/api/whatever`);
    const answered = await w.routes.handle(
      { method: 'GET', headers: {} },
      {},
      { ...w.ctxFor(owner), url, pathname: '/api/whatever', session: owner },
    );
    eq(answered, false, 'the module leaves other paths to the server');
  } finally {
    w.cleanup();
  }
});

run('site route tests');
