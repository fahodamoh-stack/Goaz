'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { cleanTmpDir } = require('../musicbot/ensureYtDlp');

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function safeStat(p) {
  try {
    return fs.statSync(p);
  } catch (_) {
    return null;
  }
}

function rmrf(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
    return true;
  } catch (_) {
    return false;
  }
}

function listFiles(dir) {
  try {
    return fs
      .readdirSync(dir)
      .map((name) => {
        const full = path.join(dir, name);
        const st = safeStat(full);
        return st ? { name, full, stat: st } : null;
      })
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

function dirSizeBytes(dir) {
  let total = 0;
  for (const entry of listFiles(dir)) {
    if (entry.stat.isDirectory()) total += dirSizeBytes(entry.full);
    else total += entry.stat.size || 0;
  }
  return total;
}

function cleanupStaging(dataDir, { maxAgeMs = DAY_MS, now = Date.now() } = {}) {
  let removed = 0;
  for (const entry of listFiles(dataDir)) {
    if (!entry.name.startsWith('.update-staging-')) continue;
    if (now - (entry.stat.mtimeMs || 0) < maxAgeMs) continue;
    if (rmrf(entry.full)) removed += 1;
  }
  return removed;
}

function cleanupTempFiles(dataDir, { maxAgeMs = DAY_MS, now = Date.now() } = {}) {
  let removed = 0;
  for (const entry of listFiles(dataDir)) {
    if (entry.stat.isDirectory()) continue;
    if (!entry.name.includes('.tmp')) continue;
    if (now - (entry.stat.mtimeMs || 0) < maxAgeMs) continue;
    try {
      fs.unlinkSync(entry.full);
      removed += 1;
    } catch (_) {
      /* ignore */
    }
  }
  return removed;
}

function cleanupOldFiles(dir, { maxAgeMs = 6 * 60 * 60 * 1000, now = Date.now(), match = null } = {}) {
  let removed = 0;
  for (const entry of listFiles(dir)) {
    if (entry.stat.isDirectory()) continue;
    if (typeof match === 'function' && !match(entry.name, entry)) continue;
    if (now - (entry.stat.mtimeMs || 0) < maxAgeMs) continue;
    try {
      fs.unlinkSync(entry.full);
      removed += 1;
    } catch (_) {
      /* ignore */
    }
  }
  return removed;
}

function cleanupDataTmp(dataDir, { maxAgeMs = 6 * HOUR_MS, now = Date.now() } = {}) {
  const tmpDir = path.join(dataDir, 'tmp');
  if (!fs.existsSync(tmpDir)) return 0;
  let removed = 0;
  for (const entry of listFiles(tmpDir)) {
    if (now - (entry.stat.mtimeMs || 0) < maxAgeMs) continue;
    // yt-dlp creates directories (_MEIxxxx / ytdlp-xxxxxx), not just files.
    if (entry.stat.isDirectory()) {
      if (rmrf(entry.full)) removed += 1;
      continue;
    }
    try {
      fs.unlinkSync(entry.full);
      removed += 1;
    } catch (_) {
      /* ignore */
    }
  }
  return removed;
}

// Bounded corrupt-safety copies (<file>.corrupt-<ts>) in the data root.
function cleanupCorruptCopies(dataDir, { keepPerFile = 2 } = {}) {
  const groups = new Map();
  for (const entry of listFiles(dataDir)) {
    if (!entry.stat.isFile()) continue;
    const m = entry.name.match(/^(.*)\.corrupt-\d+/);
    if (!m) continue;
    const list = groups.get(m[1]) || [];
    list.push(entry);
    groups.set(m[1], list);
  }
  let removed = 0;
  for (const list of groups.values()) {
    list.sort((a, b) => (b.stat.mtimeMs || 0) - (a.stat.mtimeMs || 0) || b.name.localeCompare(a.name));
    for (const entry of list.slice(Math.max(0, keepPerFile))) {
      try {
        fs.unlinkSync(entry.full);
        removed += 1;
      } catch (_) {
        /* ignore */
      }
    }
  }
  return removed;
}

// The rollback copy is only needed while an update boot is pending; once the
// bot logged in (or rolled back) it is dead weight on a small disk.
function cleanupRollback(dataDir, { maxAgeMs = DAY_MS, now = Date.now() } = {}) {
  if (fs.existsSync(path.join(dataDir, '.update-pending.json'))) return 0;
  const rollbackDir = path.join(dataDir, '.update-rollback');
  const st = safeStat(rollbackDir);
  if (!st || !st.isDirectory()) return 0;
  if (now - (st.mtimeMs || 0) < maxAgeMs) return 0;
  return rmrf(rollbackDir) ? 1 : 0;
}

function isValidBackupFile(entry) {
  try {
    if (!entry?.stat?.isFile() || (entry.stat.size || 0) <= 0) return false;
    if (entry.name.includes('.json')) {
      const parsed = JSON.parse(fs.readFileSync(entry.full, 'utf8'));
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
    }
    return (entry.stat.size || 0) > 0;
  } catch (_) {
    return false;
  }
}

function pruneBackupsDir(backupsDir, { keepPerGroup = 10, maxAgeMs = 30 * DAY_MS } = {}) {
  const entries = listFiles(backupsDir).filter((e) => e.stat.isFile() && e.name.endsWith('.bak'));
  const groups = new Map();
  for (const entry of entries) {
    // group by "<basename>" prefix before backup label/timestamp
    const m = entry.name.match(/^(.*?\.json)(?:\.|$)/) || entry.name.match(/^(.*?\.db)(?:\.|$)/);
    const group = m ? m[1] : entry.name;
    const list = groups.get(group) || [];
    list.push(entry);
    groups.set(group, list);
  }
  let removed = 0;
  const now = Date.now();
  for (const list of groups.values()) {
    list.sort((a, b) => (b.stat.mtimeMs || 0) - (a.stat.mtimeMs || 0) || b.name.localeCompare(a.name));
    const newestValid = list.find((entry) => isValidBackupFile(entry));
    for (const [i, entry] of list.entries()) {
      if (newestValid && entry.full === newestValid.full) continue; // always keep newest valid copy
      if (i < keepPerGroup && now - (entry.stat.mtimeMs || 0) <= maxAgeMs) continue;
      try {
        fs.unlinkSync(entry.full);
        removed += 1;
      } catch (_) {
        /* ignore */
      }
    }
  }
  return removed;
}

function cleanupLogs(logsDir, { keep = 14, maxTotalBytes = 20 * 1024 * 1024, maxAgeMs = 14 * DAY_MS } = {}) {
  const files = listFiles(logsDir)
    .filter((e) => e.stat.isFile())
    .sort((a, b) => (b.stat.mtimeMs || 0) - (a.stat.mtimeMs || 0) || b.name.localeCompare(a.name));
  let removed = 0;
  let total = 0;
  const now = Date.now();
  for (const [i, entry] of files.entries()) {
    total += entry.stat.size || 0;
    const tooOld = now - (entry.stat.mtimeMs || 0) > maxAgeMs;
    const overCount = i >= keep;
    const overSize = total > maxTotalBytes;
    if (!tooOld && !overCount && !overSize) continue;
    try {
      fs.unlinkSync(entry.full);
      removed += 1;
      total -= entry.stat.size || 0;
    } catch (_) {
      /* ignore */
    }
  }
  return removed;
}

function runMaintenance({ rootDir, dataDir, logsDir } = {}) {
  const root = rootDir || process.cwd();
  const data = dataDir || path.join(root, 'data');
  const logs = logsDir || path.join(root, 'logs');
  const musicLogs = path.join(data, 'music-logs');
  return {
    stagingRemoved: cleanupStaging(data),
    rollbackRemoved: cleanupRollback(data),
    tempRemoved: cleanupTempFiles(data),
    dataTmpRemoved: cleanupDataTmp(data),
    systemTmpRemoved: cleanTmpDir(os.tmpdir(), { maxAgeMs: HOUR_MS }),
    backupsRemoved: fs.existsSync(path.join(data, 'backups')) ? pruneBackupsDir(path.join(data, 'backups')) : 0,
    corruptRemoved: cleanupCorruptCopies(data),
    logsRemoved: fs.existsSync(logs) ? cleanupLogs(logs) : 0,
    musicLogsRemoved: fs.existsSync(musicLogs)
      ? cleanupLogs(musicLogs, { keep: 5, maxTotalBytes: 10 * 1024 * 1024, maxAgeMs: 14 * DAY_MS })
      : 0,
  };
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function freeMbAt(dir) {
  try {
    const st = fs.statfsSync(dir);
    return Math.round((st.bavail * st.bsize) / (1024 * 1024));
  } catch (_) {
    return null;
  }
}

function collectStorageStats({ rootDir, dataDir, logsDir } = {}) {
  const root = rootDir || process.cwd();
  const data = dataDir || path.join(root, 'data');
  const logs = logsDir || path.join(root, 'logs');
  const assets = path.join(root, 'assets');
  const nodeModules = path.join(root, 'node_modules');
  const sub = (dir) => (fs.existsSync(dir) ? dirSizeBytes(dir) : 0);
  return {
    dataBytes: sub(data),
    backupsBytes: sub(path.join(data, 'backups')),
    musicLogsBytes: sub(path.join(data, 'music-logs')),
    tmpBytes: sub(path.join(data, 'tmp')),
    logsBytes: sub(logs),
    assetsBytes: sub(assets),
    nodeModulesBytes: sub(nodeModules),
    freeMb: freeMbAt(fs.existsSync(data) ? data : root),
  };
}

module.exports = {
  runMaintenance,
  collectStorageStats,
  cleanupStaging,
  cleanupTempFiles,
  cleanupOldFiles,
  cleanupDataTmp,
  cleanupCorruptCopies,
  cleanupRollback,
  pruneBackupsDir,
  cleanupLogs,
  dirSizeBytes,
  freeMbAt,
  formatBytes,
};
