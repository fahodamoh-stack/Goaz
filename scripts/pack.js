'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');
const out = path.join(distDir, 'GloryBot-clean.zip');

const EXCLUDE_DIRS = new Set(['.git', 'node_modules', 'data', 'dist']);
const EXCLUDE_FILES = new Set(['.env']);
const EXCLUDE_SUFFIXES = ['.log'];
const EXCLUDE_NAMES = new Set(['bot_output.txt', 'CHAT-SUMMARY.md']);

function shouldExclude(rel) {
  const parts = rel.split(/[\\/]+/);
  if (parts.some((p) => EXCLUDE_DIRS.has(p))) return true;
  const base = parts[parts.length - 1];
  if (EXCLUDE_FILES.has(base)) return true;
  if (EXCLUDE_NAMES.has(base)) return true;
  if (EXCLUDE_SUFFIXES.some((s) => base.endsWith(s))) return true;
  // never include any .env.* except example
  if (base.startsWith('.env') && base !== '.env.example') return true;
  return false;
}

function walk(dir, outList) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    const rel = path.relative(root, full);
    if (shouldExclude(rel)) continue;
    if (ent.isDirectory()) walk(full, outList);
    else if (ent.isFile()) outList.push(rel);
  }
}

function main() {
  fs.mkdirSync(distDir, { recursive: true });
  if (fs.existsSync(out)) fs.unlinkSync(out);

  const files = [];
  walk(root, files);
  files.sort();

  // Safety check: never pack secrets.
  const forbidden = files.filter((f) => shouldExclude(f) || path.basename(f) === '.env');
  if (forbidden.length) {
    console.error('Refusing to pack forbidden files:', forbidden);
    process.exit(1);
  }

  if (process.platform === 'win32') {
    // Use PowerShell Compress-Archive via a temp staging dir.
    const stage = path.join(distDir, '_stage');
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage, { recursive: true });
    for (const rel of files) {
      const src = path.join(root, rel);
      const dest = path.join(stage, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    }
    const cmd = `Compress-Archive -Path '${stage.replace(/'/g, "''")}\\*' -DestinationPath '${out.replace(/'/g, "''")}' -Force`;
    const r = spawnSync('powershell', ['-NoProfile', '-Command', cmd], { stdio: 'inherit' });
    fs.rmSync(stage, { recursive: true, force: true });
    if (r.status !== 0) process.exit(r.status || 1);
  } else {
    // Use system zip.
    const args = ['-r', out, ...files];
    const r = spawnSync('zip', args, { cwd: root, stdio: 'inherit' });
    if (r.status !== 0) {
      console.error('zip command failed. Install zip or run on Windows.');
      process.exit(r.status || 1);
    }
  }

  console.log(`Packed ${files.length} files -> ${path.relative(root, out)}`);
}

main();
