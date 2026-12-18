'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS guild_settings (
  guild_id TEXT PRIMARY KEY,
  volume INTEGER,
  loop_mode TEXT,
  panel_channel_id TEXT,
  panel_message_id TEXT,
  auto_leave INTEGER,
  dj_role_id TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guild_settings_updated ON guild_settings (updated_at);
`;

function openDatabase({ file, logger }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.exec(SCHEMA);
  if (logger) logger.info('database ready', { file });
  return db;
}

module.exports = { openDatabase, SCHEMA };
