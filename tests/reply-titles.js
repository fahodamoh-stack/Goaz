'use strict';

// Pins the house-style titles on the shared result card, so a command
// confirmation never posts a bare English key as its title.
const assert = require('assert');
const { titleFor, AR_TITLES } = require('../src/utils/reply');

let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log(`ok ${n} - ${name}`); };

check('known keys get an Arabic title', () => {
  assert.strictEqual(titleFor('afk'), 'الغياب');
  assert.strictEqual(titleFor('warn'), 'إنذار');
  assert.strictEqual(titleFor('shop'), 'المتجر');
  assert.strictEqual(titleFor('tickets'), 'التيكتس');
});

check('matching is case-insensitive', () => {
  assert.strictEqual(titleFor('AFK'), 'الغياب');
});

check('an unknown key falls back to itself, never to an empty title', () => {
  assert.strictEqual(titleFor('newthing'), 'newthing');
  assert.strictEqual(titleFor(), 'تم');
});

check('no Arabic title is empty and none carries Latin letters', () => {
  for (const [key, value] of Object.entries(AR_TITLES)) {
    assert.ok(value && value.trim().length, `empty title for ${key}`);
    assert.ok(!/[A-Za-z]/.test(value), `latin letters in ${key} → ${value}`);
  }
});

console.log(`\n${n} checks passed`);
