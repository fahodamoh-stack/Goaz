'use strict';

// 777-bot integration (runs inside Glory bot). Prefix is strictly "777".
const { createHash } = require('crypto');

let _handler = null;
let _loadError = null;
let _bridgeSet = false;
// The pre-merge report is read-only and runs once per process, so a boot can
// never rewrite the dry-run file on every message.
let _preMergeReported = false;

const MERGE_MARKER = 'meta.currencyMergedV2';
const MERGE_DRY_RUN_MARKER = 'meta.currencyMergedV2DryRun';
const MERGE_RULE = 'max(json,sqlite) never sum';

// ---------------------------------------------------------------------------
// Currency source ordering
//
// Chosen approach: reads stay on the OLD source (the legacy SQLite `cowoncy`
// column) until the merge is actually applied. The JSON wallet bridge is only
// installed after `meta.currencyMergedV2.applied` exists, so 777my/777top can
// never show a member a lower balance than the one they had before the merge.
// ---------------------------------------------------------------------------

function mergeMarker(app) {
  return app.store.getPath(MERGE_MARKER) || null;
}

function isMergeApplied(app) {
  const marker = mergeMarker(app);
  return Boolean(marker && marker.applied);
}

// Per-member picture of both stores. Never sums, never writes.
function buildMergeReport(app, db, guildId) {
  const rows = db.db.prepare('SELECT id, cowoncy FROM users WHERE cowoncy > 0').all();
  const report = [];
  for (const row of rows) {
    const uid = String(row.id);
    const sqlite = Math.max(0, Math.floor(Number(row.cowoncy) || 0));
    if (!uid || !sqlite) continue;
    const json = Math.max(0, Math.floor(Number(app.coins.balance(guildId, uid)) || 0));
    report.push({ userId: uid, sqlite, json, delta: sqlite - json });
  }
  return { report, conflicts: report.filter((r) => r.sqlite > r.json) };
}

function reportFingerprint(report, guildId) {
  const body = report.map((r) => `${r.userId}:${r.sqlite}:${r.json}`).join('|');
  return `${guildId}#${createHash('sha1').update(body).digest('hex')}`;
}

function configureBridge(app, opts = {}) {
  if (!app || !app.coins || !app.store) return { ok: false, reason: 'unavailable' };
  const db = require('./database/db');
  const gid = String(app.guildId || app.config?.guildId || '0');
  const apply = opts.apply === true || process.env.GLORY_APPLY_CURRENCY_MERGE_V2 === '1';

  // R1: never bind or write balances under guild 0. If the merge is already
  // applied the JSON wallet is authoritative, so seal the frozen SQLite column
  // here: a read must fail loudly instead of returning a stale balance.
  if (!gid || gid === '0') {
    if (isMergeApplied(app) && typeof db.sealLegacyWallet === 'function') db.sealLegacyWallet('guild_unknown');
    return { ok: false, reason: 'guild_unknown' };
  }

  if (_bridgeSet) return { ok: true, alreadyBridged: true };

  const applied = isMergeApplied(app);
  if (!applied && !apply) {
    // PRE-MERGE: no bridge, so every 777 read/write stays on the legacy store.
    const preview = _preMergeReported
      ? { ok: true, skipped: 'already_reported' }
      : migrateCurrencyV2(app, db, gid, { apply: false });
    _preMergeReported = true;
    return { ok: true, bridged: false, pending: true, dryRun: true, migration: preview };
  }

  const migration = applied
    ? { ok: true, skipped: 'already_applied', marker: mergeMarker(app) }
    : migrateCurrencyV2(app, db, gid, { apply: true });
  if (!migration.ok || migration.dryRun) {
    // Never half-switch: if the merge did not go through, keep the old source.
    return { ok: false, reason: 'merge_failed', migration };
  }

  try {
    // The merge is applied: freeze the legacy column, then arm the bridge.
    if (typeof db.sealLegacyWallet === 'function') db.sealLegacyWallet('merge_applied');
    if (typeof db.setCoinBridge !== 'function') return { ok: false, reason: 'no_bridge_api', migration };
    const guildId = () => String(app.guildId || app.config?.guildId || gid);

    db.setCoinBridge({
      getBalance(userId) {
        return app.coins.balance(guildId(), userId);
      },
      // Leaderboard from the JSON wallet (supports paging for 777top).
      leaderboard(limit = 10, offset = 0) {
        const raw = app.store.getPath(`coins.${guildId()}`, {}) || {};
        const rows = Object.entries(raw)
          .map(([userId, val]) => ({ userId, balance: Math.max(0, Math.floor(Number(val) || 0)) }))
          .filter((entry) => entry.balance > 0)
          .sort((a, b) => b.balance - a.balance || a.userId.localeCompare(b.userId));
        const start = Math.max(0, Math.floor(Number(offset) || 0));
        const size = Math.max(1, Math.floor(Number(limit) || 10));
        return rows.slice(start, start + size);
      },
      addCoins(userId, amount) {
        const amt = Math.floor(Number(amount) || 0);
        if (amt < 0) return app.coins.remove(guildId(), userId, Math.abs(amt)).balance;
        return app.coins.add(guildId(), userId, amt);
      },
      removeCoins(userId, amount) {
        const res = app.coins.remove(guildId(), userId, amount);
        return { taken: res.removed, balance: res.balance };
      },
      setCoins(userId, amount) {
        return app.coins.set(guildId(), userId, amount);
      },
      transferCoins(fromId, toId, amount) {
        const amt = Math.max(0, Math.floor(Number(amount) || 0));
        if (amt <= 0) return { ok: false, reason: 'invalid_amount' };
        const fromBal = app.coins.balance(guildId(), fromId);
        if (fromBal < amt) return { ok: false, reason: 'insufficient' };
        const taken = app.coins.remove(guildId(), fromId, amt);
        // Refund if the removal came up short; refund again if the credit fails.
        if (!taken || Number(taken.removed) < amt) {
          if (taken && taken.removed > 0) {
            try {
              app.coins.add(guildId(), fromId, taken.removed);
            } catch (_) {
              /* best effort */
            }
          }
          return { ok: false, reason: 'insufficient' };
        }
        try {
          app.coins.add(guildId(), toId, amt);
        } catch (err) {
          try {
            app.coins.add(guildId(), fromId, amt);
          } catch (_) {
            /* best effort */
          }
          throw err;
        }
        return {
          ok: true,
          fromBalance: app.coins.balance(guildId(), fromId),
          toBalance: app.coins.balance(guildId(), toId),
        };
      },
    });
    _bridgeSet = true;
    console.log('[777] coin bridge enabled (currency merge applied)');
    return { ok: true, bridged: true, migration };
  } catch (err) {
    console.warn('[777] coin bridge not set:', err && err.message ? err.message : err);
    return { ok: false, reason: 'error', error: String(err && err.message ? err.message : err), migration };
  }
}

// Read-only status for the owner command: what would change, nothing written.
function currencyMergeStatus(app) {
  if (!app || !app.coins || !app.store) return { ok: false, reason: 'unavailable' };
  const db = require('./database/db');
  const gid = String(app.guildId || app.config?.guildId || '0');
  if (!gid || gid === '0') return { ok: false, reason: 'guild_unknown' };
  const marker = mergeMarker(app);
  const { report, conflicts } = buildMergeReport(app, db, gid);
  return {
    ok: true,
    guildId: gid,
    applied: Boolean(marker && marker.applied),
    marker,
    bridged: _bridgeSet,
    total: report.length,
    conflicts: conflicts.length,
    raises: conflicts.slice(0, 10),
  };
}

// Explicit owner path: apply the merge, then arm the bridge.
function applyCurrencyMerge(app) {
  return configureBridge(app, { apply: true });
}

function migrateCurrencyV2(app, db, guildId, opts = {}) {
  const existing = mergeMarker(app);
  if (existing && existing.applied) return { ok: true, skipped: 'already_applied', marker: existing };

  const { report, conflicts } = buildMergeReport(app, db, guildId);

  if (opts.apply !== true) {
    // DRY RUN: a read-only report. No JSON backup and no forced SQLite
    // snapshot (nothing is mutated), and the report file is only rewritten
    // when the numbers it describes actually changed.
    const fingerprint = reportFingerprint(report, guildId);
    const previous = app.store.getPath(MERGE_DRY_RUN_MARKER);
    const reportWritten = !previous || previous.fingerprint !== fingerprint;
    const summary = {
      at: Date.now(),
      guildId,
      mode: 'dry-run',
      rule: MERGE_RULE,
      totalSqliteUsers: report.length,
      conflicts: conflicts.length,
      fingerprint,
    };
    if (reportWritten) {
      app.store.setPath(MERGE_DRY_RUN_MARKER, {
        ...summary,
        users: conflicts.map((r) => ({ userId: r.userId, sqlite: r.sqlite, json: r.json })),
      });
    }
    console.log(
      `[777] currency merge v2 DRY RUN (no changes, no backups). sqliteUsers=${report.length} conflicts(sqlite>json)=${conflicts.length} reportWritten=${reportWritten}`,
    );
    return { ok: true, dryRun: true, summary, conflicts, reportWritten };
  }

  // APPLY (explicit only): backups first, then max(json, sqlite) — never sum.
  const backups = {};
  try {
    if (typeof app.store.backupNow === 'function') backups.json = app.store.backupNow('pre-currency-merge-v2');
  } catch (e) {
    backups.jsonError = String(e && e.message ? e.message : e);
  }
  try {
    if (typeof db.snapshotSqlite === 'function') backups.sqlite = db.snapshotSqlite(true);
  } catch (e) {
    backups.sqliteError = String(e && e.message ? e.message : e);
  }

  const changedUsers = [];
  for (const r of report) {
    const target = Math.max(r.json, r.sqlite);
    if (target !== r.json) {
      app.coins.set(guildId, r.userId, target);
      changedUsers.push({ userId: r.userId, from: r.json, to: target });
    }
  }
  const marker = {
    at: Date.now(),
    guildId,
    mode: 'apply',
    applied: true,
    rule: MERGE_RULE,
    totalSqliteUsers: report.length,
    conflicts: conflicts.length,
    changed: changedUsers.length,
    backups,
    snapshot: report,
  };
  app.store.setPath(MERGE_MARKER, marker);
  console.log(`[777] currency merge v2 APPLIED (max). users=${report.length} changed=${changedUsers.length}`);
  return { ok: true, applied: true, summary: marker, conflicts, changedUsers };
}

function getHandler() {
  if (_handler) return _handler;
  if (_loadError) return null;
  try {
    const { loadCommands, handleMessage: handle777 } = require('./utils/handler');
    const fakeClient = { commands: null };
    loadCommands(fakeClient);
    _handler = { handle777, commands: fakeClient.commands };
    console.log('[777] module loaded');
    return _handler;
  } catch (err) {
    _loadError = err;
    console.error('[777] module disabled (failed to load):', err && err.message ? err.message : err);
    return null;
  }
}

async function handleMessage(message, app) {
  try {
    if (!message?.content) return false;
    // fast path: ignore anything not starting with 777 (do not even open the
    // SQLite database / start its backup timer for ordinary chat messages)
    if (!String(message.content).trim().toLowerCase().startsWith('777')) return false;
    configureBridge(app);
    const h = getHandler();
    if (!h) return false;
    const client = message.client || app?.client || {};
    const target = Object.assign(Object.create(client || {}), client, { commands: h.commands });
    return await h.handle777(message, target);
  } catch (err) {
    console.error('[777] handleMessage error:', err);
    return false;
  }
}

function shutdown() {
  if (!_handler) return false;
  try {
    const db = require('./database/db');
    return typeof db.closeDatabase === 'function' ? db.closeDatabase('shutdown') : false;
  } catch (_) {
    return false;
  }
}

module.exports = {
  handleMessage,
  ensureInit: getHandler,
  shutdown,
  configureBridge,
  currencyMergeStatus,
  applyCurrencyMerge,
  migrateCurrencyV2,
  MERGE_MARKER,
  MERGE_DRY_RUN_MARKER,
  _resetForTests() {
    _bridgeSet = false;
    _preMergeReported = false;
  },
};
