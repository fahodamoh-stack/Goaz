'use strict';

// Syntax-checks every JavaScript file in the project (node --check) and validates config.json.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SKIP = new Set(['node_modules', '.git', 'data', 'assets']);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function main() {
  const files = walk(ROOT);
  let failed = 0;
  for (const file of files) {
    const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (r.status !== 0) {
      failed += 1;
      console.error(`FAIL ${path.relative(ROOT, file)}\n${r.stderr}`);
    }
  }
  const { loadConfig, validateConfig } = require('../src/utils/config');
  const problems = validateConfig(loadConfig(ROOT));
  for (const p of problems) {
    failed += 1;
    console.error(`FAIL config.json: ${p}`);
  }
  console.log(`checked ${files.length} JavaScript files, ${failed} problem(s)`);
  process.exit(failed ? 1 : 0);
}

main();
