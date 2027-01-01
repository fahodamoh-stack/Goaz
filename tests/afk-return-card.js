'use strict';

// The AFK return card: rank-card layout, Arabic durations, and a jump button to
// the message that mentioned the member.
const assert = require('assert');
const { welcomeBackCard } = require('../src/systems/afk');

let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log(`ok ${n} - ${name}`); };

const rec = {
  since: Date.now() - (3600 + 26 * 60 + 44) * 1000,
  reason: 'مشغول',
  queue: [
    { messageId: 'm1', fromName: 'Omar', channelId: 'c1', content: 'فينك', at: Date.now() - 300000 },
    { messageId: 'm2', fromName: 'Salma', channelId: 'c2', content: 'محتاجينك', at: Date.now() - 120000 },
  ],
};
const payload = welcomeBackCard({}, { rec, guild: { id: 'g1', name: 'GLORY' }, mention: '<@u1>' });
const json = payload.components[0].toJSON();
const texts = json.components.filter((c) => c.type === 10).map((c) => c.content);
const rows = json.components.filter((c) => c.type === 9).map((c) => [c.components[0].content, c.accessory.label]);
const buttons = json.components.filter((c) => c.type === 1).flatMap((c) => c.components);

check('it is a Components V2 container with no files', () => {
  assert.strictEqual(payload.flags, 1 << 15);
  assert.strictEqual(json.type, 17);
  assert.ok(!payload.files || payload.files.length === 0);
});

check('the title is the house title and the subtitle carries the mention only', () => {
  assert.strictEqual(texts[0].replace(/\u200E/g, ''), '## Welcome back');
  assert.strictEqual(texts[1], '-# <@u1>');
});

check('the duration reads in full, once', () => {
  const durationRow = rows.find((r) => r[0] === '**Away for**');
  assert.ok(durationRow, 'no duration row');
  assert.strictEqual(durationRow[1], '1 hour 26 minutes 44 seconds');
  assert.ok(!/\d+[hms]\b/.test(durationRow[1]), 'shorthand units came back');
  assert.strictEqual(texts.filter((t) => t.includes('1 hour 26')).length, 0, 'duration repeated outside its row');
});

check('the missed messages are one line each', () => {
  // A row carries a left-to-right mark so it starts at the left edge like the
  // pill rows; the words are what this check is about.
  const plain = texts.map((t) => t.replace(/\u200E/g, ''));
  assert.ok(plain.includes('**Omar** — <#c1> فينك'));
  assert.ok(plain.includes('**Salma** — <#c2> محتاجينك'));
});

check('the jump button points at the last mention and is Arabic', () => {
  assert.strictEqual(buttons.length, 1);
  assert.strictEqual(buttons[0].label, 'Go to message');
  assert.strictEqual(buttons[0].url, 'https://discord.com/channels/g1/c2/m2');
});

console.log(`\n${n} checks passed`);
