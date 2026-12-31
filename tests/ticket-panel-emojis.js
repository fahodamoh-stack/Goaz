'use strict';

// Pins the ticket panel body: one line per type, its emoji from his set first
// (or the Unicode fallback), the label, then the type's own description.
const assert = require('assert');
const { panelTypeLines } = require('../src/tickets/tickets');

let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log(`ok ${n} - ${name}`); };

const opts = [
  { label: 'دعم فني', value: 'support', emoji: '<:support:999>', description: 'مشكلة محتاجة مساعدة' },
  { label: 'استفسار', value: 'question', emoji: '❓', description: 'سؤال عن السيرفر' },
  { label: 'شكوى', value: 'complaint', description: 'شكوى على عضو' },
];

check('one line per type', () => {
  assert.strictEqual(panelTypeLines(opts).length, 3);
});

check('the emoji leads the line, from his set when there is one', () => {
  assert.strictEqual(panelTypeLines(opts)[0], '<:support:999> **دعم فني** · مشكلة محتاجة مساعدة');
  assert.strictEqual(panelTypeLines(opts)[1], '❓ **استفسار** · سؤال عن السيرفر');
});

check('a type with no emoji keeps its line clean', () => {
  assert.strictEqual(panelTypeLines(opts)[2], '**شكوى** · شكوى على عضو');
});

check('missing description does not leave a dangling separator', () => {
  assert.strictEqual(panelTypeLines([{ label: 'شراكة', emoji: '🤝' }])[0], '🤝 **شراكة**');
});

check('an empty list yields no lines', () => {
  assert.deepStrictEqual(panelTypeLines([]), []);
});

console.log(`\n${n} checks passed`);
