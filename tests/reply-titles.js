'use strict';

// Pins the house-style titles on the shared result card, so a command
// confirmation never posts a bare English key as its title.
const assert = require('assert');
const { titleFor, AR_TITLES } = require('../src/utils/reply');

let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log(`ok ${n} - ${name}`); };

check('known keys get their title', () => {
  assert.strictEqual(titleFor('afk'), 'Away');
  assert.strictEqual(titleFor('warn'), 'Warning');
  assert.strictEqual(titleFor('shop'), 'Shop');
  assert.strictEqual(titleFor('tickets'), 'Tickets');
});

check('matching is case-insensitive', () => {
  assert.strictEqual(titleFor('AFK'), 'Away');
});

check('an unknown key falls back to itself, never to an empty title', () => {
  assert.strictEqual(titleFor('newthing'), 'newthing');
  assert.strictEqual(titleFor(), 'Done');
});

check('no title is empty and none carries Arabic', () => {
  for (const [key, value] of Object.entries(AR_TITLES)) {
    assert.ok(value && value.trim().length, `empty title for ${key}`);
    assert.ok(!/[\u0600-\u06FF]/.test(value), `Arabic letters in ${key} → ${value}`);
  }
});

console.log(`\n${n} checks passed`);
