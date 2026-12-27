'use strict';

// Rotating data-file backups. Used by the JSON store, the 777 SQLite database
// and the /rst /rec pre-action safety snapshots. Never secrets by itself; the
// files it copies do contain bot data and stay inside data/ (gitignored).
//
// Restores are verified before the live file is touched:
// - JSON backups must parse to a plain object,
// - SQLite backups must carry the SQLite header and pass PRAGMA integrity_check
//   when a SQLite driver is available,
// - unknown binary backups must exist and be non-empty.
// The live file is kept as a `<file>.corrupt-<ts>` safety copy, and the
// restore itself is written to a temp file, fsynced, then renamed into place.

const fs = require('fs');
const path = require('path');

const DEFAULT_KEEP = 10;
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');
const MIN_SQLITE_BYTES = 100;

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
    files = fs
      .readdirSync(dir)
      .filter((f) => (label ? f.startsWith(prefix) : f.startsWith(prefix) && !/\.(?:pre-|manual-)/.test(f)));
  } catch (_) {
    return 0;
  }
  // Sort newest-first by mtime, then name, and delete anything past `keep`.
  const sorted = files
    .map((f) => {
      const full = path.join(dir, f);
      let mtime = 0;
      try {
        mtime = fs.statSync(full).mtimeMs;
      } catch (_) {
        /* ignore */
      }
      return { f, full, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime || b.f.localeCompare(a.f));
  let removed = 0;
  for (const item of sorted.slice(Math.max(0, keep))) {
    try {
      fs.unlinkSync(item.full);
      removed += 1;
    } catch (_) {
      /* best effort */
    }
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

function fsyncBestEffort(fd) {
  try {
    fs.fsyncSync(fd);
  } catch (_) {
    /* unsupported on some filesystems */
  }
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
      try {
        mtime = fs.statSync(full).mtimeMs;
      } catch (_) {
        /* ignore */
      }
      return { file: full, name: f, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name));
}

function detectBackupType(filePath) {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.json') || lower.includes('.json.')) return 'json';
  if (
    lower.endsWith('.db') ||
    lower.includes('.db.') ||
    lower.endsWith('.sqlite') ||
    lower.includes('.sqlite.') ||
    lower.endsWith('.sqlite3') ||
    lower.includes('.sqlite3.')
  )
    return 'sqlite';
  return 'binary';
}

function verifyJsonBackupFile(backupPath) {
  try {
    const raw = fs.readFileSync(backupPath, 'utf8');
    if (!raw.trim()) return { ok: false, error: 'empty backup' };
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'root is not a JSON object' };
    }
    return { ok: true, data: parsed };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Runs PRAGMA integrity_check against a read-only handle when a SQLite driver
// is available. Returns { ok: true, skipped?: true } when no driver exists.
function sqliteIntegrityCheck(backupPath) {
  let open = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    open = (p) => new DatabaseSync(p, { readOnly: true });
  } catch (_) {
    try {
      const Better = require('better-sqlite3');
      open = (p) => new Better(p, { readonly: true, fileMustExist: true });
    } catch (_) {
      /* no driver available */
    }
  }
  if (!open) return { ok: true, skipped: true };
  let db = null;
  try {
    db = open(backupPath);
    const rows = db.prepare('PRAGMA integrity_check').all();
    if (!Array.isArray(rows) || !rows.length) return { ok: false, error: 'integrity_check returned no rows' };
    for (const row of rows) {
      const value = row && (row.integrity_check !== undefined ? row.integrity_check : Object.values(row)[0]);
      if (String(value).toLowerCase() !== 'ok') return { ok: false, error: `integrity_check failed: ${value}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `integrity_check failed: ${err && err.message ? err.message : err}` };
  } finally {
    if (db) {
      try {
        db.close();
      } catch (_) {
        /* ignore */
      }
    }
  }
}

function verifySqliteBackupFile(backupPath) {
  let fd;
  try {
    const stat = fs.statSync(backupPath);
    if (!stat.isFile() || stat.size < MIN_SQLITE_BYTES)
      return { ok: false, error: 'file too small to be a SQLite database' };
    const header = Buffer.alloc(16);
    fd = fs.openSync(backupPath, 'r');
    const read = fs.readSync(fd, header, 0, 16, 0);
    if (read < 16 || !header.equals(SQLITE_HEADER)) return { ok: false, error: 'missing SQLite header' };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch (_) {
        /* ignore */
      }
    }
  }
  return sqliteIntegrityCheck(backupPath);
}

// Verifies a backup file before it is allowed to overwrite live data.
// `type` is 'auto' (detect from the file name), 'json', 'sqlite' or 'binary'.
function verifyBackupFile(backupPath, { type = 'auto' } = {}) {
  if (!backupPath || !fs.existsSync(backupPath)) return { ok: false, error: 'backup not found' };
  let kind = type;
  if (kind === 'auto') kind = detectBackupType(backupPath);
  if (kind === 'json') return verifyJsonBackupFile(backupPath);
  if (kind === 'sqlite') return verifySqliteBackupFile(backupPath);
  try {
    const stat = fs.statSync(backupPath);
    if (!stat.isFile() || stat.size <= 0) return { ok: false, error: 'empty backup' };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function atomicCopy(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.${Date.now()}.restore.tmp`;
  let fd;
  try {
    fs.copyFileSync(src, tmp);
    fd = fs.openSync(tmp, 'r+');
    fsyncBestEffort(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, dest);
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch (_) {
        /* ignore */
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch (_) {
      /* ignore */
    }
    throw err;
  }
  // Best-effort directory fsync so the rename is durable on POSIX hosts.
  try {
    const dfd = fs.openSync(path.dirname(dest), 'r');
    fsyncBestEffort(dfd);
    fs.closeSync(dfd);
  } catch (_) {
    /* not supported (e.g. Windows) */
  }
}

function saveSafetyCopy(filePath) {
  let dest = `${filePath}.corrupt-${Date.now()}`;
  if (fs.existsSync(dest)) dest = uniquePath(path.dirname(filePath), path.basename(dest));
  fs.copyFileSync(filePath, dest);
  return dest;
}

// Restores a specific backup over the live file. The backup is verified first;
// the current live file is kept as a `.corrupt-<ts>` copy when `saveCurrent`
// is on (the default). Throws without touching the live file if verification
// fails.
function restoreFileBackup(filePath, backupPath, { saveCurrent = true, type = 'auto' } = {}) {
  if (!backupPath || !fs.existsSync(backupPath)) throw new Error(`backup not found: ${backupPath}`);
  if (path.resolve(backupPath) === path.resolve(filePath)) throw new Error('backup path points at the live file');
  const check = verifyBackupFile(backupPath, { type });
  if (!check.ok) {
    throw new Error(`backup verification failed (${path.basename(backupPath)}): ${check.error || 'invalid backup'}`);
  }
  if (saveCurrent && fs.existsSync(filePath)) {
    try {
      saveSafetyCopy(filePath);
    } catch (_) {
      /* safety copy is best effort */
    }
  }
  atomicCopy(backupPath, filePath);
  return filePath;
}

function latestValidJsonBackup(filePath, { label = '', dir } = {}) {
  for (const b of listBackups(filePath, { label, dir })) {
    if (verifyJsonBackupFile(b.file).ok) return b.file;
  }
  return null;
}

// Restores the newest backup that passes verification (skips corrupt/truncated
// newer copies instead of overwriting live data with them). Returns null when
// no valid backup exists.
function restoreLatestBackup(filePath, opts = {}) {
  const { label = '', dir, type = 'auto' } = opts;
  for (const b of listBackups(filePath, { label, dir })) {
    if (!verifyBackupFile(b.file, { type }).ok) continue;
    return restoreFileBackup(filePath, b.file, { ...opts, type });
  }
  return null;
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
    } catch (_) {
      /* no marker yet */
    }
  }
  fs.mkdirSync(targetDir, { recursive: true });
  const dest = uniquePath(targetDir, backupName(dbPath, label));
  let done;
  try {
    const safeDest = String(dest);
    if (safeDest.includes('\0') || /[\r\n]/.test(safeDest)) throw new Error('unsafe backup path');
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
    } catch (_) {
      /* best effort */
    }
    fs.copyFileSync(dbPath, dest);
  }
  pruneBackups(targetDir, dbPath, label, keep);
  try {
    fs.writeFileSync(marker, String(now), 'utf8');
  } catch (_) {
    /* ignore */
  }
  return dest;
}

// Restores a SQLite file backup and removes stale WAL/SHM sidecars so the
// restored database opens cleanly. The backup is verified first (header +
// PRAGMA integrity_check when a driver is available). The caller must close
// any open DB first.
function restoreSqliteBackup(dbPath, backupPath) {
  if (!backupPath || !fs.existsSync(backupPath)) throw new Error(`backup not found: ${backupPath}`);
  const check = verifySqliteBackupFile(backupPath);
  if (!check.ok) {
    throw new Error(
      `sqlite backup verification failed (${path.basename(backupPath)}): ${check.error || 'invalid database'}`,
    );
  }
  restoreFileBackup(dbPath, backupPath, { saveCurrent: true, type: 'sqlite' });
  for (const suffix of ['-wal', '-shm']) {
    try {
      fs.unlinkSync(dbPath + suffix);
    } catch (_) {
      /* may not exist */
    }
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
  detectBackupType,
  verifyJsonBackupFile,
  verifySqliteBackupFile,
  verifyBackupFile,
  restoreFileBackup,
  latestValidJsonBackup,
  restoreLatestBackup,
  backupSqlite,
  restoreSqliteBackup,
};
