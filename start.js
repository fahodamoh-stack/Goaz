'use strict';

// Hosting launcher (set MAIN_FILE=start.js in the panel): pulls the latest
// code from GitHub on EVERY start, then boots the bot. Files that must
// survive updates (.env, data/, node_modules/, the Lavalink jar/plugins)
// are never overwritten. Any update failure is non-fatal: the bot simply
// boots with the code already on disk. Disable with GLORY_AUTO_UPDATE=0.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = __dirname;

function isPreservedPath(rel) {
  const norm = String(rel || '').split('\\').join('/');
  if (norm === '.env') return true;
  if (norm.startsWith('data/')) return true;
  if (norm.startsWith('node_modules/')) return true;
  if (norm.startsWith('.git/')) return true;
  if (norm === 'lavalink/Lavalink.jar') return true;
  if (norm.startsWith('lavalink/plugins/')) return true;
  if (norm === 'lavalink/autostart.log') return true;
  return false;
}

// Minimal ZIP reader (central-directory based; stored + deflate entries).
function parseZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 66000; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip file (no end of central directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n += 1) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = Buffer.from(comp);
    else if (method === 8) data = zlib.inflateRawSync(comp);
    else throw new Error(`unsupported zip method ${method} for ${name}`);
    entries.push({ name, data });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readDotEnv() {
  try {
    const text = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch (_) { /* no .env yet — index.js will report the missing token */ }
}

async function selfUpdate() {
  readDotEnv();
  if (process.env.GLORY_AUTO_UPDATE === '0') return;
  const repo = process.env.GLORY_UPDATE_REPO || 'fahodamoh-stack/Goaz';
  const branch = process.env.GLORY_UPDATE_BRANCH || 'main';
  const token = process.env.GITHUB_TOKEN || '';
  const url = token
    ? `https://api.github.com/repos/${repo}/zipball/${branch}`
    : `https://codeload.github.com/${repo}/zip/refs/heads/${branch}`;
  console.log('[update] checking GitHub for the latest code...');
  const res = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': 'GloryBot-Updater',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const zip = Buffer.from(await res.arrayBuffer());
  const entries = parseZip(zip);
  let written = 0;
  let skipped = 0;
  for (const entry of entries) {
    const rel = entry.name.split('/').slice(1).join('/').split('\\').join('/');
    if (!rel || rel.includes('..')) continue;
    if (isPreservedPath(rel)) {
      skipped += 1;
      continue;
    }
    const dest = path.join(ROOT, ...rel.split('/'));
    if (entry.name.endsWith('/')) {
      fs.mkdirSync(dest, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    let same = false;
    try {
      same = fs.readFileSync(dest).equals(entry.data);
    } catch (_) { /* new file */ }
    if (same) {
      skipped += 1;
      continue;
    }
    fs.writeFileSync(dest, entry.data);
    written += 1;
  }
  console.log(`[update] done: ${written} file(s) updated, ${skipped} unchanged/preserved`);
}

if (require.main === module) {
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

module.exports = { parseZip, isPreservedPath, selfUpdate };
