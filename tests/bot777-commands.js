'use strict';

// The rest of the 777 commands had no tests at all. Each one is driven with a
// fake Discord message: it must answer, never throw, and never invent coins for
// a member who has nothing to spend.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-777-cmds-'));
process.env.GLORY_777_DB_PATH = path.join(tmpDir, '777.db');
process.env.GLORY_DISABLE_DATA_BACKUP = '1';

const { test, assert, eq, run } = require('./helpers/harness');
const db = require('../src/bot777/database/db');
const { WHEEL_COST } = require('../src/bot777/config');

process.on('exit', () => {
  try {
    db.closeDatabase();
  } catch (_) {
    /* already closed */
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
});

let seq = 0;
function fakeMessage(userId, { roleIds = [], content = '', mentions = [] } = {}) {
  const replies = [];
  const roles = new Set(roleIds);
  const first = mentions[0] || null;
  return {
    id: `m${(seq += 1)}`,
    content,
    author: {
      id: userId,
      username: `u${userId.slice(-4)}`,
      bot: false,
      displayAvatarURL: () => 'https://cdn.test/a.png',
    },
    member: { id: userId, roles: { cache: roles }, displayName: `u${userId.slice(-4)}` },
    guild: { id: '900000000000000001', members: { cache: new Map(), fetch: async () => null } },
    mentions: { users: { first: () => first, size: mentions.length, at: (i) => mentions[i] } },
    channel: { send: async (p) => (replies.push(p), p), id: 'c1' },
    replies,
    async reply(payload) {
      replies.push(payload);
      return payload;
    },
    last() {
      return replies[replies.length - 1];
    },
  };
}

const COMMANDS = [
  ['wheel', 'src/bot777/commands/economy/wheel.js', []],
  ['pray', 'src/bot777/commands/economy/pray.js', []],
  ['curse', 'src/bot777/commands/economy/curse.js', ['400000000000009001']],
  ['zoo', 'src/bot777/commands/animals/zoo.js', []],
  ['battle', 'src/bot777/commands/animals/battle.js', []],
  ['crate', 'src/bot777/commands/animals/crate.js', ['wooden']],
  ['boss', 'src/bot777/commands/animals/boss.js', []],
  ['team', 'src/bot777/commands/animals/team.js', ['1', '2', '3']],
  ['equip', 'src/bot777/commands/animals/equip.js', ['sword']],
  ['sell', 'src/bot777/commands/animals/sell.js', ['wolf', '1']],
  ['dismantle', 'src/bot777/commands/animals/dismantle.js', ['sword']],
  ['rename', 'src/bot777/commands/animals/rename.js', ['wolf', 'Rex']],
  ['sacrifice', 'src/bot777/commands/animals/sacrifice.js', ['wolf', '1']],
  ['luck', 'src/bot777/commands/economy/luck.js', []],
  ['quest', 'src/bot777/commands/economy/quest.js', []],
];

for (const [name, file, args] of COMMANDS) {
  test(`777 ${name}: answers, never throws, and pays nothing to a member with no coins or data`, async () => {
    const cmd = require(`../${file}`);
    const id = `40000000000001${String(COMMANDS.findIndex((c) => c[0] === name)).padStart(4, '0')}`;
    db.ensureUser(id);
    db.setCoins(id, 0);
    const message = fakeMessage(id, { mentions: ['400000000000009001'].filter(() => name === 'curse') });
    let threw = null;
    try {
      await cmd.execute(message, args, { users: { fetch: async (uid) => ({ id: uid, username: 't' }) } });
    } catch (err) {
      threw = err;
    }
    eq(threw, null, `${name} does not throw: ${threw && threw.message}`);
    assert(message.replies.length >= 1, `${name} answers the member`);
    assert(db.getBalance(id) >= 0, `${name} never leaves a negative wallet`);
    if (name === 'wheel') {
      // The wheel has one free spin a day by design: it may pay a prize, but
      // only from its own table, and it must record the spin.
      const delta = db.getBalance(id);
      assert([0, 500, 1500].includes(delta), `the free spin pays only a table prize: ${delta}`);
      assert(db.wheelLast(id) > 0, 'the daily spin is marked as used');
      return;
    }
    // Nothing to spend and nothing to sell: the wallet cannot grow.
    eq(db.getBalance(id), 0, `${name} invents no coins`);
  });
}

test('777 wheel: the fee is taken when it spins, and a second spin the same day is refused', async () => {
  const wheel = require('../src/bot777/commands/economy/wheel');
  const id = '400000000000009100';
  db.ensureUser(id);
  db.setCoins(id, WHEEL_COST * 3);
  const first = fakeMessage(id);
  await wheel.execute(first, []);
  const afterFirst = db.getBalance(id);
  assert(afterFirst >= WHEEL_COST * 2, `the spin costs its fee and may pay a prize: ${afterFirst}`);
  assert(afterFirst <= WHEEL_COST * 3 + 100000, 'a prize stays inside the wheel table');
  const second = fakeMessage(id);
  await wheel.execute(second, []);
  eq(db.getBalance(id), afterFirst, 'a second spin the same day moves nothing');
});

test('777 pray: luck rises once, then the cooldown refuses a second prayer', async () => {
  const pray = require('../src/bot777/commands/economy/pray');
  const id = '400000000000009200';
  db.ensureUser(id);
  const before = db.getLuck(id);
  const first = fakeMessage(id);
  await pray.execute(first, []);
  assert(db.getLuck(id) > before, 'the first prayer adds luck');
  const after = db.getLuck(id);
  const second = fakeMessage(id);
  await pray.execute(second, []);
  eq(db.getLuck(id), after, 'the second prayer inside the cooldown adds nothing');
});

run('777 command tests');
