'use strict';

// 777-bot integration (runs inside Glory bot). Prefix is strictly "777".
let _handler = null;
let _loadError = null;
let _bridgeSet = false;

function configureBridge(app) {
  if (_bridgeSet || !app || !app.coins || !app.store) return;
  try {
    const db = require('./database/db');
    if (typeof db.setCoinBridge !== 'function') return;
    const guildId = () => app.guildId || app.config?.guildId || '0';
    db.setCoinBridge({
      getBalance(userId) {
        return app.coins.balance(guildId(), userId);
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
    // One-time migration: import existing 777 cowoncy into main wallet when main balance is missing.
    try {
      const marker = 'meta.migrated777CoinsToMain';
      if (!app.store.getPath(marker)) {
        const rows = db.db.prepare('SELECT id, cowoncy FROM users WHERE cowoncy > 0').all();
        for (const row of rows) {
          const uid = String(row.id);
          const amount = Math.max(0, Math.floor(Number(row.cowoncy) || 0));
          if (!uid || !amount) continue;
          const current = app.coins.balance(guildId(), uid);
          if (current <= 0) app.coins.set(guildId(), uid, amount);
        }
        app.store.setPath(marker, { at: Date.now(), users: rows.length });
        console.log('[777] coin bridge enabled (migrated existing 777 balances where main balance was empty)');
      } else {
        console.log('[777] coin bridge enabled');
      }
    } catch (mErr) {
      console.warn('[777] coin migration skipped:', mErr && mErr.message ? mErr.message : mErr);
    }
    _bridgeSet = true;
  } catch (err) {
    console.warn('[777] coin bridge not set:', err && err.message ? err.message : err);
  }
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
