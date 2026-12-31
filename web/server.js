'use strict';

// Small web dashboard for the bot: the same settings as `.dash`, served from a
// single Node process with no framework and no build step, so it costs the host
// almost nothing. It edits config.json (the file the bot reads at boot) and
// refuses every value the in-Discord dashboard would refuse.
//
// Start:  node web/server.js
// Env:    WEB_PORT (8787), WEB_HOST (127.0.0.1), WEB_BASE_URL,
//         DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, WEB_REDIRECT_URI,
//         WEB_SESSION_SECRET, GLORY_DATA_FILE, DISCORD_API_BASE,
//         DISCORD_AUTHORIZE_URL (the last two exist so the flow can be
//         exercised against a local stub; leave them unset in production).

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { buildEntries, SECTIONS } = require('../src/systems/dashboard/spec');
const { setAt } = require('../src/systems/dashboard/overrides');

const ROOT = path.join(__dirname, '..');
const CONFIG_FILE = path.join(ROOT, 'config.json');
const DATA_DIR = path.join(ROOT, 'data');
const STORE_FILE = process.env.GLORY_DATA_FILE
  ? path.resolve(ROOT, process.env.GLORY_DATA_FILE)
  : path.join(DATA_DIR, 'milan-db.json');
const STATIC_DIR = __dirname;

const PORT = Number(process.env.WEB_PORT || 8787);
const HOST = process.env.WEB_HOST || '127.0.0.1';
const CLIENT_ID = String(process.env.DISCORD_CLIENT_ID || '').trim();
const CLIENT_SECRET = String(process.env.DISCORD_CLIENT_SECRET || '').trim();
const API_BASE = String(process.env.DISCORD_API_BASE || 'https://discord.com/api').replace(/\/+$/, '');
const AUTHORIZE_URL = String(process.env.DISCORD_AUTHORIZE_URL || 'https://discord.com/oauth2/authorize');
const BASE_URL = String(process.env.WEB_BASE_URL || `http://${HOST}:${PORT}`).replace(/\/+$/, '');
const REDIRECT_URI = String(process.env.WEB_REDIRECT_URI || `${BASE_URL}/callback`);
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function loadSecret() {
  const fromEnv = String(process.env.WEB_SESSION_SECRET || '').trim();
  if (fromEnv) return fromEnv;
  const file = path.join(DATA_DIR, 'web-session-secret');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= 32) return saved;
  } catch (_) {
    /* first run */
  }
  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(file, generated, { mode: 0o600 });
  } catch (_) {
    /* a read-only data dir still works, the cookie just resets on restart */
  }
  return generated;
}

const SECRET = loadSecret();

function readConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
}

// Read-only view of the bot database, used to show current values for the
// settings that live there and to flag values changed from `.dash`.
function readStore() {
  try {
    return JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
  } catch (_) {
    return {};
  }
}

function storePath(data, dotPath) {
  let node = data;
  for (const part of String(dotPath || '').split('.')) {
    if (!node || typeof node !== 'object') return undefined;
    node = node[part];
  }
  return node;
}

function contextFor(config) {
  const store = readStore();
  const shim = {
    getPath: (dotPath, fallback) => {
      const value = storePath(store, dotPath);
      return value === undefined ? fallback : value;
    },
    setPath: () => {},
    deletePath: () => {},
  };
  return {
    config,
    store: shim,
    shop: null,
    client: null,
    guildId: config.guildId,
    settings: {
      get prefix() {
        const saved = storePath(store, 'settings.prefix');
        return typeof saved === 'string' ? saved : config.prefix;
      },
      logEnabled: (key) => storePath(store, `settings.logEnabled.${key}`) !== false,
    },
  };
}

function load() {
  const config = readConfig();
  const ctx = contextFor(config);
  const entries = buildEntries(ctx);
  const overrides = storePath(readStore(), 'settings.configOverrides') || {};
  return { config, ctx, entries, overrides };
}

function publicValue(entry, ctx) {
  let value;
  try {
    value = entry.read(ctx);
  } catch (_) {
    value = undefined;
  }
  return value === undefined ? null : value;
}

function statePayload() {
  const { config, ctx, entries, overrides } = load();
  return {
    guild: config.guildId,
    sections: SECTIONS.map((section) => ({
      ...section,
      entries: entries
        .filter((entry) => entry.section === section.id)
        .map((entry) => ({
          key: entry.key,
          label: entry.label,
          kind: entry.kind,
          value: publicValue(entry, ctx),
          editable: Boolean(entry.path),
          overridden: Object.prototype.hasOwnProperty.call(overrides, entry.key),
          hint: entry.hint || '',
          min: entry.min ?? null,
          max: entry.max ?? null,
          maxLen: entry.maxLen ?? null,
        })),
    })),
  };
}

function coerce(entry, raw) {
  if (entry.kind === 'number') return Number(String(raw ?? '').trim());
  if (entry.kind === 'bool') return raw === true || raw === 'true';
  if (entry.kind === 'textList') {
    return String(raw ?? '')
      .split(/[\n,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (entry.kind === 'channelList' || entry.kind === 'userList') {
    const list = String(raw ?? '')
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    return list;
  }
  return String(raw ?? '').trim();
}

function saveSetting(key, raw) {
  const { config, ctx, entries } = load();
  const entry = entries.find((item) => item.key === key);
  if (!entry) return { status: 404, body: { ok: false, error: 'Unknown setting.' } };
  if (!entry.path) return { status: 400, body: { ok: false, error: 'This value is changed from Discord.' } };
  const value = coerce(entry, raw);
  if (entry.validate && !entry.validate(value, ctx)) {
    return { status: 400, body: { ok: false, error: entry.invalidReason || 'That value is not allowed.' } };
  }
  setAt(config, entry.path, value);
  const tmp = `${CONFIG_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`);
  fs.renameSync(tmp, CONFIG_FILE);
  const next = load();
  const fresh = next.entries.find((item) => item.key === key);
  return { status: 200, body: { ok: true, value: fresh ? publicValue(fresh, next.ctx) : value } };
}

// ----- sessions -----

function sign(payload) {
  return crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
}

function makeSession(user) {
  const payload = Buffer.from(
    JSON.stringify({ id: user.id, name: user.global_name || user.username, exp: Date.now() + SESSION_TTL_MS }),
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function readSession(req) {
  const cookie = parseCookies(req)['goaz_session'];
  if (!cookie) return null;
  const [payload, mac] = cookie.split('.');
  if (!payload || !mac) return null;
  const expected = sign(payload);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data || !data.id || !data.exp || data.exp < Date.now()) return null;
    return data;
  } catch (_) {
    return null;
  }
}

function parseCookies(req) {
  const header = String(req.headers.cookie || '');
  const out = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function cookie(name, value, { maxAge = 0, httpOnly = true } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (maxAge) parts.push(`Max-Age=${Math.floor(maxAge / 1000)}`);
  return parts.join('; ');
}

// ----- http helpers -----

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type':
      typeof body === 'object' && !Buffer.isBuffer(body)
        ? 'application/json; charset=utf-8'
        : 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data: https:; form-action 'self' https://discord.com; base-uri 'none'",
    ...headers,
  });
  res.end(payload);
}

function readBody(req, limit = 100 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function discord(pathname, options = {}) {
  const response = await fetch(`${API_BASE}${pathname}`, options);
  const text = await response.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch (_) {
      json = null;
    }
  }
  return { status: response.status, json, text };
}

function superusersOf(config) {
  const list = Array.isArray(config.superusers) ? config.superusers : [];
  const ids = list.map((id) => String(id || '').trim()).filter(Boolean);
  return ids.length ? ids : ['1093503191951347783', '1551340851047702528'];
}

// ----- pages -----

function loginPage(message = '') {
  const configured = Boolean(CLIENT_ID && CLIENT_SECRET);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Goaz dashboard</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/style.css"></head><body class="center">
<main class="login">
  <h1>Goaz</h1>
  <p class="muted">Bot settings dashboard</p>
  ${message ? `<p class="error">${message}</p>` : ''}
  ${
    configured
      ? '<a class="button" href="/login">Sign in with Discord</a>'
      : '<p class="error">Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET, then restart this server.</p>'
  }
  <p class="muted small">Only the bot superusers can open this page.</p>
</main></body></html>`;
}

function serveStatic(res, name, type) {
  const file = path.join(STATIC_DIR, name);
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data: https:; base-uri 'none'",
    });
    res.end(data);
  });
}

// ----- server -----

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, BASE_URL);
  const pathname = url.pathname;
  const session = readSession(req);

  try {
    if (pathname === '/style.css') return serveStatic(res, 'style.css', 'text/css; charset=utf-8');
    if (pathname === '/app.js') return serveStatic(res, 'app.js', 'text/javascript; charset=utf-8');
    if (pathname === '/favicon.ico') return send(res, 204, '');

    if (pathname === '/health') return send(res, 200, { ok: true });

    if (pathname === '/login') {
      if (!CLIENT_ID || !CLIENT_SECRET) return send(res, 500, 'Discord credentials are not configured.');
      const state = crypto.randomBytes(16).toString('hex');
      const target = new URL(AUTHORIZE_URL);
      target.searchParams.set('client_id', CLIENT_ID);
      target.searchParams.set('redirect_uri', REDIRECT_URI);
      target.searchParams.set('response_type', 'code');
      target.searchParams.set('scope', 'identify');
      target.searchParams.set('state', state);
      res.writeHead(302, {
        Location: target.toString(),
        'Set-Cookie': cookie('goaz_oauth', state, { maxAge: 600000 }),
      });
      return res.end();
    }

    if (pathname === '/callback') {
      const state = url.searchParams.get('state') || '';
      const code = url.searchParams.get('code') || '';
      const expected = parseCookies(req).goaz_oauth || '';
      if (!code || !state || !expected || state !== expected) {
        return send(res, 400, loginPage('That sign-in link is no longer valid. Try again.'), {
          'Set-Cookie': cookie('goaz_oauth', '', { maxAge: 1 }),
        });
      }
      const form = new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
      });
      const token = await discord('/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const accessToken = token.json?.access_token;
      if (!accessToken) {
        console.warn('[web] token exchange failed', token.status, token.text.slice(0, 200));
        return send(res, 502, loginPage('Discord did not complete the sign-in. Try again.'));
      }
      const me = await discord('/users/@me', { headers: { Authorization: `Bearer ${accessToken}` } });
      const user = me.json;
      if (!user?.id) return send(res, 502, loginPage('Discord did not return your account.'));
      const allowed = superusersOf(readConfig());
      if (!allowed.includes(String(user.id))) {
        console.warn(`[web] rejected sign-in from ${user.id}`);
        return send(res, 403, loginPage('That account is not a superuser of this bot.'));
      }
      console.log(`[web] ${user.username} (${user.id}) signed in`);
      res.writeHead(302, {
        Location: '/',
        'Set-Cookie': [
          cookie('goaz_session', makeSession(user), { maxAge: SESSION_TTL_MS }),
          cookie('goaz_oauth', '', { maxAge: 1 }),
        ],
      });
      return res.end();
    }

    if (pathname === '/logout') {
      res.writeHead(302, { Location: '/', 'Set-Cookie': cookie('goaz_session', '', { maxAge: 1 }) });
      return res.end();
    }

    if (pathname === '/api/state') {
      if (!session) return send(res, 401, { ok: false, error: 'Sign in first.' });
      return send(res, 200, { ok: true, user: { id: session.id, name: session.name }, ...statePayload() });
    }

    if (pathname === '/api/settings' && req.method === 'POST') {
      if (!session) return send(res, 401, { ok: false, error: 'Sign in first.' });
      const origin = String(req.headers.origin || '');
      if (origin && origin !== BASE_URL) return send(res, 403, { ok: false, error: 'Bad origin.' });
      if (!String(req.headers['content-type'] || '').includes('application/json')) {
        return send(res, 415, { ok: false, error: 'Send JSON.' });
      }
      const allowed = superusersOf(readConfig());
      if (!allowed.includes(String(session.id))) return send(res, 403, { ok: false, error: 'Not allowed.' });
      const body = JSON.parse((await readBody(req)) || '{}');
      const result = saveSetting(String(body.key || ''), body.value);
      console.log(`[web] ${session.name} set ${body.key} -> ${JSON.stringify(result.body.value ?? result.body.error)}`);
      return send(res, result.status, result.body);
    }

    if (pathname === '/') {
      if (!session) return send(res, 200, loginPage());
      return send(res, 200, fs.readFileSync(path.join(STATIC_DIR, 'ui.html'), 'utf8'));
    }

    return send(res, 404, 'Not found');
  } catch (err) {
    console.error('[web] request failed', err);
    return send(res, 500, { ok: false, error: 'Server error.' });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`[web] dashboard on ${BASE_URL} (bind ${HOST}:${PORT})`);
    console.log(`[web] config file: ${CONFIG_FILE}`);
    if (!CLIENT_ID || !CLIENT_SECRET)
      console.log('[web] set DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET to enable sign-in');
  });
}

module.exports = { server, saveSetting, statePayload, makeSession, readSession };
