'use strict';

const { PROTECTED_OWNER_ID } = require('../utils/permissions');

// One trust list for every security feature.
//
// The bot already had scattered exemptions: config.json badwordsExemptUsers,
// badwordsExemptChannels, the bad-word word allow list, the protected owner id
// and the staff roles in config.roles. Nothing outside the bad-word filter read
// them, and nothing was role based. This module keeps those keys working and
// gives every security feature (verification, honeypot, anti-raid, beast mode,
// AutoMod, anti-link) a single "is this person trusted?" answer.
//
// Resolution order for the people/role lists (first one that exists wins, so a
// command edit is authoritative and config.json stays the seed):
//   1. store  settings.security.whitelist  { users: [], roles: [], includeStaff }
//   2. config security.whitelist           { users: [], roles: [], includeStaff }
// config.json badwordsExemptUsers is always merged in: those are the owner's
// standing exemptions and a new trust command must never silently drop them.
const STORE_KEY = 'settings.security.whitelist';

let cache = null;

function invalidate() {
  cache = null;
}

function storedList(app) {
  const raw = app.store?.getPath?.(STORE_KEY, null);
  return raw && typeof raw === 'object' ? raw : null;
}

function configList(app) {
  const raw = app.config?.security?.whitelist;
  return raw && typeof raw === 'object' ? raw : {};
}

function asIds(value) {
  return (Array.isArray(value) ? value : []).map((v) => String(v || '').trim()).filter(Boolean);
}

function base(app) {
  if (cache && cache.app === app) return cache.value;
  const stored = storedList(app);
  const source = stored || configList(app);
  const users = new Set(asIds(source.users));
  const roles = new Set(asIds(source.roles));
  for (const id of asIds(app.config?.badwordsExemptUsers)) users.add(id);
  users.add(String(PROTECTED_OWNER_ID));
  const includeStaff = source.includeStaff === true;
  if (includeStaff) {
    const staff = app.config?.roles || {};
    for (const key of ['admin', 'support', 'escalation', 'levelManager']) {
      if (staff[key]) roles.add(String(staff[key]));
    }
    const manager = app.config?.permissions?.staffManagerRole;
    if (manager) roles.add(String(manager));
  }
  const value = { users, roles, includeStaff };
  cache = { app, value };
  return value;
}

/** @returns {string[]} */
function users(app) {
  return [...base(app).users];
}

/** @returns {string[]} */
function roles(app) {
  return [...base(app).roles];
}

/** @returns {boolean} */
function includesStaff(app) {
  return base(app).includeStaff;
}

/**
 * @param {unknown} userId
 * @returns {boolean}
 */
function isTrustedId(app, userId) {
  const id = String(userId || '');
  if (!id) return false;
  return base(app).users.has(id);
}

/**
 * A member is trusted when their id or one of their roles is on the list.
 * @param {import('discord.js').GuildMember | null | undefined} member
 * @returns {boolean}
 */
function isTrusted(app, member) {
  if (!member) return false;
  if (isTrustedId(app, member.id)) return true;
  const roleIds = base(app).roles;
  if (!roleIds.size) return false;
  const cacheRoles = member.roles?.cache;
  if (!cacheRoles || typeof cacheRoles.keys !== 'function') return false;
  for (const id of cacheRoles.keys()) if (roleIds.has(String(id))) return true;
  return false;
}

function persist(app, next) {
  app.store.setPath(STORE_KEY, {
    users: [...next.users],
    roles: [...next.roles],
    includeStaff: next.includeStaff === true,
  });
  try {
    if (typeof app.store.flush === 'function') app.store.flush();
  } catch (_) {
    /* best effort */
  }
  invalidate();
}

function mutate(app, fn) {
  const current = base(app);
  const next = { users: new Set(current.users), roles: new Set(current.roles), includeStaff: current.includeStaff };
  fn(next);
  persist(app, next);
  return { users: [...next.users], roles: [...next.roles], includeStaff: next.includeStaff };
}

/**
 * @param {string} id
 * @returns {{ changed: boolean, users: string[], roles: string[], includeStaff: boolean }}
 */
function addUser(app, id) {
  const key = String(id || '').trim();
  const before = base(app).users.has(key);
  const list = mutate(app, (next) => {
    if (key) next.users.add(key);
  });
  return { changed: Boolean(key) && !before, ...list };
}

function removeUser(app, id) {
  const key = String(id || '').trim();
  const before = base(app).users.has(key);
  const list = mutate(app, (next) => next.users.delete(key));
  return { changed: before, ...list };
}

function addRole(app, id) {
  const key = String(id || '').trim();
  const before = base(app).roles.has(key);
  const list = mutate(app, (next) => {
    if (key) next.roles.add(key);
  });
  return { changed: Boolean(key) && !before, ...list };
}

function removeRole(app, id) {
  const key = String(id || '').trim();
  const before = base(app).roles.has(key);
  const list = mutate(app, (next) => next.roles.delete(key));
  return { changed: before, ...list };
}

function setIncludeStaff(app, enabled) {
  const list = mutate(app, (next) => {
    next.includeStaff = enabled === true;
  });
  return list;
}

/** Human-readable lines for the /trust card. */
function summary(app) {
  const list = base(app);
  return {
    users: [...list.users],
    roles: [...list.roles],
    includeStaff: list.includeStaff,
  };
}

module.exports = {
  STORE_KEY,
  invalidate,
  users,
  roles,
  includesStaff,
  isTrustedId,
  isTrusted,
  addUser,
  removeUser,
  addRole,
  removeRole,
  setIncludeStaff,
  summary,
};
