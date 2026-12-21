'use strict';

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { spawnSync } = require('node:child_process');

function exists(p) {
  try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; }
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const file = fs.createWriteStream(dest);
    const get = (u) => {
      https.get(u, { headers: { 'User-Agent': 'glory-bot' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return get(res.headers.location);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} for ${u}`));
        }
        res.pipe(file);
        file.on('finish', () => file.close(resolve));
      }).on('error', (err) => {
        try { file.close(); fs.unlinkSync(dest); } catch {}
        reject(err);
      });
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

async function ensureYtDlp(config, logger) {
  const configured = config.ytdlpPath || 'yt-dlp';
  // If an explicit path exists, use it.
  if (path.isAbsolute(configured) && exists(configured)) return configured;
  // If command is on PATH, keep it.
  const probe = spawnSync(configured, ['--version'], { stdio: 'ignore', shell: process.platform === 'win32' });
  if (!probe.error && probe.status === 0) return configured;

  // Download a local binary into data/bin.
  const binDir = path.join(config.databaseDir || path.join(config.root || process.cwd(), 'data'), 'bin');
  const name = assetFor();
  const dest = path.join(binDir, name);
  if (exists(dest)) {
    config.ytdlpPath = dest;
    return dest;
  }

  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${name}`;
  logger?.warn?.('yt-dlp not found; downloading local binary', { url, dest });
  await download(url, dest);
  if (process.platform !== 'win32') {
    try { fs.chmodSync(dest, 0o755); } catch {}
  }
  // Fail early with a clear message instead of a 127 at the first song.
  const check = spawnSync(dest, ['--version'], { stdio: 'ignore' });
  if (check.error || check.status !== 0) {
    logger?.error?.('downloaded yt-dlp is not runnable', { dest, status: check.status });
  }
  config.ytdlpPath = dest;
  logger?.info?.('yt-dlp downloaded', { dest });
  return dest;
}

module.exports = { ensureYtDlp, assetFor };
