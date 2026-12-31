'use strict';
// Regression/acceptance tests for R1: the 777 wallet bridge and migration.
const fs = require('fs');
const os = require('os');
const path = require('path');

// Isolate the SQLite database: these tests must never touch data/777.db.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-777-bridge-'));
process.env.GLORY_777_DB_PATH = path.join(tmpDir, '777.db');
process.env.GLORY_DISABLE_DATA_BACKUP = '1';
process.on('exit', () => {
  try {
    require('../src/bot777/database/db').closeDatabase();
  } catch (_) {
    /* already closed */
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
});

const { test, eq, assert, run } = require('./helpers/harness');
const { Coins } = require('../src/systems/coins');
const { parseTargetAmount } = require('../src/bot777/utils/coinAdmin');
const db = require('../src/bot777/database/db');
const bot777 = require('../src/bot777');

function makeStore(seed = {}) {
  const data = JSON.parse(JSON.stringify(seed));
  const store = {
    getPath: (k, d) => (k in data ? data[k] : d),
    setPath: (k, v) => {
      data[k] = v;
    },
    deletePath: (k) => {
      delete data[k];
    },
    backupNow: (label = '') => {
      const p = path.join(tmpDir, `store-backup-${label || 'x'}-${Date.now()}-${Math.random()}.json`);
      fs.writeFileSync(p, JSON.stringify(data), 'utf8');
      store._backups.push(p);
      return p;
    },
    _data: data,
    _backups: [],
  };
  return store;
}

// Top-level bridged setup (in-process bridge is bound to this store/guild).
const data = {};
function getByPath(obj, key, def) {
  const parts = String(key).split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object' || !(p in cur)) return def;
    cur = cur[p];
  }
  return cur === undefined ? def : cur;
}
function setByPath(obj, key, val) {
  const parts = String(key).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (!cur[p] || typeof cur[p] !== 'object') cur[p] = {};
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = val;
}
const store = {
  getPath: (k, d) => getByPath(data, k, d),
  setPath: (k, v) => setByPath(data, k, v),
  backupNow: () => null,
};
const coins = new Coins(store);
// The bridge is armed by an applied merge, not by a plain boot: the merge below
// covers no legacy rows, so it only records the marker and turns the bridge on
// for the bridge-mode tests that follow.
bot777.configureBridge({ coins, store, guildId: 'g', config: { guildId: 'g' } }, { apply: true });

function seedSqlite(userId, cowoncy) {
  db.db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').run(String(userId));
  db.db.prepare('UPDATE users SET cowoncy=? WHERE id=?').run(Math.floor(cowoncy), String(userId));
}

test('R1: configureBridge skips when guild id is unknown (never writes under guild 0)', () => {
  const s = makeStore();
  const c = new Coins(s);
  const res = bot777.configureBridge({ coins: c, store: s, guildId: '0', config: { guildId: '0' } });
  // Either refused (fresh) or already bridged to a real guild (in-process) — both safe.
  assert(res && (res.ok === false || res.alreadyBridged === true), 'no bridge bind under guild 0');
  eq(s.getPath('coins.0', {}), {});
  eq(s.getPath('coins.undefined', {}), {});
});

test('R1: bridge makes JSON wallet the single source of truth (coins/777my/777top)', () => {
  coins.set('g', 'u1', 500);
  seedSqlite('u1', 9999); // stale legacy value must NOT be used when bridged
  eq(db.getBalance('u1'), 500);
  eq(db.getUser('u1').cowoncy, 500);
  db.addCoins('u1', 25);
  eq(coins.balance('g', 'u1'), 525);
  eq(db.getBalance('u1'), 525);
  coins.set('g', 'u2', 900);
  const top = db.top('cowoncy', 10, 0);
  eq(top[0], { id: 'u2', value: 900 });
  eq(top[1], { id: 'u1', value: 525 });
});

test('R1: a negative addCoins charges the wallet (bridge mode)', () => {
  coins.set('g', 'u3', 1000);
  db.addCoins('u3', -300);
  eq(coins.balance('g', 'u3'), 700);
});

test('R1: removeCoins reports what was taken (bridge mode)', () => {
  coins.set('g', 'u4', 100);
  eq(db.removeCoins('u4', 250), { taken: 100, balance: 0 });
});

test('addcoins <id> without an amount does not use the ID as the amount', () => {
  const message = { mentions: { users: { first: () => undefined } } };
  assert(Number.isNaN(parseTargetAmount(message, ['123456789012345678']).amount));
  eq(parseTargetAmount(message, ['123456789012345678', '50']).amount, 50);
  eq(parseTargetAmount(message, ['50', '123456789012345678']).amount, 50);
});

// Subprocess tests for migration scenarios (fresh module state per case).
const { spawnSync } = require('child_process');
const script = `
const fs=require('fs'); const os=require('os'); const path=require('path');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'glory-777-mig-'));
process.env.GLORY_777_DB_PATH=path.join(tmp,'777.db');
process.env.GLORY_DISABLE_DATA_BACKUP='1';
const db=require('./src/bot777/database/db');
const bot777=require('./src/bot777');
const { Coins } = require('./src/systems/coins');
function mkStore(seed={}){
  const data=JSON.parse(JSON.stringify(seed));
  return { getPath:(k,d)=> (k in data?data[k]:d), setPath:(k,v)=>{data[k]=v;}, deletePath:(k)=>{delete data[k];}, backupNow:(label)=>{const p=path.join(tmp,'b-'+label+'.json'); fs.writeFileSync(p, JSON.stringify(data)); return p;}, _data:data };
}
const mode=process.argv[1];
if(mode==='dry-run-old-marker'){
  db.db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').run('u10');
  db.db.prepare('UPDATE users SET cowoncy=? WHERE id=?').run(500,'u10');
  db.db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').run('u11');
  db.db.prepare('UPDATE users SET cowoncy=? WHERE id=?').run(50,'u11');
  const store=mkStore({ 'meta.migrated777CoinsToMain': { at: 1, users: 2 }, 'coins.g9.u10': 100, 'coins.g9.u11': 50 });
  const coins=new Coins(store);
  const res=bot777.configureBridge({ coins, store, guildId:'g9', config:{ guildId:'g9' } }, { });
  const dry=store.getPath('meta.currencyMergedV2DryRun');
  const applied=store.getPath('meta.currencyMergedV2');
  console.log(JSON.stringify({ ok:res.ok, dry:!!(dry&&dry.mode==='dry-run'), applied:!!(applied&&applied.applied), u10:coins.balance('g9','u10'), u11:coins.balance('g9','u11'), conflictCount: dry?dry.conflicts: -1, users: dry?dry.users:[] }));
} else if(mode==='apply'){
  db.db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').run('u20');
  db.db.prepare('UPDATE users SET cowoncy=? WHERE id=?').run(500,'u20');
  db.db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').run('u21');
  db.db.prepare('UPDATE users SET cowoncy=? WHERE id=?').run(50,'u21');
  const store=mkStore({ 'coins.g9.u20': 100, 'coins.g9.u21': 999 });
  const coins=new Coins(store);
  const res=bot777.configureBridge({ coins, store, guildId:'g9', config:{ guildId:'g9' } }, { apply: true });
  const marker=store.getPath('meta.currencyMergedV2');
  // run again (idempotent)
  const res2=bot777.configureBridge({ coins, store, guildId:'g9', config:{ guildId:'g9' } }, { apply: true });
  console.log(JSON.stringify({ ok:res.ok, applied:!!(marker&&marker.applied), changed: marker&&marker.changed, u20:coins.balance('g9','u20'), u21:coins.balance('g9','u21'), secondOk: res2 && (res2.ok===false || res2.ok===true) }));
} else if(mode==='no-old-import'){
  db.db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').run('u30');
  db.db.prepare('UPDATE users SET cowoncy=? WHERE id=?').run(700,'u30');
  const store=mkStore({ 'coins.g9.u30': 0 }); // main empty, but no old marker set
  const coins=new Coins(store);
  const res=bot777.configureBridge({ coins, store, guildId:'g9', config:{ guildId:'g9' } }, { });
  const dry=store.getPath('meta.currencyMergedV2DryRun');
  const old=store.getPath('meta.migrated777CoinsToMain');
  console.log(JSON.stringify({ ok:res.ok, u30:coins.balance('g9','u30'), dry:!!dry, oldMarker:!!old }));
}
try{ db.closeDatabase(); }catch(_){}
`;

function runNode(args) {
  return spawnSync(process.execPath, ['-e', script, args], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env },
    encoding: 'utf8',
  });
}

test('R1: old marker set => default dry run (no balance changes, lists conflicts)', () => {
  const r = runNode('dry-run-old-marker');
  assert(r.status === 0, `subprocess failed: ${r.status}\n${r.stdout}\n${r.stderr}`);
  const line = r.stdout.trim().split(/\r?\n/).pop();
  const out = JSON.parse(line);
  eq(out.ok, true);
  eq(out.dry, true);
  eq(out.applied, false);
  eq(out.u10, 100, 'json balance unchanged');
  eq(out.u11, 50, 'json balance unchanged');
  eq(out.conflictCount, 1);
  eq(out.users[0].userId, 'u10');
  eq(out.users[0].sqlite, 500);
  eq(out.users[0].json, 100);
});

test('R1: explicit apply uses max(json,sqlite), never sum; idempotent', () => {
  const r = runNode('apply');
  assert(r.status === 0, `subprocess failed: ${r.status}\n${r.stdout}\n${r.stderr}`);
  const line = r.stdout.trim().split(/\r?\n/).pop();
  const out = JSON.parse(line);
  eq(out.ok, true);
  eq(out.applied, true);
  eq(out.u20, 500, 'took max (sqlite larger)');
  eq(out.u21, 999, 'kept json when larger (never sum)');
  assert(out.secondOk === true, 'second configure is safe');
});

test('R1: when old marker not set, do not run old empty-wallet import; dry-run instead', () => {
  const r = runNode('no-old-import');
  assert(r.status === 0, `subprocess failed: ${r.status}\n${r.stdout}\n${r.stderr}`);
  const line = r.stdout.trim().split(/\r?\n/).pop();
  const out = JSON.parse(line);
  eq(out.ok, true);
  eq(out.u30, 0, 'must not import sqlite balance into empty json wallet automatically');
  eq(out.dry, true, 'dry-run report stored');
  eq(out.oldMarker, false, 'old marker not written');
});

run('economy bridge tests');
