'use strict';

// Review of 3139777 — currency side.
//
// Covers: the read-source order (no balance may drop before the merge is
// applied), backups only on a real apply, the dry-run report not being
// rewritten, the legacy SQLite column never coming back as a silent fallback,
// the owner-only /currency-merge path, and the dead forceApply ternary.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// Isolate the SQLite database: these tests must never touch data/777.db.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-currency-review-'));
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

const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const { handlers, handleAdminConfirm } = require('../src/slash');
const db = require('../src/bot777/database/db');

const seedSqlite = (userId, cowoncy) => {
  db.db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').run(String(userId));
  db.db.prepare('UPDATE users SET cowoncy=? WHERE id=?').run(Math.floor(cowoncy), String(userId));
};

// ---------------------------------------------------------------------------
// In-process: the owner command (this is the first test, so no bridge is bound
// yet in this process).
// ---------------------------------------------------------------------------

test('/currency-merge: owner-gated, confirm step, applies and reports what changed', async () => {
  const w = createWorld();
  w.app._guildId = w.guild.id;
  const owner = w.makeMember(w.guild.ownerId, { name: 'Owner' });
  const g = w.guild.id;

  // Old 777 balances are higher than the JSON wallet: exactly the case that
  // used to make a member's balance drop on boot.
  seedSqlite('u1', 500);
  seedSqlite('u2', 50);
  w.app.coins.set(g, 'u1', 100);
  w.app.coins.set(g, 'u2', 999);

  const slash = async (member) => {
    const i = w.interaction('chat', {
      commandName: 'currency-merge',
      member,
      user: member.user,
      channel: w.chat,
    });
    await handlers['currency-merge'](w.app, i);
    return i;
  };

  const denied = await slash(w.user);
  eq(denied.last().content, "You don't have permission!");
  eq(w.store.getPath('meta.currencyMergedV2'), undefined, 'nothing applied for a non-owner');

  const prompt = await slash(owner);
  const reply = prompt.last();
  assert(reply.embeds?.length, 'the owner gets a preview card');
  const preview = JSON.stringify(reply.embeds[0].data ?? reply.embeds[0]);
  assert(/2 member\(s\)/.test(preview), `preview counts the legacy rows: ${preview}`);
  assert(/1 of them would go up/.test(preview), `preview counts the raises: ${preview}`);
  eq(reply.components[0].components[0].toJSON().custom_id, `confirm:currency-merge:yes:${owner.id}`);
  eq(w.app.coins.balance(g, 'u1'), 100, 'the preview changes nothing');
  eq(w.store.getPath('meta.currencyMergedV2'), undefined, 'no marker from the preview');

  // A different member cannot press the owner's confirm button.
  const foreign = w.interaction('button', {
    customId: `confirm:currency-merge:yes:${owner.id}`,
    user: w.user.user,
    member: w.user,
  });
  await handleAdminConfirm(w.app, foreign);
  assert(
    /Only the member who ran the command can confirm/.test(String(foreign.last().content || '')),
    `a stranger cannot press it: ${foreign.last().content}`,
  );
  eq(w.app.coins.balance(g, 'u1'), 100, 'still nothing applied');

  const confirm = w.interaction('button', {
    customId: `confirm:currency-merge:yes:${owner.id}`,
    user: owner.user,
    member: owner,
  });
  await handleAdminConfirm(w.app, confirm);
  const done = confirm.responses.find((r) => r.type === 'edit') || confirm.last();
  assert(/Wallet merge applied/.test(done.content), done.content);
  assert(/1\*\* balance/.test(done.content), `report says what changed: ${done.content}`);
  assert(/<@u1> 100 → 500/.test(done.content), `report names the member and both numbers: ${done.content}`);

  const marker = w.store.getPath('meta.currencyMergedV2');
  eq(marker.applied, true);
  eq(marker.changed, 1);
  eq(marker.rule, 'max(json,sqlite) never sum');
  eq(w.app.coins.balance(g, 'u1'), 500, 'raised to max, never summed');
  eq(w.app.coins.balance(g, 'u2'), 999, 'a higher JSON balance is untouched');
  assert(marker.backups.json, 'a JSON backup was taken for the apply');

  // After the apply the bridge is armed, so 777 reads the coins wallet.
  eq(db.getBalance('u1'), 500);
  eq(db.top('cowoncy', 10, 0)[0], { id: 'u2', value: 999 });

  const again = await slash(owner);
  assert(/already applied/.test(again.last().content), again.last().content);
  w.cleanup();
});

// ---------------------------------------------------------------------------
// Subprocess scenarios: each one boots the 777 module with fresh state.
// ---------------------------------------------------------------------------

const script = `
const fs = require('fs');
const os = require('os');
const path = require('path');
const mode = process.env.CUR_MODE;
const storePath = process.env.CUR_STORE || null;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-cur-case-'));
process.env.GLORY_777_DB_PATH = path.join(tmp, '777.db');
process.env.GLORY_DISABLE_DATA_BACKUP = '1';
if (mode === 'env-apply') process.env.GLORY_APPLY_CURRENCY_MERGE_V2 = '1';

const db = require('./src/bot777/database/db');
const bot777 = require('./src/bot777');
const { Coins } = require('./src/systems/coins');

let data = {};
if (storePath && fs.existsSync(storePath)) data = JSON.parse(fs.readFileSync(storePath, 'utf8'));
const getByPath = (obj, key, def) => {
  const parts = String(key).split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object' || !(p in cur)) return def;
    cur = cur[p];
  }
  return cur === undefined ? def : cur;
};
const setByPath = (obj, key, val) => {
  const parts = String(key).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const p = parts[i];
    if (!cur[p] || typeof cur[p] !== 'object') cur[p] = {};
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = val;
};
const counts = { jsonBackups: 0, sqliteSnapshots: 0 };
const store = {
  getPath: (k, d) => getByPath(data, k, d),
  setPath: (k, v) => setByPath(data, k, v),
  deletePath: (k) => { delete data[k]; },
  backupNow: () => { counts.jsonBackups += 1; return path.join(tmp, 'json-backup-' + counts.jsonBackups + '.json'); },
};
db.snapshotSqlite = () => { counts.sqliteSnapshots += 1; return path.join(tmp, 'sqlite-' + counts.sqliteSnapshots + '.db'); };
const coins = new Coins(store);
const seed = (id, v) => {
  db.db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').run(id);
  db.db.prepare('UPDATE users SET cowoncy=? WHERE id=?').run(v, id);
};
const gid = mode === 'guild-unknown' ? '0' : 'g9';

if (mode === 'pre-merge' || mode === 'boot-twice') {
  seed('u1', 500);
  seed('u2', 50);
  setByPath(data, 'coins.g9.u1', 100);
  setByPath(data, 'coins.g9.u2', 50);
  setByPath(data, 'meta.migrated777CoinsToMain', { at: 1, users: 2 });
}
if (mode === 'applied-boot') {
  seed('u1', 500);
  setByPath(data, 'coins.g9.u1', 500);
  setByPath(data, 'meta.currencyMergedV2', { at: 1, applied: true, changed: 1, rule: 'max(json,sqlite) never sum' });
}
if (mode === 'guild-unknown') {
  seed('u1', 9999);
  setByPath(data, 'coins.g9.u1', 500);
  setByPath(data, 'meta.currencyMergedV2', { at: 1, applied: true, changed: 1, rule: 'max(json,sqlite) never sum' });
}
if (mode === 'apply') {
  seed('u20', 500);
  seed('u21', 50);
  setByPath(data, 'coins.g9.u20', 100);
  setByPath(data, 'coins.g9.u21', 999);
}

const applyOpt = mode === 'apply' ? { apply: true } : {};
const res = bot777.configureBridge({ coins, store, guildId: gid, config: { guildId: gid } }, applyOpt);

const out = {
  mode,
  ok: res.ok,
  reason: res.reason || null,
  bridged: Boolean(db.getCoinBridge()),
  pending: Boolean(res.pending),
  dryRun: Boolean(res.dryRun),
  counts,
  jsonU1: coins.balance('g9', 'u1'),
  balances: { u20: coins.balance('g9', 'u20'), u21: coins.balance('g9', 'u21') },
  marker: getByPath(data, 'meta.currencyMergedV2', null),
  dry: getByPath(data, 'meta.currencyMergedV2DryRun', null),
};

const probe = (fn) => {
  try {
    return { value: fn() };
  } catch (err) {
    return { error: err.code || err.message };
  }
};
out.balance = probe(() => db.getBalance('u1'));
out.top = probe(() => db.top('cowoncy', 10, 0));
out.user = probe(() => db.getUser('u1').cowoncy);

if (storePath) fs.writeFileSync(storePath, JSON.stringify(data));
console.log(JSON.stringify(out));
`;

function runCase(mode, storePath = null) {
  const r = spawnSync(process.execPath, ['-e', script], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, CUR_MODE: mode, CUR_STORE: storePath || '' },
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    throw new Error(`case ${mode} failed (${r.status})\n${r.stdout}\n${r.stderr}`);
  }
  const line = r.stdout.trim().split(/\r?\n/).pop();
  return JSON.parse(line);
}

test('pre-merge boot: no bridge, 777 keeps reading the old source, no backups', () => {
  const out = runCase('pre-merge');
  eq(out.bridged, false, 'no bridge before the merge is applied');
  eq(out.pending, true);
  eq(out.balance.value, 500, '777my keeps the old (higher) SQLite balance: no visible drop');
  eq(
    out.top.value,
    [
      { id: 'u1', value: 500 },
      { id: 'u2', value: 50 },
    ],
    '777top ranks by the old source too',
  );
  eq(out.user.value, 500, 'getUser().cowoncy stays on the old source');
  eq(out.jsonU1, 100, 'the JSON wallet is not touched by a boot');
  eq(out.counts, { jsonBackups: 0, sqliteSnapshots: 0 }, 'a dry run takes no backups');
  eq(out.marker, null, 'nothing applied');
  assert(out.dry && out.dry.mode === 'dry-run', 'the report is written once');
  eq(out.dry.conflicts, 1);
});

test('a second boot does not rewrite the dry-run report', () => {
  const storePath = path.join(tmpDir, 'boot-twice-store.json');
  const first = runCase('boot-twice', storePath);
  assert(first.dry && first.dry.fingerprint, 'first boot writes the report');
  const second = runCase('boot-twice', storePath);
  eq(second.dry.at, first.dry.at, 'the report file is left alone on the next boot');
  eq(second.dry.fingerprint, first.dry.fingerprint);
  eq(second.counts, { jsonBackups: 0, sqliteSnapshots: 0 }, 'still no backups');
});

test('applied boot: the bridge arms immediately, reads the coins wallet, no backups', () => {
  const out = runCase('applied-boot');
  eq(out.ok, true);
  eq(out.bridged, true, 'an applied merge arms the bridge at boot');
  eq(out.balance.value, 500);
  eq(out.top.value, [{ id: 'u1', value: 500 }]);
  eq(out.counts, { jsonBackups: 0, sqliteSnapshots: 0 }, 'booting an applied merge takes no backups');
  eq(out.dry, null, 'no dry-run report is written once the merge is applied');
});

test('applied merge without a bridge: the stale SQLite column is refused, not returned', () => {
  const out = runCase('guild-unknown');
  eq(out.ok, false);
  eq(out.reason, 'guild_unknown');
  eq(out.bridged, false);
  eq(out.balance.error, 'ERR_WALLET_SOURCE_UNAVAILABLE', 'a read fails loudly instead of showing 9999');
  eq(out.top.error, 'ERR_WALLET_SOURCE_UNAVAILABLE', 'the leaderboard cannot fall back to the frozen column');
  eq(out.user.error, 'ERR_WALLET_SOURCE_UNAVAILABLE', 'getUser().cowoncy cannot leak the stale row');
});

test('explicit apply: backups first, max() never sum, changed users reported', () => {
  const out = runCase('apply');
  eq(out.ok, true);
  eq(out.bridged, true, 'the bridge is armed by the apply');
  eq(out.marker.applied, true);
  eq(out.marker.changed, 1);
  eq(out.marker.rule, 'max(json,sqlite) never sum');
  eq(out.counts, { jsonBackups: 1, sqliteSnapshots: 1 }, 'one JSON backup + one SQLite snapshot, on the apply only');
  eq(out.balances.u20, 500, 'max(100, 500)');
  eq(out.balances.u21, 999, 'a higher JSON balance is never summed');
  eq(out.top.value[0], { id: 'u21', value: 999 }, 'after the apply the leaderboard reads the merged wallet');
});

test('GLORY_APPLY_CURRENCY_MERGE_V2=1 still applies the merge (env fallback)', () => {
  const out = runCase('env-apply');
  eq(out.ok, true);
  eq(out.bridged, true);
  eq(out.marker.applied, true, 'the environment variable is the fallback path');
});

run('currency merge review tests');
