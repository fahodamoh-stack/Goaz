'use strict';

// The shared admin result card: Arabic title, one fact per line, no English key
// leaking into the title and no empty body.
const assert = require('assert');
const { resultEmbed } = require('../src/utils/reply');

let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log(`ok ${n} - ${name}`); };

const message = { author: { username: 'fahd' } };

check('the title is Arabic for a known command', () => {
  const e = resultEmbed(message, 'اتعمل', 'ban').toJSON();
  assert.strictEqual(e.title, 'حظر');
});

check('multi-line text stays one fact per line', () => {
  const e = resultEmbed(message, 'العضو · @x\nالسبب · سبام\nالمدة · ساعتين', 'timeout').toJSON();
  assert.strictEqual(e.description, 'العضو · @x\nالسبب · سبام\nالمدة · ساعتين');
});

check('an empty body never posts an empty card', () => {
  const e = resultEmbed(message, '', 'kick').toJSON();
  assert.strictEqual(e.description, 'تم.');
});

check('no Latin title for the admin keys we convert', () => {
  const keys = ['ban', 'unban', 'kick', 'timeout', 'mute', 'warn', 'warns', 'clear', 'slow', 'lock', 'unlock', 'role', 'purge'];
  for (const key of keys) {
    const title = resultEmbed(message, 'x', key).toJSON().title;
    assert.ok(!/[A-Za-z]/.test(title), `latin title for ${key}: ${title}`);
  }
});

console.log(`\n${n} checks passed`);
