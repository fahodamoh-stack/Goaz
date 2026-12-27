'use strict';

const fs = require('fs');
const path = require('path');
const { detectImageType } = require('../utils/assets');
const { warn } = require('../utils/errors');

// Role images shown on the rank/level card ("صور الرتب").
//
// THE DATABASE is the primary source of truth for these settings: a dedicated
// Store collection named `roleImages`, keyed by role ID, where each record is
//   { roleId, file, path, updatedAt }
// (`file` is the assets-relative name, `path` is assets/<file>). The assets
// folder only holds the image files themselves.
//
// Lifecycle:
// - On first load (bot startup, or lazily on first use) the collection is
//   seeded once from config.json `roleImages` (the 16 defaults, the special
//   user 1551340851047702528 -> fahod.png) and any legacy
//   settings.roleImages.roles overrides are migrated in. Seeding is guarded
//   by meta.roleImagesSeeded, so it never re-runs or duplicates records.
// - /lvl add    -> creates (or updates) the record for that role ID.
// - /lvl edit   -> updates the SAME record (same key, never a duplicate).
// - /lvl remove -> deletes the record for good (no config fallback afterwards).
// - Uploaded pictures are downloaded into assets/role-images/<roleId>.<ext>.
// - A new role added without a picture uses defaultImage (fahd.png).
//
// Minimal fake stores without the Collection API (some unit tests) fall back
// to the config.json defaults read-only; the real Store always uses the DB.

const COLLECTION = 'roleImages';
const SEED_FLAG = 'meta.roleImagesSeeded';
const LEGACY_PATH = 'settings.roleImages.roles';
const SPECIAL_PREFIX = 'user:';

function configSection(app) {
  return app.config.roleImages || {};
}

function hasDb(app) {
  return Boolean(
    app?.store &&
    typeof app.store.collection === 'function' &&
    typeof app.store.getPath === 'function' &&
    typeof app.store.setPath === 'function',
  );
}

function table(app) {
  return app.store.collection(COLLECTION);
}

// Normalizes any accepted file reference to the assets-relative file name.
function fileOf(file) {
  const f = String(file || '').trim();
  return f.startsWith('assets/') ? f.slice('assets/'.length) : f;
}

function pathOf(file) {
  return `assets/${fileOf(file)}`;
}

function roleRecord(roleId, file) {
  const name = fileOf(file);
  return { roleId: String(roleId), file: name, path: pathOf(name), updatedAt: Date.now() };
}

function userRecord(userId, file) {
  const name = fileOf(file);
  return { userId: String(userId), kind: 'user', file: name, path: pathOf(name), updatedAt: Date.now() };
}

function seedDefaults(app) {
  if (!hasDb(app)) return false;
  if (app.store.getPath(SEED_FLAG)) return false;
  const col = table(app);
  const cfg = configSection(app);

  for (const [roleId, file] of Object.entries(cfg.roles || {})) {
    if (file && !col.has(roleId)) col.set(roleId, roleRecord(roleId, file));
  }
  for (const [userId, file] of Object.entries(cfg.specialUsers || {})) {
    const key = `${SPECIAL_PREFIX}${userId}`;
    if (file && !col.has(key)) col.set(key, userRecord(userId, file));
  }

  // Migrate the previous settings.roleImages.roles overrides, if any:
  // a file value overwrites the seeded record, null deletes it (old remove).
  const legacy = app.store.getPath(LEGACY_PATH);
  if (legacy && typeof legacy === 'object') {
    for (const [roleId, file] of Object.entries(legacy)) {
      if (file) col.set(roleId, roleRecord(roleId, file));
      else col.delete(roleId);
    }
    if (typeof app.store.deletePath === 'function') app.store.deletePath(LEGACY_PATH);
  }
  const legacySpecial = app.store.getPath('settings.roleImages.specialUsers');
  if (legacySpecial && typeof legacySpecial === 'object') {
    for (const [userId, file] of Object.entries(legacySpecial)) {
      if (file) col.set(`${SPECIAL_PREFIX}${userId}`, userRecord(userId, file));
    }
    if (typeof app.store.deletePath === 'function') app.store.deletePath('settings.roleImages.specialUsers');
  }

  app.store.setPath(SEED_FLAG, true);
  return true;
}

// Ensures the DB table is loaded (seeding on first run). Called at startup
// and lazily before reads so the DB is always the source actually used.
function ensureLoaded(app) {
  if (hasDb(app) && !app._roleImagesLoadFailed) {
    try {
      seedDefaults(app);
    } catch (err) {
      app._roleImagesLoadFailed = true;
      warn('roleImages', 'database load failed, falling back to config defaults', err);
    }
  }
}

// Startup entry point: loads (and if needed seeds) the role-images table
// from the database, then returns the effective roleId -> file map.
function loadRoleImages(app) {
  ensureLoaded(app);
  return roleImageMap(app);
}

// All table records as stored (roles + special users). With a minimal fake
// store this synthesizes the config defaults without persisting anything.
function records(app) {
  ensureLoaded(app);
  if (!hasDb(app)) {
    const cfg = configSection(app);
    const out = {};
    for (const [roleId, file] of Object.entries(cfg.roles || {})) out[roleId] = roleRecord(roleId, file);
    for (const [userId, file] of Object.entries(cfg.specialUsers || {}))
      out[`${SPECIAL_PREFIX}${userId}`] = userRecord(userId, file);
    return out;
  }
  return { ...table(app).all() };
}

function getRecord(app, roleId) {
  ensureLoaded(app);
  if (!hasDb(app)) return records(app)[roleId] || null;
  return table(app).get(roleId) || null;
}

// Effective roleId -> file map. With a database this reads ONLY the table
// (the primary source); config defaults are just the one-time seed.
function roleImageMap(app) {
  ensureLoaded(app);
  if (!hasDb(app)) return { ...(configSection(app).roles || {}) };
  const map = {};
  for (const [key, rec] of Object.entries(table(app).all())) {
    if (key.startsWith(SPECIAL_PREFIX) || !rec?.file) continue;
    map[rec.roleId || key] = rec.file;
  }
  return map;
}

// userId -> file for the special-person images (also DB records).
function specialUsers(app) {
  ensureLoaded(app);
  if (!hasDb(app)) return { ...(configSection(app).specialUsers || {}) };
  const map = {};
  for (const [key, rec] of Object.entries(table(app).all())) {
    if (!key.startsWith(SPECIAL_PREFIX) || !rec?.file) continue;
    map[rec.userId || key.slice(SPECIAL_PREFIX.length)] = rec.file;
  }
  return map;
}

function defaultImage(app) {
  return configSection(app).defaultImage || 'fahd.png';
}

function imageForRole(app, roleId) {
  return roleImageMap(app)[roleId] || null;
}

// Creates or updates the role's single record (same key — never duplicated).
function setRoleImage(app, roleId, file) {
  const name = fileOf(file);
  ensureLoaded(app);
  if (hasDb(app)) {
    table(app).set(String(roleId), roleRecord(roleId, name));
    return name;
  }
  const stored = { ...(app.store.getPath(LEGACY_PATH) || {}) };
  stored[roleId] = name;
  app.store.setPath(LEGACY_PATH, stored);
  return name;
}

// Deletes the role's record from the database for good. Returns true when a
// record existed.
function removeRoleImage(app, roleId) {
  ensureLoaded(app);
  if (hasDb(app)) return table(app).delete(String(roleId));
  const stored = { ...(app.store.getPath(LEGACY_PATH) || {}) };
  const existed = Boolean(stored[roleId] || configSection(app).roles?.[roleId]);
  stored[roleId] = null;
  app.store.setPath(LEGACY_PATH, stored);
  return existed;
}

// Picks the ONE image a member shows on their level card:
// the special-person image wins, otherwise the member's highest mapped role
// by Discord role hierarchy (position). Returns {file, roleId, special} or null.
function pickRoleImage(app, member) {
  if (!member) return null;
  const special = specialUsers(app)[member.id];
  if (special) return { file: special, roleId: null, special: true };
  const map = roleImageMap(app);
  let best = null;
  const held = member.roles?.cache?.values ? [...member.roles.cache.values()] : [];
  for (const role of held) {
    if (!role || !map[role.id]) continue;
    if (!best || (Number(role.position) || 0) > (Number(best.position) || 0)) best = role;
  }
  if (!best) return null;
  return { file: map[best.id], roleId: best.id, special: false };
}

// Downloads an uploaded picture and stores it as assets/role-images/<roleId>.<ext>.
// The DB record pointing at it is written by setRoleImage (/lvl add|edit).
// Throws with a user-facing message on anything that is not a real image.
async function saveUploadedImage(app, attachment, roleId) {
  const url = attachment?.url;
  if (!url) throw new Error('No image was attached.');
  const buffer = await app.fetchBuffer(url);
  const type = detectImageType(buffer);
  if (!type) throw new Error('That file is not a valid image (png/jpg/webp/gif).');
  const ext = type === 'jpeg' ? 'jpg' : type;
  const fileName = `role-images/${roleId}.${ext}`;
  const dest = app.assets.file(fileName);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buffer);
  if (app.assets && typeof app.assets.invalidate === 'function') app.assets.invalidate(fileName);
  return fileName;
}

// Loads the picked image with the bot's asset loader (null when missing/invalid).
async function loadRoleImage(app, member) {
  const pick = pickRoleImage(app, member);
  if (!pick) return null;
  const img = await app.assets.loadImage(pick.file).catch(() => null);
  if (!img) {
    warn(
      'roleImages',
      `image ${pick.file} for ${pick.special ? `user ${member.id}` : `role ${pick.roleId}`} is unavailable`,
    );
    return null;
  }
  return { ...pick, image: img };
}

module.exports = {
  COLLECTION,
  ensureLoaded,
  loadRoleImages,
  seedDefaults,
  records,
  getRecord,
  specialUsers,
  roleImageMap,
  defaultImage,
  imageForRole,
  setRoleImage,
  removeRoleImage,
  pickRoleImage,
  saveUploadedImage,
  loadRoleImage,
};
