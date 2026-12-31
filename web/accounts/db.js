'use strict';

// The site's own database: one row per customer account, in SQLite (Node's
// built-in node:sqlite, so the host installs nothing). The bot's settings stay
// where they are; this file only holds who signed up, which server they run and
// what plan they are on.
//
// Nothing here is shared with the bot's JSON store. A licence activation the
// site accepts is written to `licence_activations` as a request, and the bot
// applies it to its own store (src/licensing/pending.js), so the web process
// never writes the file the running bot owns.

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL DEFAULT '',
  guild_id TEXT,
  plan TEXT NOT NULL DEFAULT 'free',
  licence_key TEXT,
  plan_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS licence_activations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  discord_id TEXT NOT NULL,
  guild_id TEXT,
  licence_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  reason TEXT,
  requested_at INTEGER NOT NULL,
  applied_at INTEGER
);
CREATE INDEX IF NOT EXISTS licence_activations_status ON licence_activations(status);
CREATE TABLE IF NOT EXISTS account_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
`;

/**
 * Opens (and creates) the accounts database.
 * @param {string} filePath
 * @returns {import('node:sqlite').DatabaseSync}
 */
function openDatabase(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

module.exports = { openDatabase, SCHEMA };
