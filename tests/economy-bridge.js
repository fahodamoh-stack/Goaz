'use strict';
// Regression tests: the 777 wallet bridge and coin admin argument parsing.
const fs = require('fs');
const path = require('path');
const { test, eq, assert, run } = require('./helpers/harness');
const { Coins } = require('../src/systems/coins');
const { parseTargetAmount } = require('../src/bot777/utils/coinAdmin');
const db = require('../src/bot777/database/db');
const bot777 = require('../src/bot777');

const data = {};
const store = { getPath: (k, d) => (k in data ? data[k] : d), setPath: (k, v) => { data[k] = v; } };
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
