'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { spawnSync } = require('node:child_process');

function exists(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function freeMb(dir) {
  try {
    const st = fs.statfsSync(dir);
    return Math.round((st.bavail * st.bsize) / (1024 * 1024));
  } catch {
    return null;
  }
}

// yt-dlp unpacks ~3x its size into TMPDIR on every run, so the fullest disk is
// the one that matters. Use whichever of the app volume and the system temp
// dir has more free space (and report both, so a full host is obvious).
function pickTmpDir(dataDir) {
  const candidates = [...new Set([path.join(dataDir, 'tmp'), os.tmpdir()])];
  const stats = [];
  let best = candidates[0];
  let bestFree = -1;
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* best effort */
    }
    const mb = freeMb(dir);
    stats.push({ dir, freeMb: mb });
    const value = mb == null ? -1 : mb;
    if (value > bestFree) {
      bestFree = value;
      best = dir;
    }
  }
  return { dir: best, freeMb: bestFree < 0 ? null : bestFree, stats };
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const file = fs.createWriteStream(dest);
    const fail = (err) => {
      try {
        file.close();
        fs.unlinkSync(dest);
      } catch {
        /* partial download cleanup is best-effort */
      }
      reject(err);
    };
    const get = (u) => {
      https
        .get(u, { headers: { 'User-Agent': 'glory-bot' } }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            return get(res.headers.location);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return fail(new Error(`HTTP ${res.statusCode} for ${u}`));
          }
          // A dropped connection ends the stream early without an error, and a
          // truncated yt-dlp extracts half-way then dies - so compare sizes.
          const expected = Number(res.headers['content-length']) || 0;
          let received = 0;
          res.on('data', (chunk) => {
            received += chunk.length;
          });
          res.on('error', fail);
          res.pipe(file);
          file.on('error', fail);
          file.on('finish', () =>
            file.close(() => {
              if (expected && received !== expected) {
                return fail(new Error(`incomplete download: ${received}/${expected} bytes`));
              }
              resolve();
            }),
          );
        })
        .on('error', fail);
    };
    get(url);
  });
}

// The plain `yt-dlp` release asset is a Python zipapp and needs python3 on the
// host (it exits 127 with "python3: No such file or directory" on slim images).
// These platform assets are self-contained binaries instead.
function assetFor(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return 'yt-dlp.exe';
  if (platform === 'darwin') return 'yt-dlp_macos';
  if (platform === 'linux') {
    if (arch === 'arm64') return 'yt-dlp_linux_aarch64';
    if (arch === 'arm') return 'yt-dlp_linux_armv7l';
    return 'yt-dlp_linux';
  }
  return 'yt-dlp';
}

const PROCESS_TMP_PREFIX = 'ytdlp-';

// Each yt-dlp child gets its own TMPDIR. PyInstaller unpacks ~3x the binary
// into it and may leave the files behind when the process is SIGKILLed
// (every skipped/stopped song or timed-out search). Owning one directory per
// child lets us delete exactly that directory as soon as the child closes.
function makeProcessTmp(baseDir) {
  try {
    fs.mkdirSync(baseDir, { recursive: true });
    return fs.mkdtempSync(path.join(baseDir, PROCESS_TMP_PREFIX));
  } catch {
    return null;
  }
}

function removeTmpDir(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* still locked: the next maintenance sweep removes it after it ages out */
  }
}

function envWithTmp(baseEnv, tmpDir) {
  if (!tmpDir) return baseEnv;
  return { ...baseEnv, TMPDIR: tmpDir, TMP: tmpDir, TEMP: tmpDir };
}

// Leftover PyInstaller extraction dirs (_MEIxxxx) and per-process temp dirs
// (ytdlp-xxxxxx) pile up when the process dies hard, so they are swept at
// startup and by maintenance. maxAgeMs protects a live child when the sweep
// runs while the bot is serving songs.
function cleanTmpDir(dir, { maxAgeMs = 0, now = Date.now() } = {}) {
  let removed = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (!entry.name.startsWith('_MEI') && !entry.name.startsWith(PROCESS_TMP_PREFIX)) continue;
      const full = path.join(dir, entry.name);
      if (maxAgeMs > 0) {
        try {
          if (now - fs.statSync(full).mtimeMs < maxAgeMs) continue;
        } catch {
          continue;
        }
      }
      try {
        fs.rmSync(full, { recursive: true, force: true });
        removed += 1;
      } catch {
        /* in use or gone */
      }
    }
  } catch {
    /* no dir yet */
  }
  return removed;
}

// Keep only the yt-dlp build for this platform in data/bin: older variants
// (the python zipapp, another architecture) are dead weight on a small disk.
function pruneBinaries(binDir, keepName) {
  const removed = [];
  try {
    for (const entry of fs.readdirSync(binDir)) {
      if (!entry.startsWith('yt-dlp') || entry === keepName) continue;
      try {
        fs.unlinkSync(path.join(binDir, entry));
        removed.push(entry);
      } catch {
        /* locked or gone */
      }
    }
  } catch {
    /* no dir yet */
  }
  return removed;
}

async function ensureYtDlp(config, logger) {
  const configured = config.ytdlpPath || 'yt-dlp';
  const dataDir = config.databaseDir || path.join(config.root || process.cwd(), 'data');
  // Same TMPDIR the music source passes to yt-dlp: the PyInstaller build
  // unpacks itself there, so probing it without this would fail on hosts
  // where /tmp is too small or noexec.
  const picked = pickTmpDir(dataDir);
  const tmpDir = picked.dir;
  logger?.info?.('yt-dlp temp dir', { dir: tmpDir, freeMb: picked.freeMb, candidates: picked.stats });
  const freedTmp = cleanTmpDir(tmpDir);
  if (freedTmp) logger?.info?.('removed stale yt-dlp extraction folders', { count: freedTmp });
  const env = { ...process.env, TMPDIR: tmpDir, TMP: tmpDir, TEMP: tmpDir };
  const probeVersion = (cmd, shell = false) => {
    const probeTmp = makeProcessTmp(tmpDir);
    try {
      return spawnSync(cmd, ['--version'], { encoding: 'utf8', shell, env: envWithTmp(env, probeTmp) });
    } finally {
      removeTmpDir(probeTmp);
    }
  };

  // If an explicit path exists and runs, use it.
  if (path.isAbsolute(configured) && exists(configured)) {
    const p = probeVersion(configured);
    if (!p.error && p.status === 0) return configured;
  }
  // If command is on PATH, keep it.
  const probe = probeVersion(configured, process.platform === 'win32');
  if (!probe.error && probe.status === 0) return configured;

  // Download a local binary into data/bin.
  const binDir = path.join(dataDir, 'bin');
  const name = assetFor();
  const dest = path.join(binDir, name);
  // Reuse a saved copy only if it actually runs (an earlier broken download
  // must not be kept forever).
  if (exists(dest)) {
    const saved = probeVersion(dest);
    if (!saved.error && saved.status === 0) {
      config.ytdlpPath = dest;
      return dest;
    }
    try {
      fs.unlinkSync(dest);
    } catch {
      /* nothing to remove */
    }
    logger?.warn?.('saved yt-dlp is not runnable, downloading again', { dest });
  }

  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${name}`;
  const pruned = pruneBinaries(binDir, name);
  if (pruned.length) logger?.info?.('removed old yt-dlp binaries', { removed: pruned });
  logger?.warn?.('yt-dlp not found; downloading local binary', { url, dest });
  try {
    await download(url, dest);
  } catch (err) {
    if (err && err.code === 'ENOSPC') {
      // Say exactly how tight the disk is instead of a bare error.
      let freeMb = '?';
      try {
        const st = fs.statfsSync(path.dirname(dest));
        freeMb = Math.round((st.bavail * st.bsize) / (1024 * 1024));
      } catch {
        /* statfs not available */
      }
      logger?.error?.('yt-dlp cannot be saved: the disk is full', { dest, freeMb });
      return configured;
    }
    logger?.warn?.('yt-dlp download failed, retrying once', { error: err.message });
    await download(url, dest);
  }
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dest, 0o755);
    } catch {
      /* best-effort executable bit; a non-executable binary is caught by the runnable check */
    }
  }
  // Fail early with a clear message instead of a 127 at the first song. A
  // binary that cannot run is deleted, so the next boot retries instead of
  // being stuck with it forever.
  const check = probeVersion(dest);
  if (check.error || check.status !== 0) {
    const detail = String(check.stderr || check.error?.message || '')
      .trim()
      .slice(0, 300);
    // Extraction failures are usually a full disk, so report the free space.
    logger?.error?.('downloaded yt-dlp is not runnable', {
      dest,
      status: check.status,
      freeMb: freeMb(tmpDir),
      detail,
    });
    try {
      fs.unlinkSync(dest);
    } catch {
      /* nothing to remove */
    }
    return configured;
  }
  config.ytdlpPath = dest;
  logger?.info?.('yt-dlp downloaded', { dest });
  return dest;
}

module.exports = {
  ensureYtDlp,
  assetFor,
  cleanTmpDir,
  pickTmpDir,
  freeMb,
  makeProcessTmp,
  removeTmpDir,
  envWithTmp,
  PROCESS_TMP_PREFIX,
};
