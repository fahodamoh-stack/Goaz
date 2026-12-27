'use strict';

const { GLOBAL_COOLDOWN_MS } = require('../config');

const globalMap = new Map(); // userId -> timestamp
const commandMap = new Map(); // `${userId}:${command}` -> { at, ttl }
const MAX_ENTRIES = 5000;
const MAX_COMMAND_TTL_MS = 24 * 60 * 60 * 1000;

function sweep(now = Date.now()) {
  for (const [userId, at] of globalMap) {
    if (now - at > GLOBAL_COOLDOWN_MS) globalMap.delete(userId);
  }
  for (const [key, entry] of commandMap) {
    if (now - entry.at > Math.max(entry.ttl || 0, 1)) commandMap.delete(key);
  }
}

function checkGlobal(userId) {
  const now = Date.now();
  const last = globalMap.get(userId) || 0;
  const remaining = GLOBAL_COOLDOWN_MS - (now - last);
  if (remaining > 0) return { ok: false, remainingMs: remaining };
  return { ok: true, remainingMs: 0 };
}

function setGlobal(userId) {
  globalMap.set(userId, Date.now());
  if (globalMap.size > MAX_ENTRIES) sweep();
}

function checkCommand(userId, commandName, cooldownMs) {
  if (!cooldownMs) return { ok: true, remainingMs: 0 };
  const key = `${userId}:${commandName}`;
  const now = Date.now();
  const entry = commandMap.get(key);
  const last = entry ? entry.at : 0;
  const remaining = cooldownMs - (now - last);
  if (remaining > 0) return { ok: false, remainingMs: remaining };
  return { ok: true, remainingMs: 0 };
}

function setCommand(userId, commandName, cooldownMs = 0) {
  const key = `${userId}:${commandName}`;
  commandMap.set(key, { at: Date.now(), ttl: Math.min(MAX_COMMAND_TTL_MS, Math.max(1, Number(cooldownMs) || 0)) });
  if (commandMap.size > MAX_ENTRIES) sweep();
}

function remainingSeconds(ms) {
  return Math.max(1, Math.ceil(ms / 1000));
}

module.exports = { checkGlobal, setGlobal, checkCommand, setCommand, remainingSeconds, sweep };
