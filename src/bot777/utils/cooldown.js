'use strict';

const { GLOBAL_COOLDOWN_MS } = require('../config');

const globalMap = new Map(); // userId -> timestamp
const commandMap = new Map(); // `${userId}:${command}` -> timestamp

function checkGlobal(userId) {
  const now = Date.now();
  const last = globalMap.get(userId) || 0;
  const remaining = GLOBAL_COOLDOWN_MS - (now - last);
  if (remaining > 0) return { ok: false, remainingMs: remaining };
  return { ok: true, remainingMs: 0 };
}

function setGlobal(userId) {
  globalMap.set(userId, Date.now());
}

function checkCommand(userId, commandName, cooldownMs) {
  if (!cooldownMs) return { ok: true, remainingMs: 0 };
  const key = `${userId}:${commandName}`;
  const now = Date.now();
  const last = commandMap.get(key) || 0;
  const remaining = cooldownMs - (now - last);
  if (remaining > 0) return { ok: false, remainingMs: remaining };
  return { ok: true, remainingMs: 0 };
}

function setCommand(userId, commandName) {
  const key = `${userId}:${commandName}`;
  commandMap.set(key, Date.now());
}

function remainingSeconds(ms) {
  return Math.max(1, Math.ceil(ms / 1000));
}

module.exports = { checkGlobal, setGlobal, checkCommand, setCommand, remainingSeconds };
