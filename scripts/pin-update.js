#!/usr/bin/env node
'use strict';

// Approves one commit for the boot updater.
//
//   node scripts/pin-update.js                  # pin whatever main points at now
//   node scripts/pin-update.js --ref <sha>      # pin an exact commit
//   node scripts/pin-update.js --ref <branch>   # resolve a branch, then pin it
//   node scripts/pin-update.js --print          # show the pin, write nothing
//
// It downloads the same archive start.js downloads, records the resolved
// commit and the archive's SHA-256 in data/.update-pin.json, and from then on
// the boot updater only ever runs that commit. Run it again to move forward.
//
// GITHUB_TOKEN (or the token in .env) is used when present, exactly like the
// updater itself.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parseZip, archiveCommitHint, readDotEnv, PIN_REL } = require('../start.js');

const ROOT = path.resolve(__dirname, '..');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  if (!next || next.startsWith('--')) return true;
  return next;
}

async function main() {
  const env = { ...process.env };
  readDotEnv(ROOT, env);
  const repo = String(arg('repo', env.GLORY_UPDATE_REPO || 'fahodamoh-stack/Goaz'));
  const ref = String(arg('ref', 'main'));
  const out = String(arg('out', path.join(ROOT, PIN_REL)));
  const printOnly = Boolean(arg('print', false));
  const token = env.GITHUB_TOKEN || '';
  const url = token
    ? `https://api.github.com/repos/${repo}/zipball/${encodeURIComponent(ref)}`
    : `https://codeload.github.com/${repo}/zip/${encodeURIComponent(ref)}`;

  console.log(`[pin] fetching ${repo}@${ref}`);
  const res = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': 'GloryBot-PinUpdate',
      Accept: 'application/zip, application/octet-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} while fetching the archive`);
  const zip = Buffer.from(await res.arrayBuffer());
  const entries = parseZip(zip);
  const commit = archiveCommitHint(entries);
  if (!commit) throw new Error('the archive does not name a commit folder; nothing pinned');
  const sha256 = crypto.createHash('sha256').update(zip).digest('hex');
  const pin = {
    commit,
    sha256,
    repo,
    ref,
    note: `approved ${new Date().toISOString()}`,
    pinnedAt: Date.now(),
  };
  if (printOnly) {
    console.log(JSON.stringify(pin, null, 2));
    return pin;
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(pin, null, 2));
  console.log(`[pin] ${commit.slice(0, 12)} (${zip.length} bytes, sha256 ${sha256.slice(0, 12)}...) -> ${out}`);
  console.log('[pin] the boot updater now only runs this commit. Run this script again to move forward.');
  return pin;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[pin] failed: ${err && err.message ? err.message : err}`);
    process.exit(1);
  });
}

module.exports = { main };
