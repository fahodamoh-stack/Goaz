'use strict';

// A ranking that includes a member who has left the server must not print a
// placeholder name and must not skip a rank number.
const assert = require('assert');
const { rankedRows } = require('../src/utils/ranking');

let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log(`ok ${n} - ${name}`); };

const names = new Map([
  ['u1', 'Omar'],
  ['u3', 'Salma'],
  ['u4', 'Youssef'],
]);
const entries = [
  { userId: 'u1', balance: 6400 },
  { userId: 'u2', balance: 5210 }, // left the server: no name
  { userId: 'u3', balance: 4800 },
  { userId: 'u4', balance: 3900 },
];

check('the departed member is skipped', () => {
  const rows = rankedRows(entries, { nameOf: (e) => names.get(e.userId) || null });
  assert.deepStrictEqual(rows.map((r) => r.name), ['Omar', 'Salma', 'Youssef']);
});

check('numbering stays continuous with no gaps', () => {
  const rows = rankedRows(entries, { nameOf: (e) => names.get(e.userId) || null });
  assert.deepStrictEqual(rows.map((r) => r.rank), [1, 2, 3]);
});

check('no row is ever named Unknown or empty', () => {
  const rows = rankedRows(entries, { nameOf: (e) => names.get(e.userId) || null });
  for (const row of rows) {
    assert.ok(row.name && row.name.trim().length, 'empty name');
    assert.ok(!/unknown/i.test(row.name), `placeholder name: ${row.name}`);
  }
});

check('the limit counts real rows, not skipped ones', () => {
  const rows = rankedRows(entries, { nameOf: (e) => names.get(e.userId) || null, limit: 2 });
  assert.deepStrictEqual(rows.map((r) => r.name), ['Omar', 'Salma']);
  assert.deepStrictEqual(rows.map((r) => r.rank), [1, 2]);
});

check('an empty or missing list yields no rows', () => {
  assert.deepStrictEqual(rankedRows([], { nameOf: () => 'x' }), []);
  assert.deepStrictEqual(rankedRows(undefined, { nameOf: () => 'x' }), []);
});

console.log(`\n${n} checks passed`);
