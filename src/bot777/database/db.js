'use strict';

const path = require('path');
const fs = require('fs');
const dataBackups = require('../../database/backups');

const MIN_NODE_SQLITE = [22, 13];

function sqliteUnavailableMessage() {
  return `777 database needs Node >= ${MIN_NODE_SQLITE.join('.')} (built-in node:sqlite) or the optional better-sqlite3 package; running Node ${process.versions.node}.`;
}

function openDatabase(dbPath) {
  let builtinError;
  // Prefer Node's built-in sqlite (Node 22.5+) to avoid native builds on hosts.
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbPath);
    // match better-sqlite3 convenience shape
    if (typeof db.pragma !== 'function') {
      db.pragma = (s) => {
        try {
          return db.prepare(`PRAGMA ${s}`).all();
        } catch {
          return db.exec(`PRAGMA ${s}`);
        }
      };
    }
    if (typeof db.transaction !== 'function') {
      // Nested-safe transaction shim: nested calls use SAVEPOINTs so helpers
      // that wrap multi-step work can be composed without "transaction within
      // a transaction" errors. BEGIN IMMEDIATE takes the write lock up front.
      let depth = 0;
      db.transaction =
        (fn) =>
        (...args) => {
          const outer = depth === 0;
          const savepoint = `glory_sp_${depth}`;
          if (outer) db.exec('BEGIN IMMEDIATE');
          else db.exec(`SAVEPOINT ${savepoint}`);
          depth += 1;
          try {
            const res = fn(...args);
            depth -= 1;
            if (outer) db.exec('COMMIT');
            else db.exec(`RELEASE ${savepoint}`);
            return res;
          } catch (err) {
            depth -= 1;
            try {
              if (outer) db.exec('ROLLBACK');
              else {
                db.exec(`ROLLBACK TO ${savepoint}`);
                db.exec(`RELEASE ${savepoint}`);
              }
            } catch (_) {
              /* already rolled back / no transaction */
            }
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
// Tests / advanced deployments can point GLORY_777_DB_PATH at another file.
const defaultDataDir = path.join(__dirname, '..', '..', '..', 'data');
const dbPath = process.env.GLORY_777_DB_PATH
  ? path.resolve(process.env.GLORY_777_DB_PATH)
  : path.join(defaultDataDir, '777.db');
const dataDir = path.dirname(dbPath);
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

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

CREATE TABLE IF NOT EXISTS pet_names (
  user_id TEXT NOT NULL,
  animal_id TEXT NOT NULL,
  nick TEXT NOT NULL,
  PRIMARY KEY (user_id, animal_id)
);
`);

// Rotating SQLite backup: once on startup (if older than an hour), then hourly.
// Keeps the 10 newest snapshots in data/backups/.
const backupsEnabled = process.env.GLORY_DISABLE_DATA_BACKUP !== '1';
const sqliteBackupOpts = { label: '777', keep: 10, minIntervalMs: 60 * 60 * 1000 };
function snapshotSqlite(force = false) {
  if (!backupsEnabled) return null;
  try {
    return dataBackups.backupSqlite(db, dbPath, force ? { ...sqliteBackupOpts, minIntervalMs: 0 } : sqliteBackupOpts);
  } catch (err) {
    console.warn(`[777] sqlite backup failed: ${err.message}`);
    return null;
  }
}

let sqliteBackupTimer = null;
let sqliteClosed = false;
function closeDatabase(_reason = 'shutdown') {
  if (sqliteClosed) return false;
  sqliteClosed = true;
  if (sqliteBackupTimer) clearInterval(sqliteBackupTimer);
  snapshotSqlite(true);
  try {
    db.close();
  } catch (_) {
    /* already closed */
  }
  return true;
}

// Best-effort startup snapshot (throttled to once an hour) and hourly timer.
if (backupsEnabled) {
  snapshotSqlite(false);
  sqliteBackupTimer = setInterval(() => snapshotSqlite(false), 60 * 60 * 1000);
  if (typeof sqliteBackupTimer.unref === 'function') sqliteBackupTimer.unref();
}

const stmts = {
  getUser: db.prepare('SELECT * FROM users WHERE id = ?'),
  insertUser: db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)'),
  // Legacy cowoncy columns are kept for migration/compat reads only (R1: the
  // JSON coins wallet is the single source of truth when bridged).
  setCowoncy: db.prepare('UPDATE users SET cowoncy = ? WHERE id = ?'),
  addCowoncy: db.prepare('UPDATE users SET cowoncy = cowoncy + ? WHERE id = ?'),
  addXp: db.prepare('UPDATE users SET xp = xp + ? WHERE id = ?'),
  setLuck: db.prepare('UPDATE users SET luck = ? WHERE id = ?'),
  updateDaily: db.prepare('UPDATE users SET last_daily = ?, daily_streak = ? WHERE id = ?'),
  getAnimal: db.prepare('SELECT * FROM animals WHERE user_id = ? AND animal_id = ?'),
  getAnimals: db.prepare('SELECT * FROM animals WHERE user_id = ? AND count > 0 ORDER BY count DESC'),
  upsertAnimal: db.prepare(`INSERT INTO animals (user_id, animal_id, count) VALUES (?, ?, ?)
    ON CONFLICT(user_id, animal_id) DO UPDATE SET count = count + excluded.count`),
  consumeAnimal: db.prepare('UPDATE animals SET count = count - ? WHERE user_id = ? AND animal_id = ? AND count >= ?'),
  setAnimalCount: db.prepare('UPDATE animals SET count = ? WHERE user_id = ? AND animal_id = ?'),
  getItem: db.prepare('SELECT * FROM items WHERE user_id = ? AND item = ?'),
  upsertItem: db.prepare(`INSERT INTO items (user_id, item, count) VALUES (?, ?, ?)
    ON CONFLICT(user_id, item) DO UPDATE SET count = count + excluded.count`),
  consumeItem: db.prepare('UPDATE items SET count = count - ? WHERE user_id = ? AND item = ? AND count >= ?'),
  setItemOne: db.prepare(`INSERT INTO items (user_id, item, count) VALUES (?, ?, 1)
    ON CONFLICT(user_id, item) DO UPDATE SET count = 1`),
  getWeapon: db.prepare('SELECT * FROM weapons WHERE user_id = ? AND weapon_id = ?'),
  insertWeapon: db.prepare(
    'INSERT OR IGNORE INTO weapons (user_id, weapon_id, durability, equipped) VALUES (?, ?, 100, 0)',
  ),
  deleteWeapon: db.prepare('DELETE FROM weapons WHERE user_id = ? AND weapon_id = ?'),
  unequipAll: db.prepare('UPDATE weapons SET equipped = 0 WHERE user_id = ?'),
  equipOne: db.prepare('UPDATE weapons SET equipped = 1 WHERE user_id = ? AND weapon_id = ?'),
  upsertPetName: db.prepare(`INSERT INTO pet_names (user_id, animal_id, nick) VALUES (?, ?, ?)
    ON CONFLICT(user_id, animal_id) DO UPDATE SET nick = excluded.nick`),
  getWheelLast: db.prepare("SELECT count FROM items WHERE user_id = ? AND item = '__wheel_last'"),
  setWheelLast: db.prepare(
    "INSERT INTO items (user_id, item, count) VALUES (?, '__wheel_last', ?) ON CONFLICT(user_id, item) DO UPDATE SET count = excluded.count",
  ),
  logCoin: db.prepare('INSERT INTO coin_logs (admin_id, target_id, amount, type, timestamp) VALUES (?, ?, ?, ?, ?)'),
  topCowoncy: db.prepare('SELECT id, cowoncy as value FROM users ORDER BY cowoncy DESC LIMIT ? OFFSET ?'),
  topLuck: db.prepare('SELECT id, luck as value FROM users ORDER BY luck DESC LIMIT ? OFFSET ?'),
  topLevel: db.prepare('SELECT id, level as value FROM users ORDER BY level DESC, xp DESC LIMIT ? OFFSET ?'),
  topZoo: db.prepare(
    `SELECT user_id as id, SUM(count) as value FROM animals GROUP BY user_id ORDER BY value DESC LIMIT ? OFFSET ?`,
  ),
  countUsers: db.prepare('SELECT COUNT(*) as c FROM users'),
};

function ensureUser(id) {
  const uid = String(id);
  stmts.insertUser.run(uid);
  return stmts.getUser.get(uid);
}

// ---------------------------------------------------------------------------
// Transaction coordinator
//
// `atomic(fn)` runs `fn` synchronously inside one SQLite transaction (nested
// calls become SAVEPOINTs). Coin operations routed through the wallet bridge
// are NOT part of the SQLite transaction, so they are journaled here and
// compensated in reverse order if the transaction rolls back. Callbacks must
// therefore stay synchronous.
// ---------------------------------------------------------------------------

const ROLLBACK = Symbol('777-rollback');
let txDepth = 0;
let txBridgeOps = null;

// Aborts the surrounding atomic() block and returns `result` to its caller.
function rollback(result) {
  const err = new Error('777 transaction rollback');
  err[ROLLBACK] = true;
  err.result = result;
  throw err;
}

function trackBridgeOp(op) {
  if (Array.isArray(txBridgeOps)) txBridgeOps.push(op);
}

function compensate(fromIndex) {
  if (!coinBridge || !Array.isArray(txBridgeOps)) return;
  const ops = txBridgeOps.splice(fromIndex).reverse();
  for (const op of ops) {
    try {
      if (op.type === 'debit') coinBridge.addCoins(op.uid, op.amount);
      else if (op.type === 'credit') coinBridge.removeCoins(op.uid, op.amount);
      else if (op.type === 'set' && typeof coinBridge.setCoins === 'function') coinBridge.setCoins(op.uid, op.previous);
    } catch (_) {
      /* best-effort compensation */
    }
  }
}

function atomic(fn) {
  const outer = txDepth === 0;
  if (outer) txBridgeOps = [];
  const checkpoint = txBridgeOps ? txBridgeOps.length : 0;
  try {
    return db.transaction(() => {
      txDepth += 1;
      try {
        const result = fn();
        if (result && typeof result.then === 'function') {
          throw new Error('atomic() requires a synchronous callback');
        }
        return result;
      } finally {
        txDepth -= 1;
      }
    })();
  } catch (err) {
    if (coinBridge && txBridgeOps) compensate(checkpoint);
    if (err && err[ROLLBACK]) return err.result;
    throw err;
  } finally {
    if (outer) txBridgeOps = null;
  }
}

// ---------------------------------------------------------------------------
// Wallet / coins (bridge-aware)
// ---------------------------------------------------------------------------

let coinBridge = null;
function setCoinBridge(bridge) {
  coinBridge = bridge && typeof bridge.getBalance === 'function' ? bridge : null;
  return coinBridge;
}
function getCoinBridge() {
  return coinBridge;
}

// ---------------------------------------------------------------------------
// Legacy wallet seal
//
// The `users.cowoncy` column is the pre-bridge source of truth. Once the
// currency merge has been applied the JSON wallet is authoritative and the
// column is frozen history: it must never be read as a fallback, because a
// member would silently see a stale number. `sealLegacyWallet()` marks that
// state, and every legacy read then fails loudly instead of guessing.
// ---------------------------------------------------------------------------

let legacyWalletSealed = false;
let legacyWalletSealReason = null;

function sealLegacyWallet(reason = 'currency_merge_applied') {
  legacyWalletSealed = true;
  legacyWalletSealReason = String(reason);
  return true;
}

function isLegacyWalletSealed() {
  return legacyWalletSealed;
}

function legacyWalletError() {
  const err = new Error(
    '777 wallet source unavailable: the JSON wallet is authoritative after the currency merge, ' +
      `but no coin bridge is bound (sealed by: ${legacyWalletSealReason || 'unknown'}). ` +
      'Refusing to read the stale SQLite balance.',
  );
  err.code = 'ERR_WALLET_SOURCE_UNAVAILABLE';
  return err;
}

// Test hook only: the seal is one-way in production.
function _resetLegacyWalletSeal() {
  legacyWalletSealed = false;
  legacyWalletSealReason = null;
}

function readBalance(uid) {
  const id = String(uid);
  if (coinBridge) {
    const b = Number(coinBridge.getBalance(id));
    return Number.isFinite(b) && b > 0 ? Math.floor(b) : 0;
  }
  if (legacyWalletSealed) throw legacyWalletError();
  return ensureUser(id).cowoncy;
}

function getBalance(id) {
  return readBalance(id);
}

// Debits inside the current atomic() context. requireFull=true refuses a
// partial charge (spend); otherwise up to the available balance is taken.
function debitTx(uid, amount, { requireFull = false } = {}) {
  const id = String(uid);
  const amt = Math.max(0, Math.floor(Number(amount) || 0));
  if (amt <= 0) return { ok: true, taken: 0, balance: readBalance(id) };
  if (coinBridge) {
    const bal = readBalance(id);
    if (requireFull && bal < amt) return { ok: false, reason: 'insufficient', taken: 0, balance: bal };
    const want = requireFull ? amt : Math.min(amt, bal);
    if (want <= 0) return { ok: true, taken: 0, balance: bal };
    const res = coinBridge.removeCoins(id, want);
    let taken = want;
    if (res && typeof res === 'object' && Number.isFinite(Number(res.taken))) {
      taken = Math.max(0, Math.min(want, Math.floor(Number(res.taken))));
    }
    if (requireFull && taken < amt) {
      if (taken > 0) {
        try {
          coinBridge.addCoins(id, taken);
        } catch (_) {
          /* ignore */
        }
      }
      return { ok: false, reason: 'insufficient', taken: 0, balance: readBalance(id) };
    }
    if (taken > 0) trackBridgeOp({ type: 'debit', uid: id, amount: taken });
    return { ok: true, taken, balance: readBalance(id) };
  }
  const u = ensureUser(id);
  const bal = Math.max(0, Math.floor(Number(u.cowoncy) || 0));
  if (requireFull && bal < amt) return { ok: false, reason: 'insufficient', taken: 0, balance: bal };
  const take = requireFull ? amt : Math.min(amt, bal);
  if (take > 0) stmts.addCowoncy.run(-take, id);
  return { ok: true, taken: take, balance: Math.max(0, bal - take) };
}

function creditTx(uid, amount) {
  const id = String(uid);
  const amt = Math.max(0, Math.floor(Number(amount) || 0));
  if (amt <= 0) return readBalance(id);
  if (coinBridge) {
    const res = coinBridge.addCoins(id, amt);
    trackBridgeOp({ type: 'credit', uid: id, amount: amt });
    return Number.isFinite(Number(res)) ? Number(res) : readBalance(id);
  }
  ensureUser(id);
  stmts.addCowoncy.run(amt, id);
  return ensureUser(id).cowoncy;
}

const addCoins = (id, amount) => {
  const uid = String(id);
  const raw = Number(amount);
  if (!Number.isFinite(raw)) return readBalance(uid);
  const amt = Math.trunc(raw);
  if (amt === 0) return readBalance(uid);
  return atomic(() => {
    if (amt < 0) return debitTx(uid, -amt, { requireFull: false }).balance;
    return creditTx(uid, amt);
  });
};

const removeCoins = (id, amount) => {
  const uid = String(id);
  const amt = Math.max(0, Math.floor(Number(amount) || 0));
  return atomic(() => {
    const r = debitTx(uid, amt, { requireFull: false });
    return { taken: r.taken, balance: r.balance };
  });
};

const setCoins = (id, amount) => {
  const uid = String(id);
  const target = Math.max(0, Math.floor(Number(amount) || 0));
  return atomic(() => {
    if (coinBridge && typeof coinBridge.setCoins === 'function') {
      const previous = readBalance(uid);
      const res = coinBridge.setCoins(uid, target);
      trackBridgeOp({ type: 'set', uid, previous });
      return Number.isFinite(Number(res)) ? Number(res) : readBalance(uid);
    }
    const current = readBalance(uid);
    if (target === current) return current;
    if (target > current) return creditTx(uid, target - current);
    debitTx(uid, current - target, { requireFull: false });
    return readBalance(uid);
  });
};

const transferCoins = (fromId, toId, amount) => {
  const from = String(fromId);
  const to = String(toId);
  const raw = Number(amount);
  const amt = Number.isFinite(raw) ? Math.floor(raw) : NaN;
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, reason: 'invalid_amount' };
  if (from === to) return { ok: false, reason: 'self' };
  return atomic(() => {
    const debit = debitTx(from, amt, { requireFull: true });
    if (!debit.ok) return rollback({ ok: false, reason: 'insufficient' });
    creditTx(to, amt);
    return { ok: true, fromBalance: readBalance(from), toBalance: readBalance(to) };
  });
};

// Spends `amount` from the wallet and runs `work` inside the same transaction.
// If `work` throws, returns { ok: false } or the transaction cannot commit,
// the debit is rolled back (SQLite) or refunded (bridge).
function spendCoins(userId, amount, work) {
  const uid = String(userId);
  const amt = Math.max(0, Math.floor(Number(amount) || 0));
  return atomic(() => {
    const debit = debitTx(uid, amt, { requireFull: true });
    if (!debit.ok) return rollback({ ok: false, reason: 'insufficient', balance: debit.balance });
    const result = work();
    const out = result && typeof result === 'object' ? result : { ok: true };
    if (out.ok === false) return rollback(out);
    return { ...out, balance: debit.balance, ...(out.balance !== undefined ? { balance: out.balance } : {}) };
  });
}

// Runs `work` (state changes + reward delivery) atomically and credits coins
// only when the work succeeds.
function rewardCoins(userId, amount, work) {
  const uid = String(userId);
  const amt = Math.max(0, Math.floor(Number(amount) || 0));
  return atomic(() => {
    const result = work();
    const out = result && typeof result === 'object' ? result : { ok: true };
    if (out.ok === false) return rollback(out);
    if (amt > 0) out.balance = creditTx(uid, amt);
    return out;
  });
}

// ---------------------------------------------------------------------------
// SQLite row helpers (used inside atomic callbacks; they never open their own
// transaction so composing them cannot partially commit)
// ---------------------------------------------------------------------------

function addItemTx(uid, item, count = 1) {
  const id = String(uid);
  ensureUser(id);
  stmts.upsertItem.run(id, String(item), Math.max(0, Math.floor(Number(count) || 0)));
}

function addAnimalTx(uid, animalId, count = 1) {
  const id = String(uid);
  ensureUser(id);
  stmts.upsertAnimal.run(id, String(animalId), Math.max(0, Math.floor(Number(count) || 0)));
}

function consumeAnimalTx(uid, animalId, count = 1) {
  const qty = Math.max(1, Math.floor(Number(count) || 0));
  const res = stmts.consumeAnimal.run(qty, String(uid), String(animalId), qty);
  return Number(res && res.changes) > 0;
}

function consumeItemTx(uid, item, count = 1) {
  const qty = Math.max(1, Math.floor(Number(count) || 0));
  const res = stmts.consumeItem.run(qty, String(uid), String(item), qty);
  return Number(res && res.changes) > 0;
}

function addLuckTx(uid, delta) {
  const id = String(uid);
  const u = ensureUser(id);
  const next = Math.max(0, Math.min(100, (Number(u.luck) || 0) + Math.trunc(Number(delta) || 0)));
  stmts.setLuck.run(next, id);
  return next;
}

// ---------------------------------------------------------------------------
// Public gameplay helpers (atomic multi-step operations)
// ---------------------------------------------------------------------------

// Buy `count` of a shop item for `totalCost` coins.
function buyItem(userId, itemId, count, totalCost) {
  const uid = String(userId);
  const qty = Math.max(1, Math.floor(Number(count) || 1));
  return spendCoins(uid, totalCost, () => {
    addItemTx(uid, itemId, qty);
    return { ok: true };
  });
}

// Buy a weapon for `cost` coins (fails with 'owned' when it is already owned).
function buyWeapon(userId, weaponId, cost) {
  const uid = String(userId);
  const amt = Math.max(0, Math.floor(Number(cost) || 0));
  return atomic(() => {
    // Ownership is checked before the debit so an existing weapon is never charged.
    if (stmts.getWeapon.get(uid, String(weaponId))) return rollback({ ok: false, reason: 'owned' });
    const debit = debitTx(uid, amt, { requireFull: true });
    if (!debit.ok) return rollback({ ok: false, reason: 'insufficient', balance: debit.balance });
    ensureUser(uid);
    const res = stmts.insertWeapon.run(uid, String(weaponId));
    if (!res || Number(res.changes) <= 0) return rollback({ ok: false, reason: 'owned' });
    return { ok: true, balance: debit.balance };
  });
}

// Sell animal stacks for coins: every stack is removed or none are and no coins are paid.
function sellAnimals(userId, items, coins) {
  const uid = String(userId);
  const take = (items || [])
    .map((it) => ({ animalId: String(it.animalId), count: Math.max(1, Math.floor(Number(it.count) || 0)) }))
    .filter((it) => it.animalId);
  if (!take.length) return { ok: false, reason: 'empty' };
  const amount = Math.max(0, Math.floor(Number(coins) || 0));
  return atomic(() => {
    let total = 0;
    for (const it of take) {
      if (!consumeAnimalTx(uid, it.animalId, it.count)) return rollback({ ok: false, reason: 'insufficient' });
      total += it.count;
    }
    const balance = creditTx(uid, amount);
    return { ok: true, animals: total, coins: amount, balance };
  });
}

// Sacrifice animal stacks for Essence: all-or-nothing.
function sacrificeAnimals(userId, items, essence) {
  const uid = String(userId);
  const take = (items || [])
    .map((it) => ({ animalId: String(it.animalId), count: Math.max(1, Math.floor(Number(it.count) || 0)) }))
    .filter((it) => it.animalId);
  if (!take.length) return { ok: false, reason: 'empty' };
  const amount = Math.max(0, Math.floor(Number(essence) || 0));
  return atomic(() => {
    let total = 0;
    for (const it of take) {
      if (!consumeAnimalTx(uid, it.animalId, it.count)) return rollback({ ok: false, reason: 'insufficient' });
      total += it.count;
    }
    if (amount > 0) addItemTx(uid, 'essence', amount);
    return { ok: true, animals: total, essence: amount };
  });
}

// Open a container item (crate/lootbox): consume exactly one box and grant the
// rolled rewards in the same transaction.
function openContainer(userId, boxItem, reward = {}) {
  const uid = String(userId);
  const animals = Array.isArray(reward.animals) ? reward.animals : [];
  const essence = Math.max(0, Math.floor(Number(reward.essence) || 0));
  const coins = Math.max(0, Math.floor(Number(reward.coins) || 0));
  return atomic(() => {
    if (!consumeItemTx(uid, boxItem, 1)) return rollback({ ok: false, reason: 'missing' });
    for (const a of animals) {
      const aid = typeof a === 'string' ? a : a && (a.id || a.animalId);
      if (aid) addAnimalTx(uid, aid, 1);
    }
    if (essence > 0) addItemTx(uid, 'essence', essence);
    const balance = creditTx(uid, coins);
    return { ok: true, balance };
  });
}

// Pay `cost` coins and grant all hunted animals together.
function huntBatch(userId, cost, animals) {
  const uid = String(userId);
  const list = Array.isArray(animals) ? animals : [];
  return spendCoins(uid, cost, () => {
    for (const a of list) {
      const aid = typeof a === 'string' ? a : a && (a.id || a.animalId);
      if (aid) addAnimalTx(uid, aid, 1);
    }
    return { ok: true };
  });
}

// Dismantle a weapon for Essence: the weapon is removed only if the Essence is granted.
function dismantleWeapon(userId, weaponId, essence) {
  const uid = String(userId);
  const amount = Math.max(0, Math.floor(Number(essence) || 0));
  return atomic(() => {
    const res = stmts.deleteWeapon.run(uid, String(weaponId));
    if (!res || Number(res.changes) <= 0) return rollback({ ok: false, reason: 'missing' });
    if (amount > 0) addItemTx(uid, 'essence', amount);
    return { ok: true, essence: amount };
  });
}

function equipWeapon(userId, weaponId) {
  const uid = String(userId);
  return atomic(() => {
    if (!stmts.getWeapon.get(uid, String(weaponId))) return rollback({ ok: false, reason: 'missing' });
    stmts.unequipAll.run(uid);
    stmts.equipOne.run(uid, String(weaponId));
    return { ok: true };
  });
}

// Battle/boss rewards: coins + xp + item drops applied atomically.
function grantBattleReward(userId, reward = {}) {
  const uid = String(userId);
  const coins = Math.max(0, Math.floor(Number(reward.coins) || 0));
  const xp = Math.max(0, Math.floor(Number(reward.xp) || 0));
  const items = Array.isArray(reward.items) ? reward.items : [];
  return atomic(() => {
    if (xp > 0) {
      ensureUser(uid);
      stmts.addXp.run(xp, uid);
    }
    for (const it of items) {
      const id = typeof it === 'string' ? it : it && (it.id || it.item);
      const count = typeof it === 'object' && it ? Math.max(1, Math.floor(Number(it.count) || 1)) : 1;
      if (id) addItemTx(uid, id, count);
    }
    const balance = creditTx(uid, coins);
    return { ok: true, balance };
  });
}

function renameAnimal(userId, animalId, nick) {
  const uid = String(userId);
  const animal = String(animalId);
  const clean = String(nick == null ? '' : nick);
  return atomic(() => {
    const row = stmts.getAnimal.get(uid, animal);
    if (!row || Number(row.count) <= 0) return rollback({ ok: false, reason: 'missing' });
    // Legacy marker items are kept for backward compatibility (hidden in inv).
    stmts.setItemOne.run(uid, `__nick_${animal}`);
    stmts.setItemOne.run(uid, `__nickval_${animal}_${clean}`);
    ensureUser(uid);
    stmts.upsertPetName.run(uid, animal, clean);
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------
// Daily reward
// ---------------------------------------------------------------------------

// Legacy signature kept for compatibility; credits the bridge wallet when a
// coin bridge is active (previously it only touched the unused SQLite column).
const claimDaily = (id, amount, streak) =>
  atomic(() => {
    const uid = String(id);
    ensureUser(uid);
    stmts.updateDaily.run(Date.now(), Math.max(0, Math.floor(Number(streak) || 0)), uid);
    creditTx(uid, amount);
    return { ...ensureUser(uid), cowoncy: readBalance(uid) };
  });

// Atomic daily claim: re-checks the cooldown inside the transaction and lets
// `compute({ streak, last, now, user })` return { amount, streak }.
function claimDailyIfReady(id, { dayMs = 24 * 60 * 60 * 1000, now = Date.now(), compute } = {}) {
  const uid = String(id);
  const window = Math.max(1, Number(dayMs) || 24 * 60 * 60 * 1000);
  return atomic(() => {
    const u = ensureUser(uid);
    const last = Number(u.last_daily || 0);
    if (now - last < window) {
      return rollback({ ok: false, reason: 'cooldown', next: Math.floor((last + window) / 1000) });
    }
    let streak = Number(u.daily_streak || 0);
    let amount = 0;
    if (typeof compute === 'function') {
      const plan = compute({ streak, last, now, user: u }) || {};
      amount = Math.max(0, Math.floor(Number(plan.amount) || 0));
      streak = Math.max(0, Math.floor(Number(plan.streak) || 0));
    }
    stmts.updateDaily.run(now, streak, uid);
    if (amount > 0) creditTx(uid, amount);
    const user = ensureUser(uid);
    return { ok: true, amount, streak, user, balance: readBalance(uid) };
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function getUser(id) {
  const u = ensureUser(id);
  // R1: cowoncy reads come from the JSON bridge when active. Once the merge is
  // applied the legacy column is frozen history, so a sealed wallet fails loudly
  // here too instead of handing 777my the stale row value.
  if (coinBridge) return { ...u, cowoncy: readBalance(id) };
  if (legacyWalletSealed) throw legacyWalletError();
  return u;
}

function logCoin(adminId, targetId, amount, type) {
  stmts.logCoin.run(String(adminId), String(targetId), Math.trunc(Number(amount) || 0), String(type), Date.now());
}

const giveAnimal = (userId, animalId, count = 1) =>
  atomic(() => {
    addAnimalTx(userId, animalId, count);
  });

const takeAnimal = (userId, animalId, count = 1) =>
  atomic(() => {
    const qty = Math.max(1, Math.floor(Number(count) || 0));
    return consumeAnimalTx(userId, animalId, qty);
  });

function getAnimals(userId) {
  return stmts.getAnimals.all(String(userId));
}

function getLuck(id) {
  return ensureUser(id).luck;
}

const addLuck = (id, delta) => atomic(() => addLuckTx(id, delta));

const setLuck = (id, value) =>
  atomic(() => {
    const uid = String(id);
    ensureUser(uid);
    const next = Math.max(0, Math.min(100, Math.floor(Number(value) || 0)));
    stmts.setLuck.run(next, uid);
    return next;
  });

const addItem = (userId, item, count = 1) =>
  atomic(() => {
    addItemTx(userId, item, count);
  });

function getItem(userId, item) {
  return stmts.getItem.get(String(userId), String(item));
}

function top(type, limit = 10, offset = 0) {
  if (type === 'cowoncy') {
    // R1: when bridged, read from the JSON coins leaderboard (single source of truth).
    if (coinBridge && typeof coinBridge.leaderboard === 'function') {
      return coinBridge
        .leaderboard(limit, offset)
        .map((r) => ({ id: String(r.userId), value: Number(r.balance) || 0 }));
    }
    // Never rank by the frozen legacy column once the JSON wallet took over.
    if (legacyWalletSealed) throw legacyWalletError();
    return stmts.topCowoncy.all(limit, offset);
  }
  if (type === 'luck') return stmts.topLuck.all(limit, offset);
  if (type === 'level') return stmts.topLevel.all(limit, offset);
  if (type === 'zoo') return stmts.topZoo.all(limit, offset);
  return [];
}

module.exports = {
  setCoinBridge,
  getCoinBridge,
  sealLegacyWallet,
  isLegacyWalletSealed,
  _resetLegacyWalletSeal,
  db,
  ensureUser,
  getUser,
  getBalance,
  addCoins,
  removeCoins,
  setCoins,
  transferCoins,
  atomic,
  rollback,
  spendCoins,
  rewardCoins,
  buyItem,
  buyWeapon,
  sellAnimals,
  sacrificeAnimals,
  openContainer,
  huntBatch,
  dismantleWeapon,
  equipWeapon,
  grantBattleReward,
  renameAnimal,
  logCoin,
  giveAnimal,
  takeAnimal,
  getAnimals,
  getLuck,
  addLuck,
  setLuck,
  claimDaily,
  claimDailyIfReady,
  addItem,
  getItem,
  top,
  snapshotSqlite,
  closeDatabase,
  dbPath,
  openDatabase,
  // prepared wheel helpers (used by commands/economy/wheel.js inside atomic())
  wheelLast: (userId) => {
    const row = stmts.getWheelLast.get(String(userId));
    return row ? Number(row.count) || 0 : 0;
  },
  setWheelLast: (userId, ts) => stmts.setWheelLast.run(String(userId), Math.floor(Number(ts) || 0)),
};
