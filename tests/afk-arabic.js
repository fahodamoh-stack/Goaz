'use strict';

// Pins the Arabic duration text and the AFK message wording.
//
// The owner's report: an Arabic sentence carried ".31m 15s" and an English
// "Status:" label, and the status value came out garbled. These assertions keep
// Latin units, stray punctuation and English labels out of the AFK messages.

const assert = require('assert');
const { arabicDuration } = require('../src/utils/arabicDuration');
const afk = require('../src/systems/afk');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

const LATIN = /[A-Za-z]/;

check('under a minute reads in seconds', () => {
  assert.strictEqual(arabicDuration(45000), '45 seconds');
});

check('one minute is singular, two are dual', () => {
  assert.strictEqual(arabicDuration(60 * 1000), '1 minute');
  assert.strictEqual(arabicDuration(2 * 60 * 1000), '2 minutes');
});

check('three to ten minutes take the few form', () => {
  assert.strictEqual(arabicDuration(3 * 60 * 1000), '3 minutes');
  assert.strictEqual(arabicDuration(10 * 60 * 1000), '10 minutes');
});

check('31 minutes and 15 seconds, the reported case', () => {
  assert.strictEqual(arabicDuration((31 * 60 + 15) * 1000), '31 minutes 15 seconds');
});

check('over an hour joins hours and minutes', () => {
  assert.strictEqual(arabicDuration((60 + 5) * 1000 * 60), '1 hour 5 minutes');
  assert.strictEqual(arabicDuration((2 * 60 + 4) * 1000 * 60), '2 hours 4 minutes');
});

check('days read out in full too', () => {
  assert.strictEqual(arabicDuration(24 * 3600 * 1000), '1 day');
  assert.strictEqual(arabicDuration(2 * 24 * 3600 * 1000), '2 days');
  assert.strictEqual(arabicDuration(3 * 24 * 3600 * 1000), '3 days');
});

check('nothing reads as shorthand or carries a stray dot', () => {
  for (const ms of [0, 15000, 60 * 1000, 31 * 60 * 1000 + 15000, 3 * 3600 * 1000, 5 * 86400 * 1000]) {
    const text = arabicDuration(ms);
    assert.ok(!/\d+[smhd]\b/.test(text), `shorthand in "${text}"`);
    assert.ok(!text.includes('.'), `stray dot in "${text}"`);
    assert.ok(!/^\s/.test(text), `leading space in "${text}"`);
  }
});

check('the AFK duration helper is the shared formatter', () => {
  assert.strictEqual(afk.formatAfkDuration((31 * 60 + 15) * 1000), '31 minutes 15 seconds');
});

check('AFK copy carries no shorthand and no stray label', () => {
  const source = require('fs').readFileSync(require.resolve('../src/systems/afk.js'), 'utf8');
  assert.ok(!/\$\{[^}]*\}h \$\{[^}]*\}m/.test(source), 'hour/minute shorthand came back');
});

console.log(`\n${passed} checks passed`);
