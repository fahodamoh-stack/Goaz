'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { root } = require('../src/utils/config');

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

let failed = 0;
for (const file of walk(root)) {
  try {
    new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file });
    console.log(`OK   ${path.relative(root, file)}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${path.relative(root, file)}: ${err.message}`);
  }
}
if (failed) process.exit(1);
console.log('All JavaScript files parse successfully.');
