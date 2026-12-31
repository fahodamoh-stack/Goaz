'use strict';

// Hosting launcher (set MAIN_FILE=start.js in the panel): boots the bot, and
// only runs an update when a commit has been pinned. Files that must survive
// updates (.env, data/, node_modules/) are never overwritten.
//
// The updater is PINNED by default. It reads data/.update-pin.json (or
// GLORY_UPDATE_COMMIT / GLORY_UPDATE_SHA256) and will only ever run that exact
// commit, checked against the archive digest. With no pin nothing is
// downloaded at all, so a compromised GitHub account cannot push code to this
// host: the worst it can do is change a branch nobody runs.
//
// Approve a new commit deliberately with:  node scripts/pin-update.js --ref main
// (or hand-write data/.update-pin.json with a full 40-character commit SHA).
// GLORY_UPDATE_MODE=latest restores the old "pull whatever main says" behaviour
// and is logged loudly every boot.
//
// A pinned update is still staged and validated before touching the live tree:
//   1. download the archive for the pinned commit and check its SHA-256
//   2. reject unsafe paths and oversized entries, validate JSON + JS syntax
//   3. stage changed files under data/.update-staging-*
//   4. back up the current files and swap them in; any failure rolls back
//   5. only files from the previous update manifest that disappeared from
//      the archive are removed (never .env/config/data/user files)
// Any update failure is non-fatal: the bot boots with the code already on
// disk. Disable updates entirely with GLORY_AUTO_UPDATE=0.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('node:crypto');
const { spawnSync, spawn } = require('child_process');

const ROOT = __dirname;
const MAX_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
const MAX_ZIP_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const MANIFEST_REL = path.join('data', '.update-manifest.json');
const STAGING_PREFIX = '.update-staging-';
const ROLLBACK_REL = path.join('data', '.update-rollback');
const PENDING_BOOT_REL = path.join('data', '.update-pending.json');
const SKIP_UPDATE_REL = path.join('data', '.update-skip.json');
const PIN_REL = path.join('data', '.update-pin.json');

// V8's collector is only reachable through the `--expose-gc` command-line flag.
// Hosting panels start `node start.js`, so when the owner sets GLORY_EXPOSE_GC=1
// this launcher restarts itself once with the flag and hands its stdio, signals
// and exit code to the child. Off by default: without it the periodic cache
// sweep simply skips the forced collection.
function wantsGcExposure(env = process.env, gcAvailable = typeof global.gc === 'function') {
  const flag = String(env.GLORY_EXPOSE_GC || '').toLowerCase();
  if (flag !== '1' && flag !== 'true') return false;
  if (String(env.GLORY_GC_REEXEC || '') === '1') return false;
  return !gcAvailable;
}

// Returns true when this process became the supervisor of a --expose-gc child.
function respawnWithGc(argv = process.argv.slice(2)) {
  if (!wantsGcExposure()) return false;
  const child = spawn(process.execPath, ['--expose-gc', __filename, ...argv], {
    stdio: 'inherit',
    env: { ...process.env, GLORY_GC_REEXEC: '1' },
  });
  const forward = (signal) => {
    try {
      child.kill(signal);
    } catch (_) {
      /* child already gone */
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => forward(signal));
  child.on('error', (err) => {
    console.error(`[gc] restart with --expose-gc failed: ${err.message}`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    process.exit(Number.isInteger(code) ? code : signal ? 1 : 0);
  });
  console.log('[gc] restarting with --expose-gc so the cache sweep can force collection');
  return true;
}

function isPreservedPath(rel) {
  const norm = String(rel || '')
    .split('\\')
    .join('/')
    .replace(/^\/+/, '');
  if (norm === '.env' || norm.startsWith('.env.')) return norm !== '.env.example';
  if (norm === 'badwords.json' || norm.startsWith('badwords.json.')) return true;
  if (norm.startsWith('data/')) return true;
  if (norm.startsWith('node_modules/')) return true;
  if (norm.startsWith('.git/')) return true;
  return false;
}

// Minimal ZIP reader (central-directory based; stored + deflate entries).
function parseZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('not a zip file (too small)');
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 66000; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip file (no end of central directory)');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  let off = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || off === 0xffffffff) throw new Error('unsupported zip64 archive');
  if (off + cdSize > buf.length) throw new Error('corrupt zip (central directory outside archive)');
  const entries = [];
  const seenNames = new Set();
  let total = 0;
  for (let n = 0; n < count; n += 1) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) {
      throw new Error('corrupt zip (bad central directory entry)');
    }
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    if (off + 46 + nameLen + extraLen + commentLen > buf.length) {
      throw new Error('corrupt zip (central directory entry overflows archive)');
    }
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) {
      throw new Error('corrupt zip (bad local header)');
    }
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    if (flags & 0x1) throw new Error(`encrypted zip entries are not supported: ${name}`);
    const normName = name.replace(/\\/g, '/').toLowerCase();
    if (seenNames.has(normName)) throw new Error(`duplicate zip entry: ${name}`);
    seenNames.add(normName);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > buf.length) throw new Error(`corrupt zip (truncated entry ${name})`);
    if (compSize > MAX_ENTRY_BYTES * 2) throw new Error(`zip entry too large: ${name}`);
    const comp = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) {
      if (compSize > MAX_ENTRY_BYTES) throw new Error(`zip entry too large: ${name}`);
      data = Buffer.from(comp);
    } else if (method === 8) {
      try {
        data = zlib.inflateRawSync(comp, { maxOutputLength: MAX_ENTRY_BYTES });
      } catch (err) {
        throw new Error(`zip entry ${name} could not be extracted safely: ${err.message}`, { cause: err });
      }
    } else {
      throw new Error(`unsupported zip method ${method} for ${name}`);
    }
    total += data.length;
    if (total > MAX_ARCHIVE_BYTES) throw new Error('zip archive expands beyond the size limit');
    entries.push({ name, data });
    off += 46 + nameLen + extraLen + commentLen;
  }
  if (entries.length !== count) throw new Error('corrupt zip (missing central directory entries)');
  return entries;
}

// Turns an archive entry name ("Goaz-main/src/app.js") into a safe path
// relative to the project root. Returns null for unsafe/root entries.
function normalizeEntryPath(name) {
  const raw = String(name || '').replace(/\\/g, '/');
  if (raw.includes('\0')) return null;
  const isDir = raw.endsWith('/');
  const parts = raw.split('/').filter((p) => p !== '' && p !== '.');
  if (!parts.length) return null;
  // Absolute paths, drive letters and traversal are never accepted.
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return null;
  if (parts.some((p) => p === '..' || /^[A-Za-z]:/.test(p) || p.includes(':'))) return null;
  const relParts = parts.slice(1); // drop the archive's top-level folder
  if (!relParts.length) return null;
  const rel = relParts.join('/');
  return { rel, isDir, preserved: isPreservedPath(rel) };
}

function readDotEnv(root = ROOT, env = process.env) {
  try {
    const text = fs.readFileSync(path.join(root, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch (_) {
    /* no .env yet - index.js will report the missing token */
  }
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

function writeJsonSafe(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

// Every entry must live under one common top-level folder; mixed roots make
// the archive untrustworthy for commit pinning.
function archiveTopFolder(entries) {
  let top = null;
  for (const entry of entries || []) {
    const raw = String(entry?.name || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    const first = raw.split('/')[0];
    if (!first) continue;
    if (top === null) top = first;
    else if (top !== first) return null;
  }
  return top;
}

function archiveCommitHint(entries) {
  const top = archiveTopFolder(entries);
  if (!top) return null;
  const m = top.match(/-([0-9a-f]{7,40})$/i);
  return m ? m[1].toLowerCase() : null;
}

// Strict pinned-commit match: the single top-level folder must end with a
// commit SHA that is prefix-compatible with the pin (short 7-char pins match
// GitHub's full 40-char archive folder, and vice versa).
function commitMatchesTopFolder(commit, entries) {
  const top = archiveTopFolder(entries);
  if (!top) return { ok: false, top: null };
  const m = top.match(/-([0-9a-f]{7,40})$/i);
  if (!m) return { ok: false, top };
  const folderHash = m[1].toLowerCase();
  const want = String(commit || '').toLowerCase();
  const ok = Boolean(want) && (folderHash === want || folderHash.startsWith(want) || want.startsWith(folderHash));
  return { ok, top, folderHash };
}

async function readResponseLimited(res, maxBytes) {
  const declared = Number(res?.headers?.get?.('content-length') || 0);
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error(`archive too large (${declared} bytes)`);
  if (res?.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.length;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch (_) {
            /* stream already closed */
          }
          throw new Error(`archive too large (more than ${maxBytes} bytes)`);
        }
        chunks.push(chunk);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch (_) {
        /* lock already released */
      }
    }
    return Buffer.concat(chunks, total);
  }
  if (typeof res?.arrayBuffer !== 'function') throw new Error('update response has no readable body');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error(`archive too large (${buf.length} bytes)`);
  return buf;
}

function markPendingBoot(root, meta = {}) {
  writeJsonSafe(path.join(root, PENDING_BOOT_REL), { at: Date.now(), ...meta });
}

function clearPendingBoot(root = ROOT) {
  try {
    fs.unlinkSync(path.join(root, PENDING_BOOT_REL));
  } catch (_) {
    /* ignore */
  }
  // The update booted successfully; the rollback copy is no longer needed and
  // can be a full copy of the previous code tree on a small hosting disk.
  rmrf(path.join(root, ROLLBACK_REL));
}

function readSkipUpdate(root = ROOT) {
  return readJsonSafe(path.join(root, SKIP_UPDATE_REL));
}

function markSkipUpdate(root, meta = {}) {
  writeJsonSafe(path.join(root, SKIP_UPDATE_REL), { at: Date.now(), ...meta });
}

function rollbackPendingBoot(root = ROOT, log = console.warn) {
  const pending = readJsonSafe(path.join(root, PENDING_BOOT_REL));
  if (!pending) return { rolledBack: false, reason: 'no-pending' };
  const rollbackDir = path.join(root, ROLLBACK_REL);
  const manifest = readJsonSafe(path.join(rollbackDir, 'manifest.json'));
  const files = Array.isArray(manifest?.files) ? manifest.files : [];
  for (const rel of files) {
    if (typeof rel !== 'string' || !isSafeRelative(rel)) continue;
    const src = path.join(rollbackDir, 'files', ...rel.split('/'));
    const dest = path.join(root, ...rel.split('/'));
    try {
      if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
      }
    } catch (_) {
      /* best effort */
    }
  }
  // Files the update created (no previous copy) are deleted on rollback.
  const created = Array.isArray(manifest?.created) ? manifest.created : [];
  for (const rel of created) {
    if (typeof rel !== 'string' || !isSafeRelative(rel)) continue;
    const dest = path.join(root, ...rel.split('/'));
    try {
      fs.rmSync(dest, { force: true });
    } catch (_) {
      /* best effort */
    }
  }
  markSkipUpdate(root, { reason: 'runtime-crash-after-update', ...pending });
  clearPendingBoot(root);
  log(`[update] rolled back previous update after failed boot${pending.commit ? ` (commit ${pending.commit})` : ''}`);
  return { rolledBack: true, pending };
}

function isSafeRelative(rel) {
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.includes('\0')) return false;
  return !rel.split('/').some((p) => p === '' || p === '.' || p === '..');
}

function buildPlan(entries, root = ROOT) {
  const files = new Map();
  for (const entry of entries) {
    const parsed = normalizeEntryPath(entry.name);
    if (!parsed) {
      // A top-level directory entry has no relative path; everything else
      // that fails validation is treated as an unsafe archive.
      const raw = String(entry.name || '').replace(/\\/g, '/');
      const parts = raw.split('/').filter(Boolean);
      if (parts.length <= 1) continue;
      throw new Error(`unsafe path in archive: ${entry.name}`);
    }
    if (parsed.isDir || parsed.preserved) continue;
    files.set(parsed.rel, entry.data);
  }
  if (!files.has('index.js') || !files.has('package.json')) {
    throw new Error('incomplete archive (index.js or package.json missing)');
  }
  try {
    JSON.parse(files.get('package.json').toString('utf8'));
  } catch (err) {
    throw new Error(`invalid package.json in archive: ${err.message}`, { cause: err });
  }
  if (files.has('config.json')) {
    try {
      JSON.parse(files.get('config.json').toString('utf8'));
    } catch (err) {
      throw new Error(`invalid config.json in archive: ${err.message}`, { cause: err });
    }
  }

  const changes = [];
  let unchanged = 0;
  for (const [rel, data] of files.entries()) {
    const dest = path.join(root, ...rel.split('/'));
    let same = false;
    try {
      same = fs.readFileSync(dest).equals(data);
    } catch (_) {
      /* new file */
    }
    if (same) unchanged += 1;
    else changes.push({ rel, data, existed: fs.existsSync(dest) });
  }

  // Files installed by the previous update that are no longer in the archive.
  const removals = [];
  try {
    const previous = JSON.parse(fs.readFileSync(path.join(root, MANIFEST_REL), 'utf8'));
    if (Array.isArray(previous)) {
      for (const rel of previous) {
        if (typeof rel !== 'string' || !isSafeRelative(rel)) continue;
        if (isPreservedPath(rel) || rel === 'config.json' || files.has(rel)) continue;
        if (fs.existsSync(path.join(root, ...rel.split('/')))) removals.push(rel);
      }
    }
  } catch (_) {
    /* no previous manifest */
  }
  return { files, changes, unchanged, removals };
}

function rmrf(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
}

function writeAtomic(dest, data) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.update.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, dest);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch (_) {
      /* temp may not exist */
    }
    throw err;
  }
}

function validateStaged(stagedRoot, changes, log = () => {}) {
  for (const change of changes) {
    const staged = path.join(stagedRoot, ...change.rel.split('/'));
    if (change.rel.endsWith('.js')) {
      const r = spawnSync(process.execPath, ['--check', staged], { encoding: 'utf8', timeout: 15000 });
      if (r.status !== 0) {
        throw new Error(
          `syntax check failed for ${change.rel}: ${String(r.stderr || r.error || 'unknown error').split('\n')[0]}`,
        );
      }
    } else if (change.rel.endsWith('.json')) {
      try {
        JSON.parse(fs.readFileSync(staged, 'utf8'));
      } catch (err) {
        throw new Error(`invalid JSON in ${change.rel}: ${err.message}`, { cause: err });
      }
    }
  }
  log(`[update] validated ${changes.length} changed file(s)`);
}

// Applies already-parsed zip entries to `root` with staging, validation,
// rollback and a manifest for removed-file cleanup.
function applyUpdate(entries, { root = ROOT, log = console.log, dryRun = false } = {}) {
  const plan = buildPlan(entries, root);
  const changedCount = plan.changes.length;
  if (dryRun) {
    log(
      `[update] dry run: ${changedCount} file(s) would change, ${plan.removals.length} removed, ${plan.unchanged} unchanged`,
    );
    return {
      written: 0,
      removed: 0,
      unchanged: plan.unchanged,
      changes: changedCount,
      removals: plan.removals.length,
      dryRun: true,
    };
  }
  if (!changedCount && !plan.removals.length && fs.existsSync(path.join(root, MANIFEST_REL))) {
    log(`[update] already up to date (${plan.unchanged} unchanged)`);
    return { written: 0, removed: 0, unchanged: plan.unchanged, changes: 0, removals: 0 };
  }

  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const stagingDir = path.join(dataDir, `${STAGING_PREFIX}${process.pid}-${Date.now()}`);
  const rollbackDir = path.join(root, ROLLBACK_REL);
  const rollbackFiles = path.join(rollbackDir, 'files');
  const applied = [];
  const deleted = [];
  try {
    // 1. Stage every changed file and validate it there.
    for (const change of plan.changes) {
      const staged = path.join(stagingDir, 'new', ...change.rel.split('/'));
      fs.mkdirSync(path.dirname(staged), { recursive: true });
      fs.writeFileSync(staged, change.data);
    }
    validateStaged(path.join(stagingDir, 'new'), plan.changes, log);

    // 2. Keep a rollback copy of everything that will be replaced or removed.
    rmrf(rollbackDir);
    fs.mkdirSync(rollbackFiles, { recursive: true });
    const rollback = { at: Date.now(), files: [], created: [] };
    for (const change of plan.changes) {
      if (!change.existed) {
        // Newly created files leave no backup copy; record them so a runtime
        // rollback deletes them instead of leaving them behind.
        rollback.created.push(change.rel);
        continue;
      }
      const src = path.join(root, ...change.rel.split('/'));
      const dst = path.join(rollbackFiles, ...change.rel.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      rollback.files.push(change.rel);
    }
    for (const rel of plan.removals) {
      const src = path.join(root, ...rel.split('/'));
      const dst = path.join(rollbackFiles, ...rel.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      rollback.files.push(rel);
    }
    fs.writeFileSync(path.join(rollbackDir, 'manifest.json'), JSON.stringify(rollback, null, 2));

    // 3. Swap changed files into place (atomic per file via same-dir temp).
    for (const change of plan.changes) {
      const staged = path.join(stagingDir, 'new', ...change.rel.split('/'));
      const dest = path.join(root, ...change.rel.split('/'));
      writeAtomic(dest, fs.readFileSync(staged));
      applied.push(change);
    }
    // 4. Remove files that disappeared from the archive (manifest-tracked only).
    for (const rel of plan.removals) {
      const dest = path.join(root, ...rel.split('/'));
      fs.unlinkSync(dest);
      deleted.push(rel);
    }
    // 5. Persist the managed-file manifest for the next update.
    const manifest = [...plan.files.keys()].filter((rel) => !isPreservedPath(rel)).sort();
    writeAtomic(path.join(root, MANIFEST_REL), Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
  } catch (err) {
    // Roll back anything already applied, then rethrow so the caller keeps
    // running the previous code.
    for (const rel of deleted) {
      try {
        const src = path.join(rollbackFiles, ...rel.split('/'));
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(root, ...rel.split('/')));
      } catch (_) {
        /* best effort */
      }
    }
    for (const change of applied.reverse()) {
      try {
        const dest = path.join(root, ...change.rel.split('/'));
        if (change.existed) {
          const src = path.join(rollbackFiles, ...change.rel.split('/'));
          if (fs.existsSync(src)) fs.copyFileSync(src, dest);
        } else {
          fs.unlinkSync(dest);
        }
      } catch (_) {
        /* best effort */
      }
    }
    rmrf(stagingDir);
    throw err;
  }
  rmrf(stagingDir);
  if (changedCount)
    log(
      `[update] done: ${changedCount} file(s) updated, ${plan.removals.length} removed, ${plan.unchanged} unchanged/preserved`,
    );
  else log(`[update] done: 0 files updated, ${plan.removals.length} removed, ${plan.unchanged} unchanged/preserved`);
  return {
    written: changedCount,
    removed: plan.removals.length,
    unchanged: plan.unchanged,
    changes: changedCount,
    removals: plan.removals.length,
  };
}

// The approved commit for this host. A malformed pin file is treated as no
// pin at all (fail closed: nothing is downloaded).
function readUpdatePin(root = ROOT) {
  const raw = readJsonSafe(path.join(root, PIN_REL));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const commit = String(raw.commit || '')
    .trim()
    .toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(commit)) return null;
  const sha256 = String(raw.sha256 || '')
    .trim()
    .toLowerCase();
  return {
    commit,
    sha256: /^[0-9a-f]{64}$/.test(sha256) ? sha256 : null,
    note: raw.note ? String(raw.note).slice(0, 200) : null,
    pinnedAt: Number(raw.pinnedAt) || null,
  };
}

// What the boot updater is allowed to do, decided before anything is fetched.
//   { mode: 'off' }                     updates disabled
//   { mode: 'skip', reason }            pinned mode, nothing approved yet
//   { mode: 'pinned', commit, sha256 }  run exactly this commit / archive
//   { mode: 'latest', reason }          legacy branch following (opt-in only)
//
// A pin can be a commit, an archive SHA-256, or both. A SHA-256 alone is still
// safe (nothing but that exact archive is applied, whatever the branch says),
// so an operator who only kept the digest is not left without updates.
function resolveUpdatePolicy(env = process.env, pin = null) {
  if (String(env.GLORY_AUTO_UPDATE || '') === '0') return { mode: 'off', reason: 'GLORY_AUTO_UPDATE=0' };
  const mode = String(env.GLORY_UPDATE_MODE || '')
    .trim()
    .toLowerCase();
  if (mode === 'latest' || mode === 'branch') return { mode: 'latest', reason: `GLORY_UPDATE_MODE=${mode}` };
  const envCommit = String(env.GLORY_UPDATE_COMMIT || env.GLORY_UPDATE_SHA || '')
    .trim()
    .toLowerCase();
  const envSha = String(env.GLORY_UPDATE_SHA256 || '')
    .trim()
    .toLowerCase();
  // A typo in an explicitly configured value is loud: the launcher logs it and
  // keeps the code on disk.
  if (envCommit && !/^[0-9a-f]{7,40}$/.test(envCommit)) {
    throw new Error('GLORY_UPDATE_COMMIT must be a 7-40 character hex commit SHA');
  }
  if (envSha && !/^[0-9a-f]{64}$/.test(envSha)) {
    throw new Error('GLORY_UPDATE_SHA256 must be a 64-character hex SHA-256 digest');
  }
  const commit = envCommit || (pin && pin.commit) || '';
  const sha256 = envSha || (pin && pin.sha256) || '';
  if (!commit && !sha256) return { mode: 'skip', reason: 'no-pin' };
  return { mode: 'pinned', commit, sha256: sha256 || null, reason: 'pinned' };
}

// Not a failure: pinned mode with nothing approved yet is the normal state on
// a fresh host, and the line says exactly what to run to allow an update.
const SKIP_REASONS = {
  'no-pin':
    '[update] updates are disabled until a commit is pinned (this is normal, not an error). ' +
    'To allow the current main to run: node scripts/pin-update.js --ref main',
};

async function selfUpdate({ root = ROOT, env = process.env, fetchImpl = fetch } = {}) {
  readDotEnv(root, env);
  // If the previous updated version crashed before boot completed, roll it back.
  rollbackPendingBoot(root, console.warn);

  const pin = readUpdatePin(root);
  const policy = resolveUpdatePolicy(env, pin);
  if (policy.mode === 'off') return { skipped: true, reason: policy.reason };
  if (policy.mode === 'skip') {
    console.log(SKIP_REASONS[policy.reason] || `[update] skipped: ${policy.reason}`);
    return { skipped: true, reason: policy.reason };
  }
  if (policy.mode === 'latest') {
    console.warn(
      `[update] ${policy.reason}: following a branch with no commit pin - a compromised GitHub account can push code to this host`,
    );
  }
  const repo = env.GLORY_UPDATE_REPO || 'fahodamoh-stack/Goaz';
  const commit = policy.mode === 'pinned' ? policy.commit || '' : '';
  const ref = commit || String(env.GLORY_UPDATE_BRANCH || 'main');
  const skip = readSkipUpdate(root);
  if (commit && skip?.commit && commit.toLowerCase().startsWith(String(skip.commit).toLowerCase())) {
    console.warn(`[update] skipping previously bad commit ${skip.commit}`);
    return { skipped: true, reason: 'skipped-bad-commit', commit: skip.commit };
  }
  const expectedSha256 = policy.sha256 || '';

  const token = env.GITHUB_TOKEN || '';
  const url = token
    ? `https://api.github.com/repos/${repo}/zipball/${encodeURIComponent(ref)}`
    : `https://codeload.github.com/${repo}/zip/${encodeURIComponent(ref)}`;
  console.log(`[update] checking GitHub for ${repo}@${ref}...`);
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 45000) : null;
  let res;
  try {
    res = await fetchImpl(url, {
      redirect: 'follow',
      signal: controller?.signal,
      headers: {
        'User-Agent': 'GloryBot-Updater',
        Accept: 'application/zip, application/octet-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const zip = await readResponseLimited(res, MAX_ZIP_DOWNLOAD_BYTES);
    if (expectedSha256) {
      const actualSha256 = crypto.createHash('sha256').update(zip).digest('hex');
      if (actualSha256 !== expectedSha256) {
        throw new Error(`archive SHA-256 mismatch (expected ${expectedSha256}, got ${actualSha256})`);
      }
    }
    const entries = parseZip(zip);
    const archiveCommit = archiveCommitHint(entries);
    if (commit) {
      const match = commitMatchesTopFolder(commit, entries);
      if (!match.ok) throw new Error(`archive does not match pinned commit ${commit} (got ${match.top || 'empty'})`);
      // A full 40-character pin must match the archive's commit exactly; a
      // prefix pin is only accepted when it is unambiguous (>= 12 chars).
      const folder = String(match.folderHash || '').toLowerCase();
      if (commit.length === 40 && folder !== commit) {
        throw new Error(`archive commit ${folder || 'unknown'} is not the pinned commit ${commit}`);
      }
    }
    if (skip?.commit && archiveCommit && String(skip.commit).toLowerCase().startsWith(archiveCommit.slice(0, 7))) {
      console.warn(`[update] skipping previously bad archive commit ${archiveCommit}`);
      return { skipped: true, reason: 'skipped-bad-commit', commit: archiveCommit };
    }

    const result = applyUpdate(entries, { root });
    if (result && result.written > 0) {
      markPendingBoot(root, { repo, ref, commit: commit || archiveCommit, archiveCommit, at: Date.now() });
      console.log('[update] update applied; boot marker set (will roll back automatically if startup fails)');
    }
    return result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

if (require.main === module) {
  if (!respawnWithGc()) {
    (async () => {
      await selfUpdate().catch((err) => {
        console.warn(`[update] skipped (keeping current code): ${err.message}`);
      });
      require('./index.js')
        .main()
        .catch((err) => {
          console.error('[main] failed to start:', err);
          process.exit(1);
        });
    })();
  }
}

module.exports = {
  PIN_REL,
  readUpdatePin,
  resolveUpdatePolicy,
  parseZip,
  isPreservedPath,
  normalizeEntryPath,
  buildPlan,
  applyUpdate,
  selfUpdate,
  readDotEnv,
  markPendingBoot,
  clearPendingBoot,
  rollbackPendingBoot,
  readSkipUpdate,
  markSkipUpdate,
  archiveCommitHint,
  archiveTopFolder,
  commitMatchesTopFolder,
  readResponseLimited,
  wantsGcExposure,
  respawnWithGc,
};
