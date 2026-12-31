'use strict';

// Shared switches for the protection systems (anti-nuke, anti-raid, anti-spam,
// slash rate limit). config.json holds the defaults; the owner can flip a
// feature at runtime with /protection set and add members to the whitelist,
// and those overrides live in the database so they survive a restart.

const OVERRIDES_KEY = 'protection.overrides';
const WHITELIST_KEY = 'protection.whitelist';

// Slash-command feature name -> config.json block under `protection`.
const FEATURES = {
  antinuke: 'antiNuke',
  antiraid: 'antiRaid',
  antispam: 'antiSpam',
  slashratelimit: 'slashRateLimit',
};

function block(app, key) {
  const protection = (app && app.config && app.config.protection) || {};
  const value = protection[key];
  return value && typeof value === 'object' ? value : {};
}

function overrides(app) {
  const raw = app && app.store && typeof app.store.getPath === 'function' ? app.store.getPath(OVERRIDES_KEY, {}) : {};
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function keyOf(feature) {
  const raw = String(feature || '');
  return FEATURES[raw.toLowerCase()] || raw;
}

function isEnabled(app, feature) {
  const key = keyOf(feature);
  if (!key) return false;
  const o = overrides(app);
  if (typeof o[key] === 'boolean') return o[key];
  return block(app, key).enabled !== false;
}

function setEnabled(app, feature, enabled) {
  const key = keyOf(feature);
  if (!key) throw new Error('unknown protection feature');
  const next = { ...overrides(app), [key]: Boolean(enabled) };
  app.store.setPath(OVERRIDES_KEY, next);
  return next[key];
}

// Whitelist = config.json lists + the runtime list added with /protection
// whitelist. One flat set of user IDs, so every protection reads it the same
// way and an exemption can never apply to one system but not another.
function whitelistIds(app) {
  const ids = new Set();
  const add = (v) => {
    if (v === undefined || v === null) return;
    const s = String(v).trim();
    if (s) ids.add(s);
  };
  // protection.whitelist is the one list that covers every system; the
  // per-system lists and the runtime /protection whitelist add to it.
  const top = (app && app.config && app.config.protection && app.config.protection.whitelist) || [];
  if (Array.isArray(top)) top.forEach(add);
  for (const key of ['antiNuke', 'antiRaid', 'antiSpam']) {
    const list = block(app, key).whitelist;
    if (Array.isArray(list)) list.forEach(add);
  }
  const stored =
    app && app.store && typeof app.store.getPath === 'function' ? app.store.getPath(WHITELIST_KEY, []) : [];
  if (Array.isArray(stored)) stored.forEach(add);
  return ids;
}

function whitelistRoles(app) {
  const ids = new Set();
  const list = block(app, 'antiNuke').whitelistRoles;
  if (Array.isArray(list)) for (const id of list) if (id) ids.add(String(id));
  return ids;
}

function addToWhitelist(app, userId) {
  const id = String(userId || '').trim();
  if (!id) throw new Error('a member id is required');
  const stored = app.store.getPath(WHITELIST_KEY, []);
  const list = Array.isArray(stored) ? stored.map(String) : [];
  if (!list.includes(id)) list.push(id);
  app.store.setPath(WHITELIST_KEY, list);
  return list;
}

function removeFromWhitelist(app, userId) {
  const id = String(userId || '').trim();
  const stored = app.store.getPath(WHITELIST_KEY, []);
  const list = (Array.isArray(stored) ? stored.map(String) : []).filter((v) => v !== id);
  app.store.setPath(WHITELIST_KEY, list);
  return list;
}

function storedWhitelist(app) {
  const stored =
    app && app.store && typeof app.store.getPath === 'function' ? app.store.getPath(WHITELIST_KEY, []) : [];
  return Array.isArray(stored) ? stored.map(String) : [];
}

module.exports = {
  FEATURES,
  OVERRIDES_KEY,
  WHITELIST_KEY,
  block,
  overrides,
  isEnabled,
  setEnabled,
  whitelistIds,
  whitelistRoles,
  addToWhitelist,
  removeFromWhitelist,
  storedWhitelist,
};
