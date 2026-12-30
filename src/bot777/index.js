'use strict';

// 777-bot integration (runs inside Glory bot). Prefix is strictly "777".
let _handler = null;
let _loadError = null;
let _bridgeSet = false;

function configureBridge(app, opts = {}) {
  if (!app || !app.coins || !app.store) return { ok: false, reason: 'unavailable' };
  if (_bridgeSet) {
    // Allow an explicit, idempotent migration apply after a dry-run/bridge.
    if (opts && opts.apply === true) {
      try {
        const db = require('./database/db');
        const gid = String(app.guildId || app.config?.guildId || '0');
        if (!gid || gid === '0') return { ok: false, reason: 'guild_unknown' };
        return { ok: true, alreadyBridged: true, migration: migrateCurrencyV2(app, db, gid, opts) };
      } catch (err) {
        return { ok: false, reason: 'error', error: String(err && err.message ? err.message : err) };
      }
    }
    return { ok: true, alreadyBridged: true };
  }
  const gid = String(app.guildId || app.config?.guildId || '0');
  // R1: never bind or write balances under guild 0. The lazy handleMessage
  // call may happen before guild discovery; skip and let ready() retry.
  if (!gid || gid === '0') return { ok: false, reason: 'guild_unknown' };
  try {
    const db = require('./database/db');
    if (typeof db.setCoinBridge !== 'function') return { ok: false, reason: 'no_bridge_api' };
    const guildId = () => String(app.guildId || app.config?.guildId || gid);

    // R1 migration (currencyMergedV2): JSON wallet is the only source of truth.
    // Backups FIRST, then (by default) a DRY RUN report. We never sum balances.
    // If the old migrated777CoinsToMain marker exists we default to dry run and
    // change nothing (owner must confirm merge rule). If it does NOT exist we
    // also do not run the old "import when main balance is empty" behavior.
    let migration = null;
    try {
      migration = migrateCurrencyV2(app, db, guildId(), opts);
    } catch (mErr) {
      console.warn('[777] currency migration skipped:', mErr && mErr.message ? mErr.message : mErr);
      migration = { ok: false, reason: 'error', error: String(mErr && mErr.message ? mErr.message : mErr) };
    }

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
    console.log('[777] coin bridge enabled');
    return { ok: true, migration };
  } catch (err) {
    console.warn('[777] coin bridge not set:', err && err.message ? err.message : err);
    return { ok: false, reason: 'error', error: String(err && err.message ? err.message : err) };
  }
}

function migrateCurrencyV2(app, db, guildId, opts = {}) {
  const markerV2 = 'meta.currencyMergedV2';
  const oldMarker = 'meta.migrated777CoinsToMain';
  const existing = app.store.getPath(markerV2);
  if (existing && existing.applied) return { ok: true, skipped: 'already_applied', marker: existing };

  const rows = db.db.prepare('SELECT id, cowoncy FROM users WHERE cowoncy > 0').all();
  const report = [];
  for (const row of rows) {
    const uid = String(row.id);
    const sqlite = Math.max(0, Math.floor(Number(row.cowoncy) || 0));
    if (!uid || !sqlite) continue;
    const json = Math.max(0, Math.floor(Number(app.coins.balance(guildId, uid)) || 0));
    report.push({ userId: uid, sqlite, json, delta: sqlite - json });
  }
  const conflicts = report.filter((r) => r.sqlite > r.json);

  // Default is DRY RUN when the old marker exists (owner must confirm rule).
  // Also dry-run when not applied explicitly, because the merge rule (max vs
  // other) is an owner decision and we must never sum / never guess.
  const forceApply = opts.apply === true || process.env.GLORY_APPLY_CURRENCY_MERGE_V2 === '1';
  const oldMarkerSet = Boolean(app.store.getPath(oldMarker));
  const shouldApply = forceApply && !oldMarkerSet ? true : forceApply && oldMarkerSet ? true : false;
  // Note: even with forceApply we only apply when explicitly requested; the
  // owner decision for the rule is "max, never sum" per spec proposal.
  const mode = shouldApply ? 'apply' : 'dry-run';

  // Backups BEFORE any mutation (both stores).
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

  const summary = {
    at: Date.now(),
    guildId,
    mode,
    oldMarkerSet,
    totalSqliteUsers: report.length,
    conflicts: conflicts.length,
    backups,
    rule: 'max(json,sqlite) never sum',
  };

  if (mode === 'dry-run') {
    // Persist the dry-run report (no balance changes). This is idempotent and
    // does NOT block a later explicit apply (markerV2.applied stays false).
    app.store.setPath('meta.currencyMergedV2DryRun', {
      ...summary,
      users: conflicts.map((r) => ({ userId: r.userId, sqlite: r.sqlite, json: r.json })),
    });
    console.log(
      `[777] currency merge v2 DRY RUN (no changes). sqliteUsers=${report.length} conflicts(sqlite>json)=${conflicts.length} oldMarker=${oldMarkerSet}`,
    );
    for (const r of conflicts) {
      console.log(`[777] merge-dry-run user=${r.userId} sqlite=${r.sqlite} json=${r.json}`);
    }
    return { ok: true, dryRun: true, summary, conflicts };
  }

  // APPLY (explicit only): max(json, sqlite), never sum. Idempotent.
  let changed = 0;
  for (const r of report) {
    const target = Math.max(r.json, r.sqlite);
    if (target !== r.json) {
      app.coins.set(guildId, r.userId, target);
      changed += 1;
    }
  }
  const marker = { ...summary, applied: true, changed, users: report.length };
  app.store.setPath(markerV2, marker);
  console.log(`[777] currency merge v2 APPLIED (max). users=${report.length} changed=${changed}`);
  return { ok: true, applied: true, summary: marker, conflicts };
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

module.exports = { handleMessage, ensureInit: getHandler, shutdown, configureBridge };
