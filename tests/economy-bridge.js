'use strict';
// Regression tests: the 777 wallet bridge and coin admin argument parsing.
const fs = require('fs');
const os = require('os');
const path = require('path');
// Isolate the SQLite database: these tests must never touch data/777.db.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-777-bridge-'));
process.env.GLORY_777_DB_PATH = path.join(tmpDir, '777.db');
process.env.GLORY_DISABLE_DATA_BACKUP = '1';
process.on('exit', () => {
  try {
    require('../src/bot777/database/db').closeDatabase();
  } catch (_) {
    /* already closed */
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
});
const { test, eq, assert, run } = require('./helpers/harness');
const { Coins } = require('../src/systems/coins');
const { parseTargetAmount } = require('../src/bot777/utils/coinAdmin');
const db = require('../src/bot777/database/db');
const bot777 = require('../src/bot777');

const data = {};
const store = {
  getPath: (k, d) => (k in data ? data[k] : d),
  setPath: (k, v) => {
    data[k] = v;
  },
};
const coins = new Coins(store);
bot777.configureBridge({ coins, store, guildId: 'g' });

test('a negative addCoins charges the wallet', () => {
  coins.set('g', 'u', 1000);
  db.addCoins('u', -300);
  eq(coins.balance('g', 'u'), 700);
});

test('removeCoins reports what was taken', () => {
  coins.set('g', 'u', 100);
  eq(db.removeCoins('u', 250), { taken: 100, balance: 0 });
});

test('addcoins <id> without an amount does not use the ID as the amount', () => {
  const message = { mentions: { users: { first: () => undefined } } };
  assert(Number.isNaN(parseTargetAmount(message, ['123456789012345678']).amount));
  eq(parseTargetAmount(message, ['123456789012345678', '50']).amount, 50);
  eq(parseTargetAmount(message, ['50', '123456789012345678']).amount, 50);
});

run('economy bridge tests');
