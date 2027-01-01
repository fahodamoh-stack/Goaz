'use strict';

// The emoji set's logic, checked without Discord and without the network:
// the plan, the skip-by-name rule, the config write and the idempotency.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const emojiSet = require('../src/systems/emojiSet');

const ROOT = path.join(__dirname, '..');
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  process.stdout.write(`  ok  ${name}\n`);
};

const real = emojiSet.readSet(ROOT);

check('the shipped set reads in names.txt order', () => {
  assert.ok(real.files.length >= 30, `found ${real.files.length}`);
  assert.strictEqual(real.files[0].name, 'goaz_member');
  assert.ok(real.files.every((f) => f.bytes > 0 && f.bytes < emojiSet.MAX_BYTES));
});

check('nothing to create when every name already exists', () => {
  const existing = new Map(real.files.map((f, i) => [f.name, `90000${i}`]));
  const plan = emojiSet.plan({ files: real.files, existing, emojis: {} });
  assert.strictEqual(plan.create.length, 0);
  assert.strictEqual(plan.skip.length, real.files.length);
  assert.strictEqual(plan.keys.length, real.files.length);
});

check('a second run writes nothing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goaz-emoji-'));
  fs.cpSync(path.join(ROOT, 'assets', 'emojis', 'goaz'), path.join(tmp, 'assets', 'emojis', 'goaz'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'config.json'), `${JSON.stringify({ emojis: { coins: '1' } }, null, 2)}\n`);
  const first = emojiSet.writeConfig(tmp, [
    { name: 'goaz_coins', key: 'coins', id: '111' },
    { name: 'goaz_wallet', key: 'wallet', id: '222' },
  ]);
  assert.strictEqual(first.changed, 2);
  const second = emojiSet.writeConfig(tmp, [
    { name: 'goaz_coins', key: 'coins', id: '111' },
    { name: 'goaz_wallet', key: 'wallet', id: '222' },
  ]);
  assert.strictEqual(second.changed, 0);
  const written = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  assert.strictEqual(written.emojis.coins, '111');
  assert.strictEqual(written.emojis.wallet, '222');
  assert.ok(!fs.existsSync(path.join(tmp, 'config.json.tmp')), 'no temp file left behind');
  fs.rmSync(tmp, { recursive: true, force: true });
});

check('keys land on the names the cards read', () => {
  assert.strictEqual(emojiSet.keyFor('goaz_member'), 'member');
  assert.strictEqual(emojiSet.keyFor('goaz_level'), 'marker');
  assert.strictEqual(emojiSet.keyFor('goaz_tier'), 'statusIcon');
  assert.strictEqual(emojiSet.keyFor('goaz_coins'), 'coins');
  assert.strictEqual(emojiSet.keyFor('goaz_bag'), 'shopRoles');
  assert.strictEqual(emojiSet.keyFor('goaz_wallet'), 'wallet');
});

check('a file over the size limit is refused, not uploaded', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goaz-emoji-'));
  const dir = path.join(tmp, 'assets', 'emojis', 'goaz');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'names.txt'), 'goaz_big\ngoaz_ok\n');
  fs.writeFileSync(path.join(dir, 'goaz_big.png'), Buffer.alloc(emojiSet.MAX_BYTES + 1));
  fs.writeFileSync(path.join(dir, 'goaz_ok.png'), Buffer.alloc(2048));
  const set = emojiSet.readSet(tmp);
  assert.deepStrictEqual(set.files.map((f) => f.name), ['goaz_ok']);
  assert.ok(set.problems.some((p) => p.includes('256 KB')));
  fs.rmSync(tmp, { recursive: true, force: true });
});


// The upload path itself, against a fake application emoji manager: the first
// run creates the set and writes the ids, the second creates nothing.
function fakeClient() {
  const set = new Map();
  let next = 880000000000000000n;
  return {
    created: 0,
    application: {
      emojis: {
        cache: set,
        fetch: async () => set,
        create: async ({ name }) => {
          const emoji = { id: String(next), name };
          next += 1n;
          set.set(emoji.id, emoji);
          return emoji;
        },
      },
    },
  };
}

(async () => {
  const result = await emojiSet.run({
    client: fakeClient(),
    config: { emojis: {} },
    rootDir: ROOT,
    apply: false,
  });
  assert.ok(result.ok);
  assert.strictEqual(result.created.length, 0);
  assert.strictEqual(result.written, 0);
  assert.strictEqual(result.keys.length, real.files.length);
  passed += 1;
  process.stdout.write('  ok  a dry run creates nothing and writes nothing\n');

  // A whole run, twice, on a copy of the set: the second run must create
  // nothing and write nothing.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goaz-emoji-'));
  fs.cpSync(path.join(ROOT, 'assets', 'emojis', 'goaz'), path.join(tmp, 'assets', 'emojis', 'goaz'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'config.json'), `${JSON.stringify({ emojis: { coins: '1' } }, null, 2)}\n`);
  const client = fakeClient();
  const config = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  const first = await emojiSet.run({ client, config, rootDir: tmp, apply: true });
  assert.strictEqual(first.created.length, 30);
  assert.strictEqual(first.skipped.length, 0);
  assert.strictEqual(first.written, 30);
  const onDisk = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  assert.strictEqual(onDisk.emojis.member, first.created.find((c) => c.name === 'goaz_member').id);
  assert.strictEqual(onDisk.emojis.wallet, first.created.find((c) => c.name === 'goaz_wallet').id);
  assert.ok(onDisk.emojis.coins !== '1', 'the balance key now points at the new coin');

  const second = await emojiSet.run({ client, config, rootDir: tmp, apply: true });
  assert.strictEqual(second.created.length, 0);
  assert.strictEqual(second.skipped.length, 30);
  assert.strictEqual(second.written, 0);
  fs.rmSync(tmp, { recursive: true, force: true });
  passed += 1;
  process.stdout.write('  ok  a whole run creates 30 and a repeat creates none\n');
  process.stdout.write(`\nemoji set: ${passed} checks passed\n`);
})().catch((err) => {
  process.stderr.write(`emoji set: ${err.message}\n`);
  process.exit(1);
});
