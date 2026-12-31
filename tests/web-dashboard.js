'use strict';

// The web dashboard: themes, per-user preference, session lifetime, the host
// guard, the shop section and the whole sign-in round trip against a local stub
// of Discord's OAuth endpoints. Nothing here talks to Discord itself.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { test, assert, eq, run } = require('./helpers/harness');

const PORT = 18787;
const STUB_PORT = 18788;
const BASE = `http://127.0.0.1:${PORT}`;
const PREF_FILE = '/tmp/goaz-web-test-prefs.json';
const STORE_FILE = '/tmp/goaz-web-test-db.json';

process.env.WEB_PORT = String(PORT);
process.env.WEB_HOST = '127.0.0.1';
process.env.WEB_BASE_URL = BASE;
process.env.DISCORD_CLIENT_ID = 'test-client';
process.env.DISCORD_CLIENT_SECRET = 'test-secret';
process.env.DISCORD_API_BASE = `http://127.0.0.1:${STUB_PORT}`;
process.env.DISCORD_AUTHORIZE_URL = `http://127.0.0.1:${STUB_PORT}/authorize`;
process.env.WEB_PREF_FILE = PREF_FILE;
process.env.GLORY_DATA_FILE = STORE_FILE;
process.env.WEB_SESSION_SECRET = 'test-session-secret-that-is-long-enough';

const web = require('../web/server');
const { THEMES, THEME_IDS } = require('../web/themes');
const SUPER_ONE = '1093503191951347783';

const ROOT = path.join(__dirname, '..');

function resetPrefs() {
  try {
    fs.unlinkSync(PREF_FILE);
  } catch (_) {
    /* nothing saved yet */
  }
}

function writeStore(items) {
  fs.writeFileSync(STORE_FILE, JSON.stringify(items ? { shopItems: items } : {}, null, 2));
}

// ----- unit-level -----

test('themes: every advertised theme is a finished look in the stylesheet', () => {
  const css = fs.readFileSync(path.join(ROOT, 'web', 'style.css'), 'utf8');
  assert(THEMES.length >= 5, 'several themes to choose from');
  eq(THEMES[0].id, 'midnight', 'the default theme is first');
  for (const id of THEME_IDS) {
    const block = css.match(new RegExp(`html\\[data-theme='${id}'\\]\\s*\\{([\\s\\S]*?)\\}`));
    assert(block, `${id} has a block in style.css`);
    for (const token of ['--bg:', '--panel:', '--text:', '--accent:', '--muted:', '--line:', '--field-bg:']) {
      assert(block[1].includes(token), `${id} sets ${token}`);
    }
  }
  // The page shell must take the theme from the server, not a hardcoded default.
  const shell = fs.readFileSync(path.join(ROOT, 'web', 'ui.html'), 'utf8');
  assert(shell.includes('data-theme="__THEME__"'), 'the shell leaves the theme to the server');
});

test('themes: saved per user, validated, and unknown ids refused', () => {
  resetPrefs();
  eq(web.themeFor('111'), 'midnight', 'a new user gets the default');
  eq(web.setThemeFor('111', 'nile'), 'nile', 'a known theme saves');
  eq(web.themeFor('111'), 'nile', 'and reads back');
  eq(web.themeFor('222'), 'midnight', 'another user keeps their own choice');
  eq(web.setThemeFor('222', 'paper'), 'paper');
  eq(web.themeFor('111'), 'nile', 'saving one user does not move another');
  eq(web.setThemeFor('111', 'chartreuse'), null, 'an unknown theme is refused');
  eq(web.themeFor('111'), 'nile', 'a refused theme changes nothing');
  const saved = JSON.parse(fs.readFileSync(PREF_FILE, 'utf8'));
  eq(saved.themes['111'], 'nile', 'the preference is on disk, not in the browser');
  resetPrefs();
});

test('sessions: signed, revocable on sign-out, and closed when idle', () => {
  const user = { id: '111', username: 'Owner' };
  const cookie = web.makeSession(user);
  const req = { headers: { cookie: `goaz_session=${cookie}` } };
  eq(web.readSession(req)?.id, '111', 'a fresh session reads back');

  web.endSession(req);
  eq(web.readSession(req), null, 'sign-out really ends it server-side');

  const second = web.makeSession(user);
  const secondReq = { headers: { cookie: `goaz_session=${second}` } };
  assert(web.readSession(secondReq), 'a second sign-in still works');
  const tampered = `${second.slice(0, -2)}xx`;
  eq(web.readSession({ headers: { cookie: `goaz_session=${tampered}` } }), null, 'a tampered cookie is refused');

  const nonce = [...web.sessions.keys()].pop();
  web.sessions.get(nonce).lastSeen = Date.now() - 3 * 60 * 60 * 1000;
  eq(web.readSession(secondReq), null, 'a session idle past the window is refused');
});

test('host guard: one hostname only', () => {
  assert(web.hostAllowed('127.0.0.1:18787'), 'the configured host passes');
  assert(!web.hostAllowed('evil.example'), 'a rebound host is refused');
  assert(!web.hostAllowed(''), 'a missing host is refused');
});

test('headers: framing, sniffing and a same-origin policy are all set', () => {
  const headers = web.securityHeaders();
  assert(headers['Content-Security-Policy'].includes("frame-ancestors 'none'"), 'no framing');
  assert(headers['Content-Security-Policy'].includes("object-src 'none'"), 'no plugins');
  eq(headers['X-Frame-Options'], 'DENY');
  eq(headers['X-Content-Type-Options'], 'nosniff');
  assert(headers['Permissions-Policy'].includes('camera=()'), 'device APIs off');
  eq(headers['Strict-Transport-Security'], undefined, 'no HSTS while serving plain http');
});

// ----- http-level -----

function request(pathname, options = {}) {
  return requestUrl(new URL(pathname, BASE).toString(), options);
}

function requestUrl(absolute, options = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(absolute);
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: options.method || 'GET',
        headers: options.headers || {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function stubDiscord() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${STUB_PORT}`);
      if (url.pathname === '/authorize') {
        const redirect = url.searchParams.get('redirect_uri');
        const state = url.searchParams.get('state');
        res.writeHead(302, { Location: `${redirect}?code=test-code&state=${state}` });
        return res.end();
      }
      if (url.pathname === '/oauth2/token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ access_token: 'test-token', token_type: 'Bearer' }));
      }
      if (url.pathname === '/users/@me') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: SUPER_ONE, username: 'Owner', global_name: 'Owner' }));
      }
      res.writeHead(404);
      res.end('{}');
    });
    server.listen(STUB_PORT, '127.0.0.1', () => resolve(server));
  });
}

test('web: sign-in, theme switch, save refusal and sign-out over real http', async () => {
  const stub = await stubDiscord();
  await new Promise((resolve) => web.server.listen(PORT, '127.0.0.1', resolve));
  try {
    // A foreign Host header is refused before anything else happens.
    const rebinding = await request('/', { headers: { Host: 'evil.example' } });
    eq(rebinding.status, 421, 'a rebound host is refused');

    const anonymous = await request('/api/state');
    eq(anonymous.status, 401, 'the settings API needs a session');

    // A customer account signs in through /join and gets the same cookie. That
    // session must not open the dashboard or read the bot's configuration.
    const customerCookie = `goaz_session=${web.makeSession({ id: '424242424242424242', username: 'customer' })}`;
    eq(web.isDashboardUser({ id: '424242424242424242' }), false, 'a customer id is not a dashboard user');
    const customerState = await request('/api/state', { headers: { cookie: customerCookie } });
    eq(customerState.status, 403, 'a customer session cannot read the bot settings');
    const customerPage = await request('/', { headers: { cookie: customerCookie } });
    eq(customerPage.status, 403, 'a customer session does not get the dashboard page');
    assert(customerPage.body.includes('Sign in with Discord'), 'it gets the sign-in page instead');
    const customerAccount = await request('/api/account', { headers: { cookie: customerCookie } });
    eq(customerAccount.status, 200, 'their own account API still works');

    // Sign in through the stub exactly as a browser would.
    const login = await request('/login');
    eq(login.status, 302, '/login redirects to Discord');
    const oauthCookie = String(login.headers['set-cookie']).split(';')[0];
    assert(oauthCookie.startsWith('goaz_oauth='), 'the state cookie is set');
    const authorize = await requestUrl(login.headers.location);
    eq(authorize.status, 302, 'the stub authorizes and sends the code back');
    const callback = await requestUrl(authorize.headers.location, { headers: { cookie: oauthCookie } });
    eq(callback.status, 302, 'the callback signs the superuser in');
    const sessionCookie = String(callback.headers['set-cookie'])
      .split(',')
      .map((part) => part.trim())
      .find((part) => part.startsWith('goaz_session='))
      .split(';')[0];
    assert(sessionCookie.includes('goaz_session='), 'a session cookie came back');

    const state = await request('/api/state', { headers: { cookie: sessionCookie } });
    eq(state.status, 200);
    const payload = JSON.parse(state.body);
    eq(payload.theme, 'midnight', 'the default theme is served with the state');
    eq(payload.themes.length, THEMES.length, 'every theme is offered');
    const shop = payload.sections.find((section) => section.id === 'shop');
    assert(shop.entries.length >= 1, 'the shop section always explains itself');

    const wrongOrigin = await request('/api/theme', {
      method: 'POST',
      headers: { cookie: sessionCookie, 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ theme: 'nile' }),
    });
    eq(wrongOrigin.status, 403, 'a cross-origin theme change is refused');

    const themed = await request('/api/theme', {
      method: 'POST',
      headers: { cookie: sessionCookie, 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({ theme: 'obsidian' }),
    });
    eq(themed.status, 200, 'a same-origin theme change is accepted');
    eq(JSON.parse(themed.body).theme, 'obsidian');
    const after = JSON.parse((await request('/api/state', { headers: { cookie: sessionCookie } })).body);
    eq(after.theme, 'obsidian', 'the theme follows the user across requests');

    const badTheme = await request('/api/theme', {
      method: 'POST',
      headers: { cookie: sessionCookie, 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({ theme: 'chartreuse' }),
    });
    eq(badTheme.status, 400, 'an unknown theme is refused');

    const noOrigin = await request('/api/settings', {
      method: 'POST',
      headers: { cookie: sessionCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'prefix', value: '!' }),
    });
    eq(noOrigin.status, 403, 'a write with no Origin is refused');

    const page = await request('/', { headers: { cookie: sessionCookie } });
    eq(page.status, 200);
    assert(page.body.includes('data-theme="obsidian"'), 'the page opens in the saved theme');
    assert(
      page.body.includes('\u0641\u0647\u062f \u0627\u0633\u062f \u0627\u0644\u0633\u062c\u0648\u0646'),
      'the brand mark is on the page',
    );

    const out = await request('/logout', { headers: { cookie: sessionCookie } });
    eq(out.status, 302, 'sign-out redirects');
    const revoked = await request('/api/state', { headers: { cookie: sessionCookie } });
    eq(revoked.status, 401, 'the old cookie is dead after sign-out');
  } finally {
    await new Promise((resolve) => web.server.close(resolve));
    await new Promise((resolve) => stub.close(resolve));
  }
});

test('shop: the section shows the live catalogue from the bot database', () => {
  writeStore([
    { roleId: '900000000000000001', price: 5000 },
    { roleId: '900000000000000002', price: 12000 },
  ]);
  const payload = web.statePayload('111');
  const shop = payload.sections.find((section) => section.id === 'shop');
  eq(shop.entries.length, 2, 'both catalogue items are listed');
  eq(shop.entries[0].value, 5000, 'with the price the bot holds');
  eq(shop.entries[0].editable, false, 'read-only: the bot owns that file');
  eq(shop.entries[0].key, 'shop.price.900000000000000001');

  writeStore(null);
  const empty = web.statePayload('111').sections.find((section) => section.id === 'shop');
  eq(empty.entries.length, 1, 'an empty catalogue is explained, not shown as 0');
  assert(/\/shop add/.test(empty.entries[0].value), 'and says where to add items');
  try {
    fs.unlinkSync(STORE_FILE);
  } catch (_) {
    /* already gone */
  }
  resetPrefs();
});

run('web dashboard tests');
