'use strict';

// Rotating data-file backups. Used by the JSON store, the 777 SQLite database
// and the /rst /rec pre-action safety snapshots. Never secrets by itself; the
// files it copies do contain bot data and stay inside data/ (gitignored).

const fs = require('fs');
const path = require('path');

const DEFAULT_KEEP = 10;

function backupDirFor(filePath, dir) {
  return dir || path.join(path.dirname(filePath), 'backups');
}

function stamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

function backupName(filePath, label, date = new Date()) {
  const base = path.basename(filePath);
  const mid = label ? `${label}-` : '';
  return `${base}.${mid}${stamp(date)}.bak`;
}

function pruneBackups(dir, filePath, label, keep) {
  const base = path.basename(filePath);
  const prefix = label ? `${base}.${label}-` : `${base}.`;
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => (label ? f.startsWith(prefix) : f.startsWith(prefix) && !/\.(?:pre-|manual-)/.test(f)));
  } catch (_) {
    return 0;
  }
  // Sort newest-first by mtime, then name, and delete anything past `keep`.
  const sorted = files
    .map((f) => {
      const full = path.join(dir, f);
      let mtime = 0;
      try { mtime = fs.statSync(full).mtimeMs; } catch (_) { /* ignore */ }
      return { f, full, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime || b.f.localeCompare(a.f));
  let removed = 0;
  for (const item of sorted.slice(Math.max(0, keep))) {
    try {
      fs.unlinkSync(item.full);
      removed += 1;
    } catch (_) { /* best effort */ }
  }
  return removed;
}

function uniquePath(dir, name) {
  let dest = path.join(dir, name);
  let n = 1;
  while (fs.existsSync(dest)) {
    const ext = path.extname(name);
    dest = path.join(dir, `${name.slice(0, -ext.length)}-${n}${ext}`);
    n += 1;
  }
  return dest;
}

// Copies a single file into <dir>/<basename>.<[label-]timestamp>.bak and rotates.
function createFileBackup(filePath, { label = '', keep = DEFAULT_KEEP, dir } = {}) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const targetDir = backupDirFor(filePath, dir);
  fs.mkdirSync(targetDir, { recursive: true });
  const dest = uniquePath(targetDir, backupName(filePath, label));
  fs.copyFileSync(filePath, dest);
  pruneBackups(targetDir, filePath, label, keep);
  return dest;
}

function listBackups(filePath, { label = '', dir } = {}) {
  const targetDir = backupDirFor(filePath, dir);
  const base = path.basename(filePath);
  let files;
  try {
    files = fs.readdirSync(targetDir);
  } catch (_) {
    return [];
  }
  return files
    .filter((f) => f.startsWith(`${base}.`) && f.endsWith('.bak') && (label ? f.startsWith(`${base}.${label}-`) : true))
    .map((f) => {
      const full = path.join(targetDir, f);
      let mtime = 0;
      try { mtime = fs.statSync(full).mtimeMs; } catch (_) { /* ignore */ }
      return { file: full, name: f, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name));
}

function atomicCopy(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.restore.tmp`;
  fs.copyFileSync(src, tmp);
  fs.renameSync(tmp, dest);
}

// Restores a specific backup over the live file. The current live file is kept
// as a `.corrupt-<ts>` copy when `saveCurrent` is on (the default).
function restoreFileBackup(filePath, backupPath, { saveCurrent = true } = {}) {
  if (!fs.existsSync(backupPath)) throw new Error(`backup not found: ${backupPath}`);
  if (saveCurrent && fs.existsSync(filePath)) {
    try { fs.copyFileSync(filePath, `${filePath}.corrupt-${Date.now()}`); } catch (_) { /* ignore */ }
  }
  atomicCopy(backupPath, filePath);
  return filePath;
}

function latestValidJsonBackup(filePath, { label = '', dir } = {}) {
  for (const b of listBackups(filePath, { label, dir })) {
    try {
      const parsed = JSON.parse(fs.readFileSync(b.file, 'utf8'));
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return b.file;
    } catch (_) { /* try older backup */ }
  }
  return null;
}

function restoreLatestBackup(filePath, opts = {}) {
  const latest = listBackups(filePath, opts)[0];
  if (!latest) return null;
  return restoreFileBackup(filePath, latest.file, opts);
}

// Consistent SQLite snapshot. Prefers VACUUM INTO (safe while WAL is active)
// and falls back to a checkpoint + file copy. The database stays open.
function backupSqlite(db, dbPath, { label = '', keep = DEFAULT_KEEP, dir, minIntervalMs = 0 } = {}) {
  if (!db || !dbPath || !fs.existsSync(dbPath)) return null;
  const targetDir = backupDirFor(dbPath, dir);
  const marker = path.join(targetDir, `.last-${label || 'sqlite'}-${path.basename(dbPath)}`);
  const now = Date.now();
  if (minIntervalMs > 0) {
    try {
      if (now - Number(fs.readFileSync(marker, 'utf8')) < minIntervalMs) return null;
    } catch (_) { /* no marker yet */ }
  }
  fs.mkdirSync(targetDir, { recursive: true });
  const dest = uniquePath(targetDir, backupName(dbPath, label));
  let done = false;
  try {
    const safeDest = String(dest);
    if (/[\x00\r\n]/.test(safeDest)) throw new Error('unsafe backup path');
    const escaped = safeDest.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
    done = fs.existsSync(dest);
  } catch (_) {
    done = false;
  }
  if (!done) {
    try {
      if (typeof db.pragma === 'function') db.pragma('wal_checkpoint(TRUNCATE)');
      else db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch (_) { /* best effort */ }
    fs.copyFileSync(dbPath, dest);
  }
  pruneBackups(targetDir, dbPath, label, keep);
  try { fs.writeFileSync(marker, String(now), 'utf8'); } catch (_) { /* ignore */ }
  return dest;
}

// Restores a SQLite file backup and removes stale WAL/SHM sidecars so the
// restored database opens cleanly. The caller must close any open DB first.
function restoreSqliteBackup(dbPath, backupPath) {
  restoreFileBackup(dbPath, backupPath, { saveCurrent: true });
  for (const suffix of ['-wal', '-shm']) {
    try { fs.unlinkSync(dbPath + suffix); } catch (_) { /* may not exist */ }
  }
  return dbPath;
}

module.exports = {
  DEFAULT_KEEP,
  backupDirFor,
  backupName,
  pruneBackups,
  createFileBackup,
  listBackups,
  restoreFileBackup,
  latestValidJsonBackup,
  restoreLatestBackup,
  backupSqlite,
  restoreSqliteBackup,
};
