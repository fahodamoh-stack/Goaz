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
  quality TEXT,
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
  // Older databases predate the quality column; add it in place.
  const columns = db.prepare('PRAGMA table_info(guild_settings)').all();
  if (!columns.some((column) => column.name === 'quality')) {
    db.exec('ALTER TABLE guild_settings ADD COLUMN quality TEXT');
  }
  if (logger) logger.info('database ready', { file });
  return db;
}

module.exports = { openDatabase, SCHEMA };
