'use strict';

// The 777 game commands had no tests at all. These drive the commands directly
// with a fake Discord message, and check the wallet on both sides of each move.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-777-games-'));
process.env.GLORY_777_DB_PATH = path.join(tmpDir, '777.db');
process.env.GLORY_DISABLE_DATA_BACKUP = '1';

const { test, assert, eq, run } = require('./helpers/harness');
const db = require('../src/bot777/database/db');
const { HUNT_COST, DAILY_MIN, DAILY_MAX, DAILY_STREAK_BONUS, COIN_ADMIN_ROLE_ID } = require('../src/bot777/config');
const daily = require('../src/bot777/commands/economy/daily');
const hunt = require('../src/bot777/commands/animals/hunt');
const addcoins = require('../src/bot777/commands/economy/addcoins');
const setcoins = require('../src/bot777/commands/economy/setcoins');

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
function fakeMessage(userId, { roleIds = [], content = '' } = {}) {
  const replies = [];
  const roles = new Set(roleIds);
  return {
    id: `m${(seq += 1)}`,
    content,
    author: {
      id: userId,
      username: `u${userId.slice(-4)}`,
      bot: false,
      displayAvatarURL: () => 'https://cdn.test/a.png',
    },
    member: { id: userId, roles: { cache: roles } },
    guild: { id: '900000000000000001' },
    mentions: { users: { first: () => null } },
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

test('777daily: the first claim credits the wallet, the second is refused and changes nothing', async () => {
  const id = '400000000000000001';
  db.ensureUser(id);
  const before = db.getBalance(id);
  const first = fakeMessage(id);
  await daily.execute(first);
  const after = db.getBalance(id);
  const gained = after - before;
  assert(
    gained >= DAILY_MIN && gained <= DAILY_MAX + 10 * DAILY_STREAK_BONUS,
    `daily pays inside its range: ${gained}`,
  );
  assert(first.replies.length === 1, 'the member is answered');

  const second = fakeMessage(id);
  await daily.execute(second);
  eq(db.getBalance(id), after, 'a second claim the same day pays nothing');
  assert(JSON.stringify(second.last()).length > 0, 'and is answered with the cooldown message');
});

test('777hunt: refused without the cost, and charges exactly the cost when it runs', async () => {
  const poor = '400000000000000002';
  db.ensureUser(poor);
  db.setCoins(poor, HUNT_COST - 1);
  const broke = fakeMessage(poor);
  await hunt.execute(broke);
  eq(db.getBalance(poor), HUNT_COST - 1, 'a member without the fee keeps every coin');
  assert(JSON.stringify(broke.last()).length > 0, 'and is told why');

  const rich = '400000000000000003';
  db.ensureUser(rich);
  db.setCoins(rich, HUNT_COST + 100);
  const ok = fakeMessage(rich);
  await hunt.execute(ok);
  eq(db.getBalance(rich), 100, 'exactly the hunt cost is taken');
  assert(db.getAnimals(rich).length >= 1, 'and at least one animal was credited');
});

test('777 admin commands: a plain member cannot add or set coins', async () => {
  const target = '400000000000000004';
  const plain = '400000000000000005';
  db.ensureUser(target);
  db.ensureUser(plain);
  db.setCoins(target, 10);

  const add = fakeMessage(plain, { content: `777addcoins <@${target}> 5000` });
  add.mentions.users.first = () => ({ id: target, username: 't' });
  await addcoins.execute(add, ['<@' + target + '>', '5000'], {
    users: { fetch: async (id) => ({ id, username: 't' }) },
  });
  eq(db.getBalance(target), 10, 'addcoins by a plain member changes nothing');

  const set = fakeMessage(plain, { content: `777setcoins <@${target}> 9999` });
  set.mentions.users.first = () => ({ id: target, username: 't' });
  await setcoins.execute(set, ['<@' + target + '>', '9999'], {
    users: { fetch: async (id) => ({ id, username: 't' }) },
  });
  eq(db.getBalance(target), 10, 'setcoins by a plain member changes nothing');

  // The configured coin-admin role does open it, so the gate is not simply off.
  const admin = fakeMessage('400000000000000006', { roleIds: [COIN_ADMIN_ROLE_ID] });
  admin.mentions.users.first = () => ({ id: target, username: 't' });
  await addcoins.execute(admin, ['<@' + target + '>', '500'], {
    users: { fetch: async (id) => ({ id, username: 't' }) },
  });
  eq(db.getBalance(target), 510, 'the coin-admin role can still add coins');
});

run('777 game command tests');
