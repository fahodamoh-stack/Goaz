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
  assert.strictEqual(arabicDuration(45000), '45 ثانية');
});

check('one minute is singular, two are dual', () => {
  assert.strictEqual(arabicDuration(60 * 1000), 'دقيقة');
  assert.strictEqual(arabicDuration(2 * 60 * 1000), 'دقيقتين');
});

check('three to ten minutes take the few form', () => {
  assert.strictEqual(arabicDuration(3 * 60 * 1000), '3 دقائق');
  assert.strictEqual(arabicDuration(10 * 60 * 1000), '10 دقائق');
});

check('31 minutes and 15 seconds, the reported case', () => {
  assert.strictEqual(arabicDuration((31 * 60 + 15) * 1000), '31 دقيقة و 15 ثانية');
});

check('over an hour joins hours and minutes', () => {
  assert.strictEqual(arabicDuration((60 + 5) * 1000 * 60), 'ساعة و 5 دقائق');
  assert.strictEqual(arabicDuration((2 * 60 + 4) * 1000 * 60), 'ساعتين و 4 دقائق');
});

check('days read in Arabic too', () => {
  assert.strictEqual(arabicDuration(24 * 3600 * 1000), 'يوم');
  assert.strictEqual(arabicDuration(2 * 24 * 3600 * 1000), 'يومين');
  assert.strictEqual(arabicDuration(3 * 24 * 3600 * 1000), '3 أيام');
});

check('nothing reads Latin or carries a stray dot', () => {
  for (const ms of [0, 15000, 60 * 1000, 31 * 60 * 1000 + 15000, 3 * 3600 * 1000, 5 * 86400 * 1000]) {
    const text = arabicDuration(ms);
    assert.ok(!LATIN.test(text), `latin letters in "${text}"`);
    assert.ok(!text.includes('.'), `stray dot in "${text}"`);
    assert.ok(!/^\s/.test(text), `leading space in "${text}"`);
  }
});

check('the AFK duration helper is the shared Arabic formatter', () => {
  assert.strictEqual(afk.formatAfkDuration((31 * 60 + 15) * 1000), '31 دقيقة و 15 ثانية');
});

check('AFK copy carries no English label or shorthand', () => {
  const source = require('fs').readFileSync(require.resolve('../src/systems/afk.js'), 'utf8');
  assert.ok(!source.includes('Status:'), 'English Status: label came back');
  assert.ok(!/\$\{[^}]*\}h \$\{[^}]*\}m/.test(source), 'hour/minute shorthand came back');
  assert.ok(!/ is AFK/.test(source), 'English AFK sentence came back');
  assert.ok(!/Welcome back/.test(source), 'English welcome-back title came back');
});

console.log(`\n${passed} checks passed`);
