'use strict';

// Regression tests for 777 transaction atomicity and the wallet bridge.
// The SQLite file is isolated in a temp folder before the DB module is loaded,
// so these tests never read or write data/777.db.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-777-atomic-'));
process.env.GLORY_777_DB_PATH = path.join(tmpDir, '777.db');
process.env.GLORY_DISABLE_DATA_BACKUP = '1';

const { test, assert, eq, run } = require('./helpers/harness');
const { Coins } = require('../src/systems/coins');
const db = require('../src/bot777/database/db');
const { HUNT_COST, WHEEL_COST, DAILY_MIN, DAILY_MAX, DAILY_STREAK_BONUS } = require('../src/bot777/config');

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

const DAY = 24 * 60 * 60 * 1000;

function makeBridge(guild = 'g') {
  const data = {};
  const store = {
    getPath: (k, d) => (k in data ? data[k] : d),
    setPath: (k, v) => {
      data[k] = v;
    },
  };
  const coins = new Coins(store);
  const bridge = {
    getBalance: (u) => coins.balance(guild, u),
    addCoins: (u, a) => {
      const n = Math.floor(Number(a) || 0);
      if (n < 0) return coins.remove(guild, u, -n).balance;
      return coins.add(guild, u, n);
    },
    removeCoins: (u, a) => {
      const r = coins.remove(guild, u, a);
      return { taken: r.removed, balance: r.balance };
    },
    setCoins: (u, a) => coins.set(guild, u, a),
  };
  return { coins, store, data, bridge, guild };
}

function fakeMessage(userId, opts = {}) {
  const replies = [];
  const handlers = {};
  const collector = {
    on(event, fn) {
      (handlers[event] = handlers[event] || []).push(fn);
    },
    stop(reason) {
      this.stopReason = reason;
    },
  };
  const message = {
    author: { id: userId, username: 'tester', displayAvatarURL: () => 'https://cdn.test/avatar.png' },
    member: { roles: { cache: { has: () => opts.admin === true } } },
    mentions: { users: { first: () => opts.mention || null } },
    reply: async (payload) => {
      replies.push(payload);
      return { ...payload, edit: async () => {}, createMessageComponentCollector: () => collector };
    },
  };
  return { message, replies, handlers, collector };
}

function textOf(payload) {
  const e = payload && payload.embeds && payload.embeds[0];
  if (!e) return String((payload && payload.content) || '');
  const d = typeof e.toJSON === 'function' ? e.toJSON() : e.data || e;
  const footer = d.footer && d.footer.text ? d.footer.text : '';
  return `${d.title || ''}\n${d.description || ''}\n${footer}`;
}

async function runCmd(rel, args, userId, client) {
  const cmd = require(`../src/bot777/commands/${rel}`);
  const { message, replies } = fakeMessage(userId);
  await cmd.execute(message, args || [], client || { users: { fetch: async (id) => ({ id }) } });
  return { replies, text: replies.map(textOf).join('\n---\n') };
}

const ANIMALS_CMD = 'animals/';
const ECONOMY_CMD = 'economy/';

const animalCount = (uid, animal) => {
  const row = db.getAnimals(uid).find((r) => r.animal_id === animal);
  return row ? Number(row.count) : 0;
};
const itemCount = (uid, item) => {
  const row = db.getItem(uid, item);
  return row ? Number(row.count) : 0;
};
const weaponRow = (uid, id) => db.db.prepare('SELECT * FROM weapons WHERE user_id=? AND weapon_id=?').get(uid, id);

let bridgeEnv = null;

test('777 db: nested transactions roll back together, savepoints isolate inner failures, async callbacks are rejected', () => {
  // rollback() aborts the whole block and returns its argument.
  const rolled = db.atomic(() => {
    db.giveAnimal('tx1', 'cat', 2);
    return db.rollback('rolled-back');
  });
  eq(rolled, 'rolled-back');
  eq(animalCount('tx1', 'cat'), 0, 'rolled back insert disappeared');

  // A thrown error aborts and rethrows.
  let err = null;
  try {
    db.atomic(() => {
      db.giveAnimal('tx1', 'cat', 2);
      throw new Error('boom');
    });
  } catch (e) {
    err = e;
  }
  assert(err && err.message === 'boom', 'error propagates from atomic block');
  eq(animalCount('tx1', 'cat'), 0);

  // An inner rollback only undoes the inner savepoint; the outer block still commits.
  const outer = db.atomic(() => {
    db.giveAnimal('tx1', 'dog', 1);
    const inner = db.atomic(() => {
      db.giveAnimal('tx1', 'cat', 5);
      return db.rollback('inner-rolled');
    });
    eq(inner, 'inner-rolled');
    db.giveAnimal('tx1', 'bird', 1);
    return 'outer-ok';
  });
  eq(outer, 'outer-ok');
  eq(animalCount('tx1', 'dog'), 1, 'outer write committed');
  eq(animalCount('tx1', 'bird'), 1, 'outer write after inner rollback committed');
  eq(animalCount('tx1', 'cat'), 0, 'inner write rolled back');

  // A caught inner error rolls back to the savepoint and the outer block continues.
  db.atomic(() => {
    db.giveAnimal('tx1', 'fox', 1);
    try {
      db.atomic(() => {
        db.giveAnimal('tx1', 'fox', 10);
        db.giveAnimal('tx1', 'panda', 1);
        throw new Error('inner-boom');
      });
    } catch (e) {
      eq(e.message, 'inner-boom');
    }
    db.giveAnimal('tx1', 'owl', 1);
  });
  eq(animalCount('tx1', 'fox'), 1, 'failed inner savepoint did not leak its writes');
  eq(animalCount('tx1', 'panda'), 0);
  eq(animalCount('tx1', 'owl'), 1);

  // Async callbacks are refused (they would commit before the promise settles).
  err = null;
  try {
    db.atomic(async () => {
      db.giveAnimal('tx1', 'cat', 1);
    });
  } catch (e) {
    err = e;
  }
  assert(err && /synchronous/.test(err.message), 'async callbacks are rejected');
  eq(animalCount('tx1', 'cat'), 0);
});

test('777 wallet (SQLite mode): spendCoins/transferCoins never leave partial debits', () => {
  db.setCoinBridge(null);
  eq(db.getBalance('w1'), 0);
  eq(db.setCoins('w1', 1000), 1000);

  // work returns {ok:false}: debit and earlier work both roll back.
  const r1 = db.spendCoins('w1', 300, () => {
    db.addItem('w1', 'refund_a', 1);
    return { ok: false, reason: 'nope' };
  });
  eq(r1, { ok: false, reason: 'nope' });
  eq(db.getBalance('w1'), 1000, 'balance restored after work refusal');
  eq(db.getItem('w1', 'refund_a'), undefined, 'item granted in refused work rolled back');

  // work throws: debit rolled back.
  let err = null;
  try {
    db.spendCoins('w1', 300, () => {
      db.addItem('w1', 'refund_b', 1);
      throw new Error('after-debit');
    });
  } catch (e) {
    err = e;
  }
  assert(err && err.message === 'after-debit');
  eq(db.getBalance('w1'), 1000, 'balance restored after work throw');
  eq(db.getItem('w1', 'refund_b'), undefined);

  // insufficient balance: no work runs, no item, balance untouched.
  let workRan = false;
  const r3 = db.spendCoins('w1', 5000, () => {
    workRan = true;
    return { ok: true };
  });
  eq(r3.ok, false);
  eq(r3.reason, 'insufficient');
  eq(workRan, false, 'work does not run when balance is insufficient');
  eq(db.getBalance('w1'), 1000);

  // success path charges once and keeps the work.
  const r4 = db.spendCoins('w1', 250, () => {
    db.addItem('w1', 'ok_item', 2);
    return { ok: true, detail: 'kept' };
  });
  eq(r4.ok, true);
  eq(r4.detail, 'kept');
  eq(db.getBalance('w1'), 750);
  eq(itemCount('w1', 'ok_item'), 2);

  // buyItem / buyWeapon are the same guarantee.
  const bought = db.buyItem('w1', 'lootbox', 2, 200);
  eq(bought.ok, true);
  eq(itemCount('w1', 'lootbox'), 2);
  eq(db.getBalance('w1'), 550);
  const tooPoor = db.buyItem('w1', 'crate', 1, 999999);
  eq(tooPoor.ok, false);
  eq(itemCount('w1', 'crate'), 0, 'no crate granted when payment fails');
  eq(db.getBalance('w1'), 550);

  const wbought = db.buyWeapon('w1', 'weapon_sword', 500);
  eq(wbought.ok, true);
  eq(db.getBalance('w1'), 50);
  const wagain = db.buyWeapon('w1', 'weapon_sword', 500);
  eq(wagain.ok, false);
  eq(wagain.reason, 'owned');
  eq(db.getBalance('w1'), 50, 'duplicate weapon purchase is not charged');
  const wpoor = db.buyWeapon('w1', 'weapon_bow', 500);
  eq(wpoor.ok, false);
  eq(wpoor.reason, 'insufficient');
  eq(weaponRow('w1', 'weapon_bow'), undefined, 'no weapon inserted when payment fails');

  // transfer validation and atomicity.
  db.setCoins('t1', 500);
  db.setCoins('t2', 100);
  eq(db.transferCoins('t1', 't2', 0), { ok: false, reason: 'invalid_amount' });
  eq(db.transferCoins('t1', 't2', -5), { ok: false, reason: 'invalid_amount' });
  eq(db.transferCoins('t1', 't2', 'abc'), { ok: false, reason: 'invalid_amount' });
  eq(db.transferCoins('t1', 't1', 50), { ok: false, reason: 'self' });
  const poor = db.transferCoins('t1', 't2', 1000);
  eq(poor.ok, false);
  eq(poor.reason, 'insufficient');
  eq(db.getBalance('t1'), 500);
  eq(db.getBalance('t2'), 100);
  const moved = db.transferCoins('t1', 't2', 200);
  eq(moved.ok, true);
  eq(db.getBalance('t1'), 300);
  eq(db.getBalance('t2'), 300);
  const frac = db.transferCoins('t1', 't2', 10.9);
  eq(frac.ok, true);
  eq(db.getBalance('t1'), 290);
  eq(db.getBalance('t2'), 310);
  // Negative addCoins clamps at zero instead of going negative.
  eq(db.addCoins('t3', -100), 0);
  eq(db.removeCoins('t3', 50), { taken: 0, balance: 0 });
});

test('777 domain helpers: sell/sacrifice/container/dismantle/equip/rename/daily are all-or-nothing', () => {
  db.setCoinBridge(null);
  db.setCoins('d1', 5000);

  // equip: exactly one weapon equipped; unknown weapon changes nothing.
  db.setCoins('d1', 5000);
  eq(db.buyWeapon('d1', 'weapon_sword', 1000).ok, true);
  eq(db.buyWeapon('d1', 'weapon_bow', 1000).ok, true);
  eq(db.equipWeapon('d1', 'weapon_bow').ok, true);
  eq(Number(weaponRow('d1', 'weapon_bow').equipped), 1);
  eq(Number(weaponRow('d1', 'weapon_sword').equipped), 0);
  const eqMissing = db.equipWeapon('d1', 'weapon_staff');
  eq(eqMissing.ok, false);
  eq(eqMissing.reason, 'missing');
  eq(Number(weaponRow('d1', 'weapon_bow').equipped), 1, 'failed equip leaves previous setup intact');

  // dismantle: weapon removed and Essence granted together.
  const disOk = db.dismantleWeapon('d1', 'weapon_sword', 25);
  eq(disOk.ok, true);
  eq(weaponRow('d1', 'weapon_sword'), undefined);
  eq(itemCount('d1', 'essence'), 25);
  const disMissing = db.dismantleWeapon('d1', 'weapon_sword', 99);
  eq(disMissing.ok, false);
  eq(itemCount('d1', 'essence'), 25, 'no Essence for a weapon that is not owned');

  // sellAnimals: every stack or nothing.
  db.giveAnimal('d1', 'cat', 2);
  db.giveAnimal('d1', 'dog', 1);
  const balBeforeSell = db.getBalance('d1');
  const badSell = db.sellAnimals(
    'd1',
    [
      { animalId: 'cat', count: 2 },
      { animalId: 'dog', count: 2 },
    ],
    100,
  );
  eq(badSell.ok, false);
  eq(badSell.reason, 'insufficient');
  eq(animalCount('d1', 'cat'), 2, 'valid first stack was not consumed by a failing batch');
  eq(animalCount('d1', 'dog'), 1);
  eq(db.getBalance('d1'), balBeforeSell, 'no coins paid for a failing batch');
  const okSell = db.sellAnimals(
    'd1',
    [
      { animalId: 'cat', count: 2 },
      { animalId: 'dog', count: 1 },
    ],
    120,
  );
  eq(okSell.ok, true);
  eq(okSell.coins, 120);
  eq(okSell.animals, 3);
  eq(animalCount('d1', 'cat'), 0);
  eq(animalCount('d1', 'dog'), 0);
  eq(db.getBalance('d1'), balBeforeSell + 120);

  // sacrificeAnimals: all-or-nothing + Essence.
  db.giveAnimal('d1', 'mouse', 3);
  const essenceBefore = itemCount('d1', 'essence');
  const badSac = db.sacrificeAnimals(
    'd1',
    [
      { animalId: 'mouse', count: 2 },
      { animalId: 'frog', count: 1 },
    ],
    30,
  );
  eq(badSac.ok, false);
  eq(animalCount('d1', 'mouse'), 3, 'failed sacrifice keeps the animals');
  eq(itemCount('d1', 'essence'), essenceBefore, 'failed sacrifice grants no Essence');
  const okSac = db.sacrificeAnimals('d1', [{ animalId: 'mouse', count: 2 }], 4);
  eq(okSac.ok, true);
  eq(animalCount('d1', 'mouse'), 1);
  eq(itemCount('d1', 'essence'), essenceBefore + 4);

  // openContainer: box consumed exactly once, rewards granted in the same tx.
  eq(db.openContainer('d1', 'crate', { coins: 10 }).ok, false, 'missing box grants nothing');
  db.addItem('d1', 'crate', 1);
  const balBeforeOpen = db.getBalance('d1');
  const opened = db.openContainer('d1', 'crate', { animals: ['cat', 'dog'], essence: 3, coins: 40 });
  eq(opened.ok, true);
  eq(itemCount('d1', 'crate'), 0);
  eq(animalCount('d1', 'cat'), 1);
  eq(animalCount('d1', 'dog'), 1);
  eq(itemCount('d1', 'essence'), essenceBefore + 4 + 3);
  eq(db.getBalance('d1'), balBeforeOpen + 40);
  const openedAgain = db.openContainer('d1', 'crate', { coins: 999 });
  eq(openedAgain.ok, false, 'empty box cannot be opened twice');
  eq(db.getBalance('d1'), balBeforeOpen + 40);

  // renameAnimal: markers + pet_names row in one tx, requires ownership.
  eq(db.renameAnimal('d1', 'cat', 'Misho').ok, true);
  const pet = db.db.prepare('SELECT nick FROM pet_names WHERE user_id=? AND animal_id=?').get('d1', 'cat');
  eq(pet && pet.nick, 'Misho');
  eq(itemCount('d1', '__nick_cat'), 1);
  eq(db.renameAnimal('d1', 'dragon_x', 'No').ok, false, 'cannot rename an unowned animal');

  // battle rewards: coins + xp + items together.
  const rBefore = db.getBalance('d1');
  const xpBefore = Number(db.getUser('d1').xp || 0);
  eq(db.grantBattleReward('d1', { coins: 123, xp: 10, items: ['crate'] }).ok, true);
  eq(db.getBalance('d1'), rBefore + 123);
  eq(Number(db.getUser('d1').xp || 0), xpBefore + 10);
  eq(itemCount('d1', 'crate'), 1);

  // claimDailyIfReady: cooldown inside the transaction.
  const T = 1_700_000_000_000;
  const c1 = db.claimDailyIfReady('d3', { now: T, compute: () => ({ amount: 100, streak: 1 }) });
  eq(c1.ok, true);
  eq(c1.amount, 100);
  eq(c1.balance, 100, 'daily credited');
  const c2 = db.claimDailyIfReady('d3', { now: T + 1000, compute: () => ({ amount: 100, streak: 2 }) });
  eq(c2.ok, false);
  eq(c2.reason, 'cooldown');
  eq(db.getBalance('d3'), 100, 'second claim inside the window pays nothing');
  assert(c2.next > Math.floor(T / 1000), 'next claim timestamp reported');
  const c3 = db.claimDailyIfReady('d3', {
    now: T + DAY,
    compute: ({ streak }) => ({ amount: 150, streak: Number(streak) + 1 }),
  });
  eq(c3.ok, true);
  eq(c3.streak, 2);
  eq(c3.balance, 250);

  // legacy claimDaily still works and returns the credited wallet balance.
  const legacy = db.claimDaily('d4', 50, 1);
  eq(legacy.cowoncy, 50);
  assert(Number(legacy.last_daily) > 0, 'legacy claimDaily stamps last_daily');
});

test('777 bridge mode: wallet moves are compensated on rollback and nested savepoints stay consistent', () => {
  bridgeEnv = makeBridge('g');
  db.setCoinBridge(bridgeEnv.bridge);
  const { coins, guild } = bridgeEnv;
  coins.set(guild, 'p1', 100);

  // Debit rolled back -> refunded.
  const r1 = db.atomic(() => {
    db.addCoins('p1', -60);
    eq(coins.balance(guild, 'p1'), 40, 'debit applied inside the transaction');
    return db.rollback({ ok: false, reason: 'test' });
  });
  eq(r1, { ok: false, reason: 'test' });
  eq(coins.balance(guild, 'p1'), 100, 'debit refunded on rollback');

  // Credit rolled back -> taken back.
  let err = null;
  try {
    db.atomic(() => {
      db.addCoins('p1', 250);
      eq(coins.balance(guild, 'p1'), 350, 'credit applied inside the transaction');
      throw new Error('boom');
    });
  } catch (e) {
    err = e;
  }
  assert(err && err.message === 'boom');
  eq(coins.balance(guild, 'p1'), 100, 'credit reversed on rollback');

  // setCoins rolled back -> previous balance restored.
  try {
    db.atomic(() => {
      db.setCoins('p1', 40);
      throw new Error('boom');
    });
  } catch (e) {
    err = e;
  }
  assert(err && err.message === 'boom', 'setCoins error propagated');
  eq(coins.balance(guild, 'p1'), 100, 'setCoins restored on rollback');

  // spendCoins failure after the bridge debit: money and SQLite work both undone.
  err = null;
  try {
    db.spendCoins('p1', 70, () => {
      db.addItem('p1', 'bridge_item_refund', 1);
      throw new Error('work failed');
    });
  } catch (e) {
    err = e;
  }
  assert(err && err.message === 'work failed');
  eq(coins.balance(guild, 'p1'), 100, 'spendCoins refunded the bridge wallet');
  eq(db.getItem('p1', 'bridge_item_refund'), undefined, 'spendCoins rolled back item grant');

  const refused = db.spendCoins('p1', 70, () => {
    db.addItem('p1', 'bridge_item_refused', 1);
    return { ok: false, reason: 'nope' };
  });
  eq(refused.ok, false);
  eq(coins.balance(guild, 'p1'), 100);
  eq(db.getItem('p1', 'bridge_item_refused'), undefined);

  const paid = db.spendCoins('p1', 30, () => {
    db.addItem('p1', 'bridge_item_ok', 2);
    return { ok: true };
  });
  eq(paid.ok, true);
  eq(coins.balance(guild, 'p1'), 70);
  eq(itemCount('p1', 'bridge_item_ok'), 2);

  // Nested savepoints with bridge writes: only the inner credit is reversed.
  const nested = db.atomic(() => {
    db.addCoins('p1', 10);
    const inner = db.atomic(() => {
      db.addCoins('p1', 5);
      return db.rollback('inner-rolled');
    });
    eq(inner, 'inner-rolled');
    return 'outer-ok';
  });
  eq(nested, 'outer-ok');
  eq(coins.balance(guild, 'p1'), 80, 'outer +10 kept, inner +5 reversed');

  // transferCoins in bridge mode.
  eq(coins.balance(guild, 'p2'), 0);
  const bad = db.transferCoins('p1', 'p2', 500);
  eq(bad.ok, false);
  eq(bad.reason, 'insufficient');
  eq(coins.balance(guild, 'p1'), 80, 'failed transfer leaves sender untouched');
  eq(coins.balance(guild, 'p2'), 0);
  eq(db.transferCoins('p1', 'p1', 10).reason, 'self');
  const moved = db.transferCoins('p1', 'p2', 50);
  eq(moved.ok, true);
  eq(coins.balance(guild, 'p1'), 30);
  eq(coins.balance(guild, 'p2'), 50);

  // Daily rewards now land in the main wallet (bridge), and cannot double-claim.
  coins.set(guild, 'dd', 0);
  const T = 1_700_100_000_000;
  const daily = db.claimDailyIfReady('dd', { now: T, compute: () => ({ amount: 777, streak: 1 }) });
  eq(daily.ok, true);
  eq(daily.amount, 777);
  eq(daily.balance, 777);
  eq(coins.balance(guild, 'dd'), 777, 'daily credited to the main wallet, not the unused SQLite column');
  const dailyAgain = db.claimDailyIfReady('dd', { now: T + 5000, compute: () => ({ amount: 777, streak: 2 }) });
  eq(dailyAgain.ok, false);
  eq(coins.balance(guild, 'dd'), 777);
  eq(db.claimDaily('dd2', 55, 1).cowoncy, 55);
  eq(coins.balance(guild, 'dd2'), 55, 'legacy claimDaily also credits the bridge wallet');
});

test('777 commands: buy/weapon/equip/dismantle/hunt/sell/sacrifice/crate/lootbox/rename/daily/wheel keep state and wallet in sync', async () => {
  // Bridge from the previous test stays active.
  const { coins, guild } = bridgeEnv;
  const seller = 'cmd-seller';
  const bob = 'cmd-bob';

  // --- buy ---
  coins.set(guild, bob, 5000);
  let out = await runCmd(`${ECONOMY_CMD}buy`, ['lootbox'], bob);
  assert(out.text.toLowerCase().includes('purchased'), `buy success text: ${out.text}`);
  eq(coins.balance(guild, bob), 4000);
  eq(itemCount(bob, 'lootbox'), 1);
  const poorBuyer = 'cmd-poor';
  coins.set(guild, poorBuyer, 10);
  out = await runCmd(`${ECONOMY_CMD}buy`, ['crate'], poorBuyer);
  assert(out.text.toLowerCase().includes('not enough coins'), `buy insufficient text: ${out.text}`);
  eq(coins.balance(guild, poorBuyer), 10);
  eq(itemCount(poorBuyer, 'crate'), 0);

  // --- weapon buy / equip / dismantle ---
  out = await runCmd(`${ANIMALS_CMD}weapon`, ['buy', 'weapon_sword'], bob);
  assert(out.text.toLowerCase().includes('purchased'), `weapon buy text: ${out.text}`);
  eq(coins.balance(guild, bob), 2000);
  assert(weaponRow(bob, 'weapon_sword'), 'weapon row created');
  out = await runCmd(`${ANIMALS_CMD}weapon`, ['buy', 'weapon_sword'], bob);
  assert(out.text.toLowerCase().includes('already have that weapon'), `duplicate weapon text: ${out.text}`);
  eq(coins.balance(guild, bob), 2000, 'duplicate weapon is not charged');
  out = await runCmd(`${ANIMALS_CMD}equip`, ['weapon_sword'], bob);
  assert(out.text.toLowerCase().includes('equipped'), `equip text: ${out.text}`);
  eq(Number(weaponRow(bob, 'weapon_sword').equipped), 1);
  out = await runCmd(`${ANIMALS_CMD}dismantle`, ['weapon_sword'], bob);
  assert(out.text.toLowerCase().includes('broken down'), `dismantle text: ${out.text}`);
  eq(weaponRow(bob, 'weapon_sword'), undefined);
  assert(itemCount(bob, 'essence') >= 20, 'dismantle granted Essence');

  // --- hunt (charge + animals) ---
  const beforeHunt = coins.balance(guild, bob);
  const totalAnimalsBefore = db.getAnimals(bob).reduce((s, r) => s + Number(r.count), 0);
  out = await runCmd(`${ANIMALS_CMD}hunt`, [], bob);
  assert(out.text.toLowerCase().includes('went hunting'), `hunt text: ${out.text}`);
  eq(coins.balance(guild, bob), beforeHunt - HUNT_COST, 'hunt fee charged once');
  const totalAnimalsAfter = db.getAnimals(bob).reduce((s, r) => s + Number(r.count), 0);
  assert(totalAnimalsAfter >= totalAnimalsBefore + 1, 'hunt granted at least one animal');
  const brokeHunter = 'cmd-broke-hunter';
  coins.set(guild, brokeHunter, 0);
  out = await runCmd(`${ANIMALS_CMD}hunt`, [], brokeHunter);
  assert(out.text.toLowerCase().includes('not enough coins'), `hunt insufficient text: ${out.text}`);
  eq(coins.balance(guild, brokeHunter), 0);
  eq(db.getAnimals(brokeHunter).length, 0, 'no animals granted when the hunt fee cannot be paid');

  // --- sell ---
  coins.set(guild, seller, 0);
  db.giveAnimal(seller, 'cat', 2);
  db.giveAnimal(seller, 'dog', 1);
  out = await runCmd(`${ANIMALS_CMD}sell`, ['cat', '1'], seller);
  assert(out.text.toLowerCase().includes('sold'), `sell one text: ${out.text}`);
  eq(coins.balance(guild, seller), 25, 'common animal sells for 25');
  eq(animalCount(seller, 'cat'), 1);
  out = await runCmd(`${ANIMALS_CMD}sell`, ['all'], seller);
  assert(out.text.toLowerCase().includes('sold'), `sell all text: ${out.text}`);
  eq(coins.balance(guild, seller), 75, 'remaining cat + dog sold');
  eq(db.getAnimals(seller).length, 0);

  // --- sacrifice ---
  const sacUser = 'cmd-sac';
  db.giveAnimal(sacUser, 'mouse', 2);
  out = await runCmd(`${ANIMALS_CMD}sacrifice`, ['mouse', '2'], sacUser);
  assert(out.text.toLowerCase().includes('sacrificed'), `sacrifice text: ${out.text}`);
  eq(animalCount(sacUser, 'mouse'), 0);
  eq(itemCount(sacUser, 'essence'), 2);
  out = await runCmd(`${ANIMALS_CMD}sacrifice`, ['mouse', '1'], sacUser);
  assert(out.text.toLowerCase().includes('you have no') || out.text.includes('not'), `sacrifice missing text: ${out.text}`);
  eq(itemCount(sacUser, 'essence'), 2, 'failed sacrifice grants nothing');

  // --- crate ---
  const opener = 'cmd-opener';
  coins.set(guild, opener, 0);
  db.addItem(opener, 'crate', 1);
  out = await runCmd(`${ANIMALS_CMD}crate`, ['open'], opener);
  assert(out.text.toLowerCase().includes('opened a crate'), `crate text: ${out.text}`);
  eq(itemCount(opener, 'crate'), 0);
  assert(coins.balance(guild, opener) >= 300, 'crate coins granted');
  assert(itemCount(opener, 'essence') >= 2, 'crate essence granted');
  const openerAnimals = db.getAnimals(opener).reduce((s, r) => s + Number(r.count), 0);
  assert(openerAnimals >= 2, 'crate animals granted');
  const openerBal = coins.balance(guild, opener);
  out = await runCmd(`${ANIMALS_CMD}crate`, ['open'], opener);
  assert(out.text.toLowerCase().includes('you have no crate'), `crate missing text: ${out.text}`);
  eq(coins.balance(guild, opener), openerBal, 'second crate open changes nothing');

  // --- lootbox ---
  const opener2 = 'cmd-opener2';
  coins.set(guild, opener2, 0);
  db.addItem(opener2, 'lootbox', 1);
  out = await runCmd(`${ANIMALS_CMD}lootbox`, ['open'], opener2);
  assert(out.text.toLowerCase().includes('opened a lootbox'), `lootbox text: ${out.text}`);
  eq(itemCount(opener2, 'lootbox'), 0);
  assert(coins.balance(guild, opener2) >= 100, 'lootbox coins granted');
  assert(db.getAnimals(opener2).reduce((s, r) => s + Number(r.count), 0) >= 1, 'lootbox animals granted');
  out = await runCmd(`${ANIMALS_CMD}lootbox`, ['open'], opener2);
  assert(out.text.toLowerCase().includes('you have no lootbox'), `lootbox missing text: ${out.text}`);

  // --- rename ---
  db.giveAnimal(bob, 'cat', 1);
  out = await runCmd(`${ANIMALS_CMD}rename`, ['cat', 'Misho'], bob);
  assert(out.text.toLowerCase().includes('named'), `rename text: ${out.text}`);
  const pet = db.db.prepare('SELECT nick FROM pet_names WHERE user_id=? AND animal_id=?').get(bob, 'cat');
  eq(pet && pet.nick, 'Misho');

  // --- daily ---
  const dailyUser = 'cmd-daily';
  coins.set(guild, dailyUser, 0);
  out = await runCmd(`${ECONOMY_CMD}daily`, [], dailyUser);
  assert(out.text.includes('claimed'), `daily text: ${out.text}`);
  const dailyBalance = coins.balance(guild, dailyUser);
  assert(
    dailyBalance >= DAILY_MIN && dailyBalance <= DAILY_MAX + 10 * DAILY_STREAK_BONUS,
    `daily amount in range: ${dailyBalance}`,
  );
  out = await runCmd(`${ECONOMY_CMD}daily`, [], dailyUser);
  assert(out.text.toLowerCase().includes('already claimed'), `second daily claim refused: ${out.text}`);
  eq(coins.balance(guild, dailyUser), dailyBalance, 'second daily claim credits nothing');

  // --- wheel (deterministic prize: first entry = 500 coins) ---
  const realRandom = Math.random;
  try {
    Math.random = () => 0;
    const wheeler = 'cmd-wheeler';
    coins.set(guild, wheeler, 0);
    out = await runCmd(`${ECONOMY_CMD}wheel`, [], wheeler);
    assert(out.text.toLowerCase().includes('wheel of fortune') && out.text.toLowerCase().includes('daily free spin'), `free wheel text: ${out.text}`);
    eq(coins.balance(guild, wheeler), 500, 'free wheel prize credited');
    const lastAfterFree = db.wheelLast(wheeler);
    assert(lastAfterFree > 0, 'free wheel cooldown stored');

    out = await runCmd(`${ECONOMY_CMD}wheel`, [], wheeler);
    assert(out.text.toLowerCase().includes('spun the wheel'), `wheel cooldown text: ${out.text}`);
    eq(coins.balance(guild, wheeler), 500);
    eq(db.wheelLast(wheeler), lastAfterFree, 'blocked spin does not move the cooldown');

    // Paid spin with insufficient balance: refused, nothing charged, no prize.
    out = await runCmd(`${ECONOMY_CMD}wheel`, ['spin'], wheeler);
    assert(out.text.toLowerCase().includes('not enough coins'), `wheel insufficient text: ${out.text}`);
    eq(coins.balance(guild, wheeler), 500);
    eq(db.wheelLast(wheeler), lastAfterFree);

    // Paid spin with enough balance: -WHEEL_COST + prize (500) in one transaction.
    coins.set(guild, wheeler, 1500);
    out = await runCmd(`${ECONOMY_CMD}wheel`, ['spin'], wheeler);
    assert(out.text.toLowerCase().includes('paid spin'), `paid wheel text: ${out.text}`);
    eq(coins.balance(guild, wheeler), 1500 - WHEEL_COST + 500);
    eq(db.wheelLast(wheeler), lastAfterFree, 'paid spin leaves the daily cooldown untouched');
  } finally {
    Math.random = realRandom;
  }
});

test('777 give: confirming twice transfers once; cancelling transfers nothing', async () => {
  const { coins, guild } = bridgeEnv;
  const sender = 'give-sender';
  const target = { id: '100000000000000222', username: 'receiver', bot: false };
  coins.set(guild, sender, 500);
  coins.set(guild, target.id, 0);

  const { message, replies, handlers } = fakeMessage(sender, { mention: target });
  await require('../src/bot777/commands/economy/give').execute(message, ['120'], {
    users: { fetch: async () => target },
  });
  eq(replies.length, 1, 'confirmation prompt sent');
  assert(replies[0].components && replies[0].components.length === 1, 'confirmation buttons attached');
  eq(typeof handlers.collect?.[0], 'function', 'collector wired');
  const collect = handlers.collect[0];
  const click = (customId) => ({
    user: { id: sender },
    customId,
    update: async (payload) => {
      updates.push(payload);
      return payload;
    },
    reply: async () => {},
  });
  const updates = [];
  // Two rapid Confirm clicks: the second must not move coins again.
  await Promise.all([collect(click('give_yes')), collect(click('give_yes'))]);
  eq(coins.balance(guild, sender), 380, 'sender debited exactly once');
  eq(coins.balance(guild, target.id), 120, 'receiver credited exactly once');
  eq(updates.length, 1, 'only one confirmation was processed');

  // Cancel path leaves balances untouched and ignores a later Confirm click.
  coins.set(guild, sender, 500);
  const cancelUi = fakeMessage(sender, { mention: target });
  await require('../src/bot777/commands/economy/give').execute(cancelUi.message, ['120'], {
    users: { fetch: async () => target },
  });
  const cancelClick = cancelUi.handlers.collect[0];
  const cancelUpdates = [];
  const cancelInteraction = (customId) => ({
    user: { id: sender },
    customId,
    update: async (payload) => {
      cancelUpdates.push(payload);
      return payload;
    },
    reply: async () => {},
  });
  await cancelClick(cancelInteraction('give_no'));
  await cancelClick(cancelInteraction('give_yes'));
  eq(coins.balance(guild, sender), 500, 'cancel does not debit');
  eq(coins.balance(guild, target.id), 120, 'cancel does not credit');
  eq(cancelUpdates.length, 1, 'confirm after cancel is ignored');
});

test('777 commands: autohunt fee, battle XP/coins and boss crate rewards are atomic', async () => {
  const { coins, guild } = bridgeEnv;

  // --- autohunt ---
  const hunter = 'cmd-autohunter';
  coins.set(guild, hunter, 100);
  let out = await runCmd(`${ANIMALS_CMD}autohunt`, ['2'], hunter);
  assert(out.text.includes('auto hunt'), `autohunt text: ${out.text}`);
  eq(coins.balance(guild, hunter), 100 - 2 * HUNT_COST, 'autohunt charged once for each hunt');
  assert(db.getAnimals(hunter).reduce((s, r) => s + Number(r.count), 0) >= 2, 'autohunt granted animals');
  const poorHunter = 'cmd-poor-hunter';
  coins.set(guild, poorHunter, 10);
  out = await runCmd(`${ANIMALS_CMD}autohunt`, ['2'], poorHunter);
  assert(out.text.toLowerCase().includes('you need'), `autohunt insufficient text: ${out.text}`);
  eq(coins.balance(guild, poorHunter), 10);
  eq(db.getAnimals(poorHunter).length, 0, 'no animals granted when the autohunt fee cannot be paid');

  const realRandom = Math.random;
  try {
    Math.random = () => 0;

    // --- battle (cat vs common enemy: guaranteed win with Math.random = 0) ---
    const fighter = 'cmd-fighter';
    coins.set(guild, fighter, 0);
    db.db
      .prepare(
        'INSERT INTO teams (user_id, slot1, slot2, slot3) VALUES (?, ?, NULL, NULL) ON CONFLICT(user_id) DO UPDATE SET slot1=excluded.slot1, slot2=NULL, slot3=NULL',
      )
      .run(fighter, 'cat');
    const xpBefore = Number(db.getUser(fighter).xp || 0);
    out = await runCmd(`${ANIMALS_CMD}battle`, [], fighter);
    assert(out.text.toLowerCase().includes('you won'), `battle win text: ${out.text}`);
    assert(coins.balance(guild, fighter) >= 75, `battle coin reward credited: ${coins.balance(guild, fighter)}`);
    eq(Number(db.getUser(fighter).xp || 0), xpBefore + 10, 'battle XP credited');

    // --- boss: weak team loses and gets nothing ---
    const loser = 'cmd-boss-loser';
    coins.set(guild, loser, 0);
    db.db
      .prepare(
        'INSERT INTO teams (user_id, slot1, slot2, slot3) VALUES (?, ?, NULL, NULL) ON CONFLICT(user_id) DO UPDATE SET slot1=excluded.slot1, slot2=NULL, slot3=NULL',
      )
      .run(loser, 'cat');
    out = await runCmd(`${ANIMALS_CMD}boss`, [], loser);
    assert(out.text.includes('beat you'), `boss loss text: ${out.text}`);
    eq(coins.balance(guild, loser), 0, 'lost boss fight pays nothing');
    eq(itemCount(loser, 'crate'), 0, 'lost boss fight drops no crate');

    // --- boss: three legendary animals win and get coins + crate together ---
    const champion = 'cmd-boss-win';
    coins.set(guild, champion, 0);
    db.db
      .prepare(
        'INSERT INTO teams (user_id, slot1, slot2, slot3) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET slot1=excluded.slot1, slot2=excluded.slot2, slot3=excluded.slot3',
      )
      .run(champion, 'golden_dragon', 'golden_dragon', 'golden_dragon');
    out = await runCmd(`${ANIMALS_CMD}boss`, [], champion);
    assert(out.text.toLowerCase().includes('you won'), `boss win text: ${out.text}`);
    eq(coins.balance(guild, champion), 1000, 'boss win coins credited');
    eq(itemCount(champion, 'crate'), 1, 'boss win crate dropped');
  } finally {
    Math.random = realRandom;
  }
});

test('777 admin commands: wallet change and coin_logs row commit together', async () => {
  const { coins, guild } = bridgeEnv;
  const targetId = '900000000000000123';
  const adminId = '900000000000000999';
  const client = { users: { fetch: async (id) => ({ id, username: 'target' }) } };
  const mk = () => {
    const { message, replies } = fakeMessage(adminId);
    message.member = { roles: { cache: { has: () => true } } };
    message.mentions = { users: { first: () => ({ id: targetId }) } };
    return { message, replies };
  };
  const logsFor = () => db.db.prepare('SELECT * FROM coin_logs WHERE target_id=? ORDER BY id').all(targetId);

  coins.set(guild, targetId, 100);
  let { message, replies } = mk();
  await require('../src/bot777/commands/economy/addcoins').execute(message, ['50'], client);
  eq(replies.length, 1);
  eq(coins.balance(guild, targetId), 150);
  eq(logsFor().length, 1);
  eq(logsFor()[0].type, 'add');
  eq(Number(logsFor()[0].amount), 50);

  ({ message } = mk());
  await require('../src/bot777/commands/economy/removecoins').execute(message, ['30'], client);
  eq(coins.balance(guild, targetId), 120);
  eq(logsFor().length, 2);
  eq(logsFor()[1].type, 'remove');
  eq(Number(logsFor()[1].amount), 30);

  ({ message } = mk());
  await require('../src/bot777/commands/economy/setcoins').execute(message, ['777'], client);
  eq(coins.balance(guild, targetId), 777);
  eq(logsFor().length, 3);
  eq(logsFor()[2].type, 'set');
  eq(Number(logsFor()[2].amount), 777);

  // Non-admin callers are rejected before any wallet or log change.
  ({ message } = mk());
  message.member = { roles: { cache: { has: () => false } } };
  await require('../src/bot777/commands/economy/setcoins').execute(message, ['5'], client);
  eq(coins.balance(guild, targetId), 777);
  eq(logsFor().length, 3);
});

test('777 index bridge: configureBridge registers a wallet bridge whose transfer is refund-safe', () => {
  const bot777 = require('../src/bot777');
  const data = {};
  const store = {
    getPath: (k, d) => (k in data ? data[k] : d),
    setPath: (k, v) => {
      data[k] = v;
    },
  };
  const coins = new Coins(store);
  const app = { coins, store, config: { guildId: 'g2' }, guildId: 'g2' };
  // The bridge is armed by an applied merge (a plain boot keeps 777 on the old
  // source), so this registers it the way the owner's apply does.
  bot777.configureBridge(app, { apply: true });
  const bridge = db.getCoinBridge();
  assert(bridge && typeof bridge.transferCoins === 'function', 'bridge registered on 777 db');
  eq(db.dbPath, path.join(tmpDir, '777.db'), 'db module stays isolated in the temp folder');
  // R1: the merge never writes the old migrated777CoinsToMain marker, and an
  // applied merge leaves no dry-run report behind (a boot with an applied merge
  // has nothing to report).
  assert(!store.getPath('meta.migrated777CoinsToMain'), 'old migration marker must not be written');
  const marker = store.getPath('meta.currencyMergedV2');
  assert(marker && marker.applied === true, 'the apply records meta.currencyMergedV2.applied');
  eq(store.getPath('meta.currencyMergedV2DryRun'), undefined, 'no dry-run report after an apply');

  coins.set('g2', 'from', 300);
  coins.set('g2', 'to', 0);
  const moved = db.transferCoins('from', 'to', 120);
  eq(moved.ok, true);
  eq(coins.balance('g2', 'from'), 180);
  eq(coins.balance('g2', 'to'), 120);
  const poor = bridge.transferCoins('from', 'to', 1000);
  eq(poor, { ok: false, reason: 'insufficient' });
  eq(coins.balance('g2', 'from'), 180);
  eq(bridge.transferCoins('from', 'to', 0), { ok: false, reason: 'invalid_amount' });

  // If the credit step throws, the debit is refunded.
  const realAdd = coins.add.bind(coins);
  coins.add = (gid, uid, amount) => {
    if (uid === 'to') throw new Error('credit-failed');
    return realAdd(gid, uid, amount);
  };
  let err = null;
  try {
    db.transferCoins('from', 'to', 50);
  } catch (e) {
    err = e;
  }
  coins.add = realAdd;
  assert(err && err.message === 'credit-failed', 'credit failure propagates');
  eq(coins.balance('g2', 'from'), 180, 'sender refunded when the credit fails');
  eq(coins.balance('g2', 'to'), 120);
});

run('777 atomicity tests');
