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
const { THEMES, DEFAULT_THEME, isTheme, themeOrDefault } = require('./themes');
const accountRoutes = require('./accounts/routes');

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
const SESSION_IDLE_MS = 2 * 60 * 60 * 1000;
const PREF_FILE = process.env.WEB_PREF_FILE
  ? path.resolve(ROOT, process.env.WEB_PREF_FILE)
  : path.join(DATA_DIR, 'web-preferences.json');
const BRAND_AR = '\u0641\u0647\u062f \u0627\u0633\u062f \u0627\u0644\u0633\u062c\u0648\u0646';

// In-memory sliding-window limiter, keyed by the socket address (never a
// client-supplied header) or by session id for the settings API.
const hits = new Map();
function limited(key, limit, windowMs) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((at) => now - at < windowMs);
  if (list.length >= limit) {
    hits.set(key, list);
    return Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000));
  }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
  }
  return 0;
}

function clientIp(req) {
  return String(req.socket?.remoteAddress || 'unknown');
}

// Names come from Discord and end up in log lines: strip control characters so
// a crafted username cannot forge or split a log entry.
function logSafe(value, max = 80) {
  // Character codes, not a control-character regex: this keeps a crafted
  // username from forging or splitting a log line.
  return [...String(value ?? '')]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch))
    .join('')
    .slice(0, max);
}

// The dashboard is served for one hostname. Refusing a foreign Host header stops
// DNS rebinding from turning a loopback bind into a page an attacker controls.
function hostAllowed(hostHeader) {
  let expected;
  try {
    expected = new URL(BASE_URL).host;
  } catch (_) {
    return false;
  }
  return String(hostHeader || '').toLowerCase() === expected.toLowerCase();
}

// ----- per-user preferences (themes) -----
// Kept in their own file, not the bot database: the bot holds that file in memory
// and would overwrite a change it never saw. Losing a theme pick is not worth that.
function readPrefs() {
  try {
    const data = JSON.parse(fs.readFileSync(PREF_FILE, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch (_) {
    return {};
  }
}

function writePrefs(prefs) {
  fs.mkdirSync(path.dirname(PREF_FILE), { recursive: true });
  const tmp = `${PREF_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(prefs, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, PREF_FILE);
}

function themeFor(userId) {
  const themes = readPrefs().themes;
  const saved = themes && typeof themes === 'object' ? themes[String(userId)] : null;
  return themeOrDefault(saved);
}

function setThemeFor(userId, theme) {
  if (!isTheme(theme)) return null;
  const prefs = readPrefs();
  const themes = prefs.themes && typeof prefs.themes === 'object' ? prefs.themes : {};
  themes[String(userId)] = String(theme);
  prefs.themes = themes;
  writePrefs(prefs);
  return String(theme);
}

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

// Sessions are server-side as well as signed: a nonce is recorded here, so a
// sign-out really ends the session and an idle one expires instead of living
// out its full twelve hours.
const sessions = new Map();

function sweepSessions() {
  const now = Date.now();
  for (const [nonce, entry] of sessions) {
    if (entry.exp < now || now - entry.lastSeen > SESSION_IDLE_MS) sessions.delete(nonce);
  }
  if (sessions.size > 2000) {
    const oldest = [...sessions.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen);
    for (const [nonce] of oldest.slice(0, sessions.size - 2000)) sessions.delete(nonce);
  }
}

// Both files are read through a tiny mtime cache: a request never re-parses the
// whole bot database, and an outside edit is still picked up immediately.
const cache = { config: { mtime: 0, value: null }, store: { mtime: 0, value: {} } };

function cached(file, slot, fallback) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (_) {
    return fallback;
  }
  if (slot.mtime === stat.mtimeMs && slot.value !== null) return slot.value;
  try {
    slot.value = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    slot.value = fallback;
  }
  slot.mtime = stat.mtimeMs;
  return slot.value;
}

function readConfig() {
  return cached(CONFIG_FILE, cache.config, null);
}

// Read-only view of the bot database, used to show current values for the
// settings that live there and to flag values changed from `.dash`.
function readStore() {
  return cached(STORE_FILE, cache.store, {});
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
  const shopItems = () => {
    const list = storePath(store, 'shopItems');
    return Array.isArray(list) ? list : [];
  };
  return {
    config,
    store: shim,
    // Read-only view of the catalogue the bot keeps in its database. The web
    // never writes it: the bot owns that file and would drop an unseen change.
    shop: {
      items: () => shopItems().map((item) => ({ roleId: item.roleId, price: item.price, name: item.name })),
      find: (roleId) => shopItems().find((item) => item.roleId === roleId),
    },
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
  if (!config || typeof config !== 'object') throw new Error('config.json is missing or unreadable');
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

function statePayload(userId) {
  const { config, ctx, entries, overrides } = load();
  return {
    guild: config.guildId,
    theme: themeFor(userId),
    themes: THEMES.map(({ id, name, description }) => ({ id, name, description })),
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
    })).map((section) =>
      // An empty shop used to render as a section with a "0" and nothing else.
      // Say where the prices live instead of showing a number that means nothing.
      section.id === 'shop' && section.entries.length === 0
        ? {
            ...section,
            entries: [
              {
                key: 'shop.catalogue',
                label: 'Shop catalogue',
                kind: 'text',
                value: 'No items yet - add them in Discord with /shop add',
                editable: false,
                overridden: false,
                hint: 'Prices live in the bot database',
                min: null,
                max: null,
                maxLen: null,
              },
            ],
          }
        : section,
    ),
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

// One writer at a time: two saves arriving together used to read the same config
// and the second silently dropped the first. The write is fsynced and the old
// file is kept as config.json.bak, so a crash mid-write cannot empty the config.
let writeChain = Promise.resolve();
function serialize(task) {
  const next = writeChain.then(task, task);
  writeChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function writeConfigFile(config) {
  const tmp = `${CONFIG_FILE}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(config, null, 2)}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.copyFileSync(CONFIG_FILE, `${CONFIG_FILE}.bak`);
  } catch (_) {
    /* first save on a fresh checkout */
  }
  fs.renameSync(tmp, CONFIG_FILE);
}

function saveSetting(key, raw) {
  if (typeof key !== 'string' || key.length === 0 || key.length > 120) {
    return { status: 400, body: { ok: false, error: 'Unknown setting.' } };
  }
  const { config, ctx, entries } = load();
  const entry = entries.find((item) => item.key === key);
  if (!entry) return { status: 404, body: { ok: false, error: 'Unknown setting.' } };
  if (entry.locked) return { status: 400, body: { ok: false, error: entry.invalidReason || 'That setting is fixed.' } };
  if (!entry.path) return { status: 400, body: { ok: false, error: 'This value is changed from Discord.' } };
  const value = coerce(entry, raw);
  if (entry.validate && !entry.validate(value, ctx)) {
    return { status: 400, body: { ok: false, error: entry.invalidReason || 'That value is not allowed.' } };
  }
  setAt(config, entry.path, value);
  writeConfigFile(config);
  const next = load();
  const fresh = next.entries.find((item) => item.key === key);
  return { status: 200, body: { ok: true, value: fresh ? publicValue(fresh, next.ctx) : value } };
}

// ----- sessions -----

function sign(payload) {
  return crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
}

function makeSession(user) {
  const nonce = crypto.randomBytes(18).toString('base64url');
  const exp = Date.now() + SESSION_TTL_MS;
  sessions.set(nonce, { id: String(user.id), name: user.global_name || user.username, exp, lastSeen: Date.now() });
  sweepSessions();
  const payload = Buffer.from(
    JSON.stringify({ id: user.id, name: user.global_name || user.username, exp, nonce }),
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
  let data;
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch (_) {
    return null;
  }
  if (!data || !data.id || !data.exp || !data.nonce) return null;
  if (data.exp < Date.now()) return null;
  const live = sessions.get(String(data.nonce));
  if (!live) return null;
  if (Date.now() - live.lastSeen > SESSION_IDLE_MS) {
    sessions.delete(String(data.nonce));
    return null;
  }
  live.lastSeen = Date.now();
  return data;
}

function endSession(req) {
  const cookie = parseCookies(req)['goaz_session'];
  if (!cookie) return;
  const [payload] = cookie.split('.');
  if (!payload) return;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data?.nonce) sessions.delete(String(data.nonce));
  } catch (_) {
    /* a forged or truncated cookie has nothing to revoke */
  }
}

function parseCookies(req) {
  const header = String(req.headers.cookie || '');
  const out = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const raw = part.slice(index + 1).trim();
    try {
      out[name] = decodeURIComponent(raw);
    } catch (_) {
      out[name] = raw;
    }
  }
  return out;
}

const SECURE_COOKIES =
  process.env.WEB_SECURE_COOKIES === '1' ||
  process.env.WEB_SECURE_COOKIES === 'true' ||
  BASE_URL.startsWith('https://');

function cookie(name, value, { maxAge = 0, httpOnly = true } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (SECURE_COOKIES) parts.push('Secure');
  if (maxAge) parts.push(`Max-Age=${Math.floor(maxAge / 1000)}`);
  return parts.join('; ');
}

// ----- http helpers -----

function securityHeaders(extra = {}) {
  const headers = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-src 'none'; media-src 'none'; worker-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
  };
  if (SECURE_COOKIES) headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  return { ...headers, ...extra };
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(
    status,
    securityHeaders({
      'Content-Type':
        typeof body === 'object' && !Buffer.isBuffer(body)
          ? 'application/json; charset=utf-8'
          : 'text/html; charset=utf-8',
      ...headers,
    }),
  );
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

// The dashboard (its state API and its page) is for the bot's superusers only.
// Customer sign-in at /join mints the same `goaz_session` cookie, so a valid
// session on its own proves nothing about who may read the bot's settings.
function isDashboardUser(session) {
  if (!session || !session.id) return false;
  return superusersOf(readConfig()).includes(String(session.id));
}

// ----- pages -----

function loginPage(message = '', theme = DEFAULT_THEME) {
  const configured = Boolean(CLIENT_ID && CLIENT_SECRET);
  return `<!doctype html><html lang="en" data-theme="${themeOrDefault(theme)}"><head><meta charset="utf-8">
<title>${BRAND_AR} · Goaz dashboard</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="dark">
<link rel="stylesheet" href="/style.css"></head><body class="center">
<main class="login">
  <div class="mark" aria-hidden="true">\u0641</div>
  <h1 class="brand-name" dir="rtl" lang="ar">${BRAND_AR}</h1>
  <p class="brand-sub">Goaz dashboard</p>
  ${message ? `<p class="error">${message}</p>` : ''}
  ${
    configured
      ? '<a class="button" href="/login">Sign in with Discord</a>'
      : '<p class="error">Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET, then restart this server.</p>'
  }
  <p class="muted small">Only the bot superusers can open this page.</p>
</main></body></html>`;
}

function pageShell(theme) {
  const html = fs.readFileSync(path.join(STATIC_DIR, 'ui.html'), 'utf8');
  return html.replace('__THEME__', themeOrDefault(theme));
}

function serveStatic(res, name, type) {
  const file = path.join(STATIC_DIR, name);
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(
      200,
      securityHeaders({
        'Content-Type': type,
        'Cache-Control': 'no-cache',
      }),
    );
    res.end(data);
  });
}

// ----- server -----

// Accounts, plans and pricing live in web/accounts/. This is the whole coupling:
// one handler that answers its own routes and one plan check on settings writes.
const accounts = accountRoutes.createRoutes();
const accountsContext = {
  load,
  send,
  readBody,
  limited,
  cookie,
  parseCookies,
  makeSession,
  discord,
  BASE_URL,
  SESSION_TTL_MS,
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, BASE_URL);
  const pathname = url.pathname;

  // One hostname only. A rebound DNS name pointing at this loopback port sends a
  // different Host header and is refused before any cookie is looked at.
  if (!hostAllowed(req.headers.host)) return send(res, 421, 'Wrong host.');

  const session = readSession(req);

  try {
    // A blanket per-IP ceiling under the per-route limits, so a flood of cheap
    // requests (assets, 404s) cannot use this process as an amplifier either.
    const waitAll = limited(`all:${clientIp(req)}`, 600, 60_000);
    if (waitAll) {
      return send(res, 429, { ok: false, error: `Slow down. Wait ${waitAll}s.` }, { 'Retry-After': String(waitAll) });
    }
    if (pathname === '/style.css') return serveStatic(res, 'style.css', 'text/css; charset=utf-8');
    if (pathname === '/app.js') return serveStatic(res, 'app.js', 'text/javascript; charset=utf-8');
    if (pathname === '/favicon.ico') return send(res, 204, '');

    if (pathname === '/health') return send(res, 200, { ok: true });

    if (await accounts.handle(req, res, { ...accountsContext, url, pathname, session })) return;

    if (pathname === '/login') {
      if (!CLIENT_ID || !CLIENT_SECRET) return send(res, 500, 'Discord credentials are not configured.');
      const wait = limited(`login:${clientIp(req)}`, 10, 60_000);
      if (wait)
        return send(
          res,
          429,
          { ok: false, error: `Too many sign-in attempts. Wait ${wait}s.` },
          { 'Retry-After': String(wait) },
        );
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
      const waitCallback = limited(`callback:${clientIp(req)}`, 20, 60_000);
      if (waitCallback) {
        return send(res, 429, loginPage('Too many sign-in attempts. Try again in a minute.'), {
          'Retry-After': String(waitCallback),
        });
      }
      const state = url.searchParams.get('state') || '';
      const code = url.searchParams.get('code') || '';
      const expected = parseCookies(req).goaz_oauth || '';
      const sameState =
        state.length > 0 &&
        expected.length > 0 &&
        state.length === expected.length &&
        crypto.timingSafeEqual(Buffer.from(state), Buffer.from(expected));
      if (!code || !sameState) {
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
        console.warn('[web] token exchange failed with status', token.status);
        return send(res, 502, loginPage('Discord did not complete the sign-in. Try again.'));
      }
      const me = await discord('/users/@me', { headers: { Authorization: `Bearer ${accessToken}` } });
      const user = me.json;
      if (!user?.id) return send(res, 502, loginPage('Discord did not return your account.'));
      const allowed = superusersOf(readConfig());
      if (!allowed.includes(String(user.id))) {
        console.warn(`[web] rejected sign-in from ${logSafe(user.id, 32)}`);
        return send(res, 403, loginPage('That account is not a superuser of this bot.'));
      }
      console.log(`[web] ${logSafe(user.username)} (${logSafe(user.id, 32)}) signed in`);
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
      endSession(req);
      res.writeHead(302, { Location: '/', 'Set-Cookie': cookie('goaz_session', '', { maxAge: 1 }) });
      return res.end();
    }

    if (pathname === '/api/state') {
      if (!session) return send(res, 401, { ok: false, error: 'Sign in first.' });
      // A customer account signed in through /join holds a session too, but it
      // must never read the bot's configuration.
      if (!isDashboardUser(session)) return send(res, 403, { ok: false, error: 'Not allowed.' });
      const waitState = limited(`state:${session.id}`, 120, 60_000);
      if (waitState)
        return send(
          res,
          429,
          { ok: false, error: `Slow down. Wait ${waitState}s.` },
          { 'Retry-After': String(waitState) },
        );
      return send(res, 200, { ok: true, user: { id: session.id, name: session.name }, ...statePayload(session.id) });
    }

    if (pathname === '/api/theme' && req.method === 'POST') {
      if (!session) return send(res, 401, { ok: false, error: 'Sign in first.' });
      const origin = String(req.headers.origin || '');
      if (origin !== BASE_URL) return send(res, 403, { ok: false, error: 'Bad origin.' });
      if (!String(req.headers['content-type'] || '').includes('application/json')) {
        return send(res, 415, { ok: false, error: 'Send JSON.' });
      }
      const allowed = superusersOf(readConfig());
      if (!allowed.includes(String(session.id))) return send(res, 403, { ok: false, error: 'Not allowed.' });
      const waitTheme = limited(`theme:${session.id}`, 30, 60_000);
      if (waitTheme)
        return send(
          res,
          429,
          { ok: false, error: `Slow down. Wait ${waitTheme}s.` },
          { 'Retry-After': String(waitTheme) },
        );
      let body;
      try {
        body = JSON.parse((await readBody(req, 4 * 1024)) || '{}');
      } catch (_) {
        return send(res, 400, { ok: false, error: 'Bad request body.' });
      }
      const saved = setThemeFor(session.id, String(body.theme || ''));
      if (!saved) return send(res, 400, { ok: false, error: 'Unknown theme.' });
      const name = THEMES.find((theme) => theme.id === saved)?.name || saved;
      return send(
        res,
        200,
        { ok: true, theme: saved, name },
        {
          'Set-Cookie': cookie('goaz_theme', saved, { maxAge: 365 * 24 * 60 * 60 * 1000 }),
        },
      );
    }

    if (pathname === '/api/settings' && req.method === 'POST') {
      if (!session) return send(res, 401, { ok: false, error: 'Sign in first.' });
      // CSRF: a browser always sends Origin on a cross-site POST, so a missing
      // or foreign origin is refused outright.
      const origin = String(req.headers.origin || '');
      if (origin !== BASE_URL) return send(res, 403, { ok: false, error: 'Bad origin.' });
      if (!String(req.headers['content-type'] || '').includes('application/json')) {
        return send(res, 415, { ok: false, error: 'Send JSON.' });
      }
      const allowed = superusersOf(readConfig());
      if (!allowed.includes(String(session.id))) return send(res, 403, { ok: false, error: 'Not allowed.' });
      const waitWrite = limited(`write:${session.id}`, 30, 60_000);
      if (waitWrite)
        return send(
          res,
          429,
          { ok: false, error: `Slow down. Wait ${waitWrite}s.` },
          { 'Retry-After': String(waitWrite) },
        );
      let body;
      try {
        body = JSON.parse((await readBody(req, 16 * 1024)) || '{}');
      } catch (_) {
        return send(res, 400, { ok: false, error: 'Bad request body.' });
      }
      // A plan decides which sections may be written. The owner is always on
      // the owner plan, so their dashboard behaves exactly as before.
      const account = accounts.accounts.upsertAccount(session.id, session.name || '');
      if (!accounts.canEditKey(account, { load }, body.key)) {
        return send(res, 403, { ok: false, error: 'That section is part of Pro. Activate a licence to edit it.' });
      }
      const result = await serialize(() => saveSetting(String(body.key || ''), body.value));
      // Log the key only: setting values are not secrets, but they are not logs either.
      console.log(
        `[web] ${logSafe(session.name)} changed ${logSafe(body.key, 120)} (${result.status === 200 ? 'ok' : 'refused'})`,
      );
      return send(res, result.status, result.body);
    }

    if (pathname === '/') {
      const theme = themeFor(session ? session.id : parseCookies(req).goaz_theme);
      if (!session) return send(res, 200, loginPage('', theme));
      // Same rule as the state API: only a superuser sees the dashboard page.
      if (!isDashboardUser(session))
        return send(res, 403, loginPage('That account is not a superuser of this bot.', theme));
      return send(res, 200, pageShell(theme));
    }

    return send(res, 404, 'Not found');
  } catch (err) {
    console.error('[web] request failed', err);
    return send(res, 500, { ok: false, error: 'Server error.' });
  }
});

// Bound how long a half-open connection can hold a slot (slowloris) and how many
// headers one request may send.
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 5_000;
server.maxHeadersCount = 60;

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`[web] dashboard on ${BASE_URL} (bind ${HOST}:${PORT})`);
    console.log(`[web] config file: ${CONFIG_FILE}`);
    try {
      if (new URL(REDIRECT_URI).origin !== new URL(BASE_URL).origin) {
        console.warn(
          '[web] WEB_REDIRECT_URI and WEB_BASE_URL point at different origins; cookies and CSRF checks will fail',
        );
      }
    } catch (_) {
      console.warn('[web] WEB_BASE_URL or WEB_REDIRECT_URI is not a valid URL');
    }
    if (!SECURE_COOKIES)
      console.log('[web] serving over http on a loopback address; set WEB_BASE_URL=https://... for Secure cookies');
    if (!CLIENT_ID || !CLIENT_SECRET)
      console.log('[web] set DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET to enable sign-in');
  });
}

module.exports = {
  server,
  saveSetting,
  statePayload,
  makeSession,
  readSession,
  endSession,
  sessions,
  securityHeaders,
  hostAllowed,
  themeFor,
  setThemeFor,
  parseCookies,
  loginPage,
  isDashboardUser,
  THEMES,
};
