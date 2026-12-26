'use strict';

const path = require('path');
const fs = require('fs');
const dataBackups = require('../../database/backups');

const MIN_NODE_SQLITE = [22, 13];

function sqliteUnavailableMessage() {
  return `777 database needs Node >= ${MIN_NODE_SQLITE.join('.')} (built-in node:sqlite) or the optional better-sqlite3 package; running Node ${process.versions.node}.`;
}

function openDatabase(dbPath) {
  let builtinError = null;
  // Prefer Node's built-in sqlite (Node 22.5+) to avoid native builds on hosts.
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbPath);
    // match better-sqlite3 convenience shape
    if (typeof db.pragma !== 'function') {
      db.pragma = (s) => { try { return db.prepare(`PRAGMA ${s}`).all(); } catch { return db.exec(`PRAGMA ${s}`); } };
    }
    if (typeof db.transaction !== 'function') {
      db.transaction = (fn) => (...args) => {
        db.exec('BEGIN');
        try {
          const res = fn(...args);
          db.exec('COMMIT');
          return res;
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch (_) {}
          throw err;
        }
      };
    }
    return db;
  } catch (err) {
    if (err && err.code !== 'ERR_UNKNOWN_BUILTIN_MODULE' && err.code !== 'MODULE_NOT_FOUND') throw err;
    builtinError = err;
  }
  // Fallback to better-sqlite3 if available
  try {
    const Database = require('better-sqlite3');
    return new Database(dbPath);
  } catch (fallbackErr) {
    const e = new Error(sqliteUnavailableMessage());
    e.cause = builtinError || fallbackErr;
    e.code = 'ERR_SQLITE_UNAVAILABLE';
    throw e;
  }
}

// Store inside the main Glory bot data folder so it is preserved by start.js updates.
const dataDir = path.join(__dirname, '..', '..', '..', 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
const dbPath = path.join(dataDir, '777.db');

const db = openDatabase(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  cowoncy INTEGER NOT NULL DEFAULT 0,
  daily_streak INTEGER NOT NULL DEFAULT 0,
  last_daily INTEGER NOT NULL DEFAULT 0,
  xp INTEGER NOT NULL DEFAULT 0,
  level INTEGER NOT NULL DEFAULT 1,
  luck INTEGER NOT NULL DEFAULT 0,
  marry_id TEXT,
  background TEXT,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS animals (
  user_id TEXT NOT NULL,
  animal_id TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, animal_id)
);

CREATE TABLE IF NOT EXISTS items (
  user_id TEXT NOT NULL,
  item TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, item)
);

CREATE TABLE IF NOT EXISTS weapons (
  user_id TEXT NOT NULL,
  weapon_id TEXT NOT NULL,
  durability INTEGER NOT NULL DEFAULT 100,
  equipped INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, weapon_id)
);

CREATE TABLE IF NOT EXISTS teams (
  user_id TEXT PRIMARY KEY,
  slot1 TEXT,
  slot2 TEXT,
  slot3 TEXT
);

CREATE TABLE IF NOT EXISTS guild_settings (
  guild_id TEXT PRIMARY KEY,
  disabled_commands TEXT NOT NULL DEFAULT '[]',
  censor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS quests (
  user_id TEXT NOT NULL,
  quest_id TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0,
  target INTEGER NOT NULL DEFAULT 0,
  reward INTEGER NOT NULL DEFAULT 0,
  claimed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, quest_id)
);

CREATE TABLE IF NOT EXISTS action_counters (
  user_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  action TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, target_id, action)
);

CREATE TABLE IF NOT EXISTS coin_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  type TEXT NOT NULL,
  timestamp INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS game_stats (
  user_id TEXT NOT NULL,
  game TEXT NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0,
  plays INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, game)
);

CREATE TABLE IF NOT EXISTS roulette_bags (
  game_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  item TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (game_id, user_id, item)
);
`);

// Rotating SQLite backup: once on startup (if older than an hour), then hourly.
// Keeps the 10 newest snapshots in data/backups/.
const sqliteBackupOpts = { label: '777', keep: 10, minIntervalMs: 60 * 60 * 1000 };
function snapshotSqlite(force = false) {
  try {
    return dataBackups.backupSqlite(db, dbPath, force ? { ...sqliteBackupOpts, minIntervalMs: 0 } : sqliteBackupOpts);
  } catch (err) {
    console.warn(`[777] sqlite backup failed: ${err.message}`);
    return null;
  }
}

let sqliteBackupTimer = null;
let sqliteClosed = false;
function closeDatabase(reason = 'shutdown') {
  if (sqliteClosed) return false;
  sqliteClosed = true;
  if (sqliteBackupTimer) clearInterval(sqliteBackupTimer);
  snapshotSqlite(true);
  try { db.close(); } catch (_) { /* already closed */ }
  return true;
}

// Best-effort startup snapshot (throttled to once an hour) and hourly timer.
if (process.env.GLORY_DISABLE_DATA_BACKUP !== '1') {
  snapshotSqlite(false);
  sqliteBackupTimer = setInterval(() => snapshotSqlite(false), 60 * 60 * 1000);
  if (typeof sqliteBackupTimer.unref === 'function') sqliteBackupTimer.unref();
}

const stmts = {
  getUser: db.prepare('SELECT * FROM users WHERE id = ?'),
  insertUser: db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)'),
  setCowoncy: db.prepare('UPDATE users SET cowoncy = ? WHERE id = ?'),
  addCowoncy: db.prepare('UPDATE users SET cowoncy = cowoncy + ? WHERE id = ?'),
  setLuck: db.prepare('UPDATE users SET luck = ? WHERE id = ?'),
  setDaily: db.prepare('UPDATE users SET last_daily = ?, daily_streak = ?, cowoncy = cowoncy + ? WHERE id = ?'),
  getAnimal: db.prepare('SELECT * FROM animals WHERE user_id = ? AND animal_id = ?'),
  getAnimals: db.prepare('SELECT * FROM animals WHERE user_id = ? AND count > 0 ORDER BY count DESC'),
  upsertAnimal: db.prepare(`INSERT INTO animals (user_id, animal_id, count) VALUES (?, ?, ?)
    ON CONFLICT(user_id, animal_id) DO UPDATE SET count = count + excluded.count`),
  setAnimalCount: db.prepare('UPDATE animals SET count = ? WHERE user_id = ? AND animal_id = ?'),
  getItem: db.prepare('SELECT * FROM items WHERE user_id = ? AND item = ?'),
  upsertItem: db.prepare(`INSERT INTO items (user_id, item, count) VALUES (?, ?, ?)
    ON CONFLICT(user_id, item) DO UPDATE SET count = count + excluded.count`),
  logCoin: db.prepare('INSERT INTO coin_logs (admin_id, target_id, amount, type, timestamp) VALUES (?, ?, ?, ?, ?)'),
  topCowoncy: db.prepare('SELECT id, cowoncy as value FROM users ORDER BY cowoncy DESC LIMIT ? OFFSET ?'),
  topLuck: db.prepare('SELECT id, luck as value FROM users ORDER BY luck DESC LIMIT ? OFFSET ?'),
  topLevel: db.prepare('SELECT id, level as value FROM users ORDER BY level DESC, xp DESC LIMIT ? OFFSET ?'),
  topZoo: db.prepare(`SELECT user_id as id, SUM(count) as value FROM animals GROUP BY user_id ORDER BY value DESC LIMIT ? OFFSET ?`),
  countUsers: db.prepare('SELECT COUNT(*) as c FROM users'),
};

function ensureUser(id) {
  stmts.insertUser.run(id);
  return stmts.getUser.get(id);
}

function getUser(id) {
  return ensureUser(id);
}

let coinBridge = null;
function setCoinBridge(bridge) { coinBridge = bridge && typeof bridge.getBalance === 'function' ? bridge : null; return coinBridge; }
function getCoinBridge() { return coinBridge; }

function getBalance(id) {
  if (coinBridge) return coinBridge.getBalance(String(id));
  return ensureUser(id).cowoncy;
}

const addCoins = (id, amount) => {
  if (coinBridge) return coinBridge.addCoins(String(id), amount);
  return db.transaction((uid, amt) => {
    ensureUser(uid);
    stmts.addCowoncy.run(amt, uid);
    return ensureUser(uid).cowoncy;
  })(id, amount);
};

const removeCoins = (id, amount) => {
  if (coinBridge) return coinBridge.removeCoins(String(id), amount);
  return db.transaction((uid, amt) => {
    const u = ensureUser(uid);
    const take = Math.min(amt, u.cowoncy);
    stmts.addCowoncy.run(-take, uid);
    return { taken: take, balance: ensureUser(uid).cowoncy };
  })(id, amount);
};

const setCoins = (id, amount) => {
  if (coinBridge) return coinBridge.setCoins(String(id), amount);
  return db.transaction((uid, amt) => {
    ensureUser(uid);
    stmts.setCowoncy.run(Math.max(0, Math.floor(amt)), uid);
    return ensureUser(uid).cowoncy;
  })(id, amount);
};

const transferCoins = (fromId, toId, amount) => {
  if (coinBridge) return coinBridge.transferCoins(String(fromId), String(toId), amount);
  return db.transaction((from, to, amt) => {
    const fromUser = ensureUser(from);
    if (fromUser.cowoncy < amt) return { ok: false, reason: 'insufficient' };
    ensureUser(to);
    stmts.addCowoncy.run(-amt, from);
    stmts.addCowoncy.run(amt, to);
    return { ok: true, fromBalance: ensureUser(from).cowoncy, toBalance: ensureUser(to).cowoncy };
  })(fromId, toId, amount);
};

function logCoin(adminId, targetId, amount, type) {
  stmts.logCoin.run(adminId, targetId, amount, type, Date.now());
}

const giveAnimal = db.transaction((userId, animalId, count = 1) => {
  ensureUser(userId);
  stmts.upsertAnimal.run(userId, animalId, count);
});

const takeAnimal = db.transaction((userId, animalId, count = 1) => {
  const row = stmts.getAnimal.get(userId, animalId);
  if (!row || row.count < count) return false;
  stmts.setAnimalCount.run(row.count - count, userId, animalId);
  return true;
});

function getAnimals(userId) {
  return stmts.getAnimals.all(userId);
}

function getLuck(id) {
  return ensureUser(id).luck;
}

const addLuck = db.transaction((id, delta) => {
  const u = ensureUser(id);
  const next = Math.max(0, Math.min(100, (u.luck || 0) + delta));
  stmts.setLuck.run(next, id);
  return next;
});

const setLuck = db.transaction((id, value) => {
  ensureUser(id);
  const next = Math.max(0, Math.min(100, Math.floor(value)));
  stmts.setLuck.run(next, id);
  return next;
});

const claimDaily = db.transaction((id, amount, streak) => {
  ensureUser(id);
  stmts.setDaily.run(Date.now(), streak, amount, id);
  return getUser(id);
});

const addItem = db.transaction((userId, item, count = 1) => {
  ensureUser(userId);
  stmts.upsertItem.run(userId, item, count);
});

function getItem(userId, item) {
  return stmts.getItem.get(userId, item);
}

function top(type, limit = 10, offset = 0) {
  if (type === 'cowoncy') return stmts.topCowoncy.all(limit, offset);
  if (type === 'luck') return stmts.topLuck.all(limit, offset);
  if (type === 'level') return stmts.topLevel.all(limit, offset);
  if (type === 'zoo') return stmts.topZoo.all(limit, offset);
  return [];
}

module.exports = {
  setCoinBridge,
  getCoinBridge,
  db,
  ensureUser,
  getUser,
  getBalance,
  addCoins,
  removeCoins,
  setCoins,
  transferCoins,
  logCoin,
  giveAnimal,
  takeAnimal,
  getAnimals,
  getLuck,
  addLuck,
  setLuck,
  claimDaily,
  addItem,
  getItem,
  top,
  snapshotSqlite,
  closeDatabase,
  dbPath,
  openDatabase,
};
