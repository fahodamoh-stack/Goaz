'use strict';

// Site accounts and plans: a real database, the Free/Pro split, licence
// activation, the brand mark, and the section gate the dashboard writes through.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, eq, run } = require('./helpers/harness');
const { Accounts, PLANS, ONE_TIME, BRAND_MARK, sectionFeature, hashLicenceKey } = require('../web/accounts/service');
const licenceKeys = require('../src/licensing/keys');
const { createRoutes } = require('../web/accounts/routes');
const { DatabaseSync } = require('node:sqlite');

const START = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const PRO_ID = '500000000000000001';
const CUSTOMER_ID = '500000000000000002';
const OTHER_ID = '500000000000000003';

function makeWorld(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-accounts-'));
  const botStorePath = path.join(dir, 'milan-db.json');
  // A key exactly as the bot generates it (64 characters, own checksum).
  const proKey = licenceKeys.generate().key;
  const proHash = hashLicenceKey(proKey);
  fs.writeFileSync(
    botStorePath,
    JSON.stringify({
      licenseKeys: {
        [proHash]: {
          id: proHash.slice(0, 10),
          hash: proHash,
          prefix: proKey.slice(0, 6),
          plan: 'pro',
          termDays: 30,
          graceDays: 3,
          note: 'order 1',
          createdAt: START,
          revoked: false,
          activations: [],
        },
      },
    }),
  );
  const configFile = path.join(dir, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({ superusers: [PRO_ID], licensing: { ownerIds: [PRO_ID] } }));
  let clock = options.now || START;
  const accounts = new Accounts({
    dbPath: path.join(dir, 'accounts.db'),
    botStorePath,
    configFile,
    now: () => clock,
  });
  return {
    dir,
    accounts,
    proKey,
    botStorePath,
    configFile,
    advance(ms) {
      clock += ms;
    },
    cleanup() {
      accounts.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('accounts: created once, kept in SQLite, free by default', () => {
  const world = makeWorld();
  try {
    const { accounts, dir } = world;
    const first = accounts.upsertAccount(CUSTOMER_ID, 'customer');
    eq(first.plan, 'free');
    eq(first.discord_id, CUSTOMER_ID);

    const again = accounts.upsertAccount(CUSTOMER_ID, 'renamed');
    eq(again.id, first.id, 'the same Discord id is one account');
    eq(again.username, 'renamed');

    // It really is a database: a second connection sees the row.
    const other = new DatabaseSync(path.join(dir, 'accounts.db'));
    const row = other.prepare('SELECT discord_id, plan FROM accounts WHERE discord_id = ?').get(CUSTOMER_ID);
    eq(row.discord_id, CUSTOMER_ID);
    eq(row.plan, 'free');
    other.close();

    const plan = accounts.planFor(again);
    eq(plan.id, 'free');
    eq(plan.label, 'Free');
    eq(accounts.brandMark(again), BRAND_MARK, 'the free plan keeps the bot mark');
  } finally {
    world.cleanup();
  }
});

test('free plan: the customer customises welcome and filters, everything else needs Pro', () => {
  const world = makeWorld();
  try {
    const { accounts } = world;
    accounts.upsertAccount(CUSTOMER_ID, 'customer');
    const account = accounts.accountByDiscordId(CUSTOMER_ID);

    for (const section of ['welcome', 'protection', 'autoroles', 'general']) {
      eq(accounts.canEdit(account, section), true, `free can edit ${section}`);
    }
    for (const section of ['levels', 'economy', 'shop', 'tickets', 'music', 'logs', 'bot']) {
      eq(accounts.canEdit(account, section), false, `free cannot edit ${section}`);
    }
    eq(sectionFeature('levels'), 'levels');
    eq(sectionFeature('autoroles'), 'filters');
  } finally {
    world.cleanup();
  }
});

test('activating a Pro key: plan, expiry, brand mark gone, activation queued for the bot', () => {
  const world = makeWorld();
  try {
    const { accounts, proKey } = world;
    accounts.upsertAccount(CUSTOMER_ID, 'customer');

    const result = accounts.activateLicence(CUSTOMER_ID, proKey);
    eq(result.ok, true, JSON.stringify(result));
    eq(result.plan, 'pro');

    const paid = accounts.accountByDiscordId(CUSTOMER_ID);
    eq(paid.plan, 'pro');
    assert(paid.licence_key !== proKey, 'the key text is not stored on the account');
    assert(paid.licence_key.startsWith(proKey.slice(0, 6)), 'the account keeps the key id');
    eq(accounts.planFor(paid).expiresAt, START + 30 * DAY);
    eq(accounts.brandMark(paid), null, 'Pro removes the bot mark');
    eq(accounts.canEdit(paid, 'music'), true);
    eq(accounts.canEdit(paid, 'tickets'), true);

    const pending = accounts.pendingActivations();
    eq(pending.length, 1);
    assert(!String(pending[0].licence_key).includes(proKey), 'the queue holds the key id, not the key');
    eq(pending[0].guild_id, null, 'the bot links the guild when it applies the activation');

    eq(accounts.markActivation(pending[0].id, 'applied'), true);
    eq(accounts.pendingActivations().length, 0);
  } finally {
    world.cleanup();
  }
});

test('bad keys are refused and leave the account on Free', () => {
  const world = makeWorld();
  try {
    const { accounts, botStorePath, proKey } = world;
    const account = accounts.upsertAccount(CUSTOMER_ID, 'customer');
    eq(account.plan, 'free');

    eq(accounts.activateLicence(CUSTOMER_ID, 'nope').reason, 'bad-format');
    // The checksum is the licensing module's job; without it the bot's key
    // records still refuse the key, so either answer is a refusal.
    // A short/old-style key is a format refusal; the checksum is the bot's
    // module's job, so any of these answers is a refusal and none activates.
    assert(
      ['bad-format', 'bad-checksum', 'unknown-key'].includes(
        accounts.activateLicence(CUSTOMER_ID, 'GOAZ-1234-5678-9012-3456').reason,
      ),
    );
    const unknown = licenceKeys.generate().key;
    eq(accounts.activateLicence(CUSTOMER_ID, unknown).reason, 'unknown-key');

    // A revoked key is refused even though the record exists.
    const data = JSON.parse(fs.readFileSync(botStorePath, 'utf8'));
    data.licenseKeys[hashLicenceKey(proKey)].revoked = true;
    fs.writeFileSync(botStorePath, JSON.stringify(data));
    eq(accounts.activateLicence(CUSTOMER_ID, proKey).reason, 'revoked');

    eq(accounts.accountByDiscordId(CUSTOMER_ID).plan, 'free');
    eq(accounts.pendingActivations().length, 0);
  } finally {
    world.cleanup();
  }
});

test('one key cannot put an endless number of accounts on Pro (replay)', () => {
  const world = makeWorld();
  try {
    const { accounts, proKey } = world;
    const ids = ['600000000000000001', '600000000000000002', '600000000000000003', '600000000000000004'];
    for (const id of ids) accounts.upsertAccount(id, `user${id.slice(-2)}`);

    for (const id of ids.slice(0, 3)) {
      eq(accounts.activateLicence(id, proKey).ok, true, `${id} activates within the three-server cap`);
    }
    eq(accounts.activateLicence(ids[3], proKey).reason, 'in-use-elsewhere', 'the fourth account is refused');
    eq(accounts.accountByDiscordId(ids[3]).plan, 'free', 'and stays on Free');
    // Re-activating on an account that already holds the key is not a replay.
    eq(accounts.activateLicence(ids[0], proKey).ok, true, 'renewing the same account still works');
  } finally {
    world.cleanup();
  }
});

test('one account never changes another, and the owner is always on the owner plan', () => {
  const world = makeWorld();
  try {
    const { accounts, proKey } = world;
    accounts.upsertAccount(CUSTOMER_ID, 'customer');
    const other = accounts.upsertAccount(OTHER_ID, 'other');
    eq(accounts.canEdit(other, 'music'), false);

    accounts.activateLicence(CUSTOMER_ID, proKey);
    eq(accounts.accountByDiscordId(CUSTOMER_ID).plan, 'pro');
    eq(accounts.accountByDiscordId(OTHER_ID).plan, 'free', 'the other account is untouched');
    eq(accounts.canEdit(accounts.accountByDiscordId(OTHER_ID), 'music'), false);
    eq(accounts.brandMark(accounts.accountByDiscordId(OTHER_ID)), BRAND_MARK);

    const owner = accounts.upsertAccount(PRO_ID, 'owner');
    eq(accounts.planFor(owner).id, 'owner');
    eq(accounts.canEdit(owner, 'bot'), true);
    eq(accounts.brandMark(owner), null);
  } finally {
    world.cleanup();
  }
});

test('a Pro plan that runs out falls back to Free and the mark comes back', () => {
  const world = makeWorld();
  try {
    const { accounts, proKey } = world;
    accounts.upsertAccount(CUSTOMER_ID, 'customer');
    accounts.activateLicence(CUSTOMER_ID, proKey);
    world.advance(31 * DAY);

    const account = accounts.accountByDiscordId(CUSTOMER_ID);
    const plan = accounts.planFor(account);
    eq(plan.id, 'free');
    eq(plan.expired, true);
    eq(accounts.brandMark(account), BRAND_MARK);
    eq(accounts.canEdit(account, 'music'), false);
  } finally {
    world.cleanup();
  }
});

test('pricing: Free, Pro at $5/month, the whole bot at $45, and the owner contact', () => {
  const world = makeWorld();
  try {
    const pricing = world.accounts.pricing();
    eq(
      pricing.plans.map((p) => p.id),
      ['free', 'pro'],
    );
    eq(pricing.plans[1].price, '$5 / month');
    eq(PLANS.pro.price, '$5 / month');
    eq(ONE_TIME.price, '$45');
    eq(ONE_TIME.once, true);
    assert(/fully programmed/i.test(ONE_TIME.label));
    eq(pricing.owner.profileUrl, `https://discord.com/users/${PRO_ID}`);
    eq(pricing.brandMark, BRAND_MARK);
  } finally {
    world.cleanup();
  }
});

test('the dashboard write gate maps a setting key to its section and its plan', () => {
  const world = makeWorld();
  try {
    const routes = createRoutes({ accounts: world.accounts, env: {} });
    const ctx = {
      load: () => ({
        entries: [
          { key: 'welcome.subtitle', section: 'welcome' },
          { key: 'music.volume', section: 'music' },
          { key: 'levels.xpSpeed', section: 'levels' },
        ],
      }),
    };
    const account = world.accounts.upsertAccount(CUSTOMER_ID, 'customer');

    eq(routes.sectionForKey(ctx, 'welcome.subtitle'), 'welcome');
    eq(routes.sectionForKey(ctx, 'nope'), '');
    eq(routes.canEditKey(account, ctx, 'welcome.subtitle'), true, 'free may edit welcome');
    eq(routes.canEditKey(account, ctx, 'music.volume'), false, 'free may not edit music');
    eq(routes.canEditKey(account, ctx, 'not-a-setting'), false);

    world.accounts.activateLicence(CUSTOMER_ID, world.proKey);
    const paid = world.accounts.accountByDiscordId(CUSTOMER_ID);
    eq(routes.canEditKey(paid, ctx, 'music.volume'), true, 'Pro may edit music');
    eq(routes.canEditKey(paid, ctx, 'levels.xpSpeed'), true);
  } finally {
    world.cleanup();
  }
});

run('accounts and plans');
