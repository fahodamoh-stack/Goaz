'use strict';

// 777-bot integration (runs inside Glory bot). Prefix is strictly "777".
let _handler = null;
let _loadError = null;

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
    // fast path: ignore anything not starting with 777
    if (!String(message.content).trim().toLowerCase().startsWith('777')) return false;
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

module.exports = { handleMessage, ensureInit: getHandler, shutdown };
