'use strict';

// Licensing: plans, keys, activation, expiry, grace, reuse refusal, the free
// tier, the owner tools and the payment seam.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, eq, run } = require('./helpers/harness');
const { Store } = require('../src/database/store');
const { Licensing } = require('../src/licensing/licensing');
const { buildCatalog } = require('../src/licensing/plans');
const keys = require('../src/licensing/keys');
const payments = require('../src/licensing/payments');
const { handleLicenseCommand } = require('../src/licensing/commands');
const { lockedPayload } = require('../src/licensing/gate');

const ROOT = path.resolve(__dirname, '..');
const DAY = 24 * 60 * 60 * 1000;
const START = 1_800_000_000_000; // fixed clock, so expiry is exact

function baseConfig() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
}

function makeWorld(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-licence-'));
  const config = baseConfig();
  config.licensing = { ...config.licensing, ...(options.licensing || {}) };
  const store = new Store(path.join(dir, 'db.json'), { debounceMs: 1, backups: false });
  let clock = options.now || START;
  const licensing = new Licensing({ store, config }, { now: () => clock });
  return {
    store,
    config,
    licensing,
    dir,
    advance(ms) {
      clock += ms;
    },
    setClock(value) {
      clock = value;
    },
    clock() {
      return clock;
    },
    cleanup() {
      store.flush();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const guildOf = (id, ownerId = '900000000000000001') => ({ id, ownerId, name: `guild-${id}` });
const adminMember = (id, guild) => ({
  id,
  guild,
  roles: { cache: { has: () => true } },
  permissions: { has: () => true },
});
function fakeInteraction({ sub, options = {}, guild, member }) {
  const replies = [];
  const interaction = {
    commandName: 'license',
    guildId: guild.id,
    guild,
    member,
    user: { id: member.id },
    replied: false,
    deferred: false,
    options: {
      getSubcommand: () => sub,
      getString: (name) => (options[name] === undefined ? null : String(options[name])),
      getInteger: (name) => (options[name] === undefined ? null : Number(options[name])),
      getUser: (name) => options[name] || null,
    },
    async reply(payload) {
      replies.push(payload);
      interaction.replied = true;
      return payload;
    },
    async followUp(payload) {
      replies.push(payload);
      return payload;
    },
    last() {
      return replies[replies.length - 1];
    },
  };
  return interaction;
}

const appFor = (world) => ({ licensing: world.licensing, settings: { role: () => null }, config: world.config });

const embedText = (payload) => JSON.stringify(payload.embeds ? payload.embeds.map((e) => e.toJSON()) : []);

test('keys: 64 characters with symbols, a checksum, forgiving separators, and hashed at rest', () => {
  const made = keys.generate();
  eq(made.key.length, 64);
  assert(/[A-Z]/.test(made.key), 'upper case');
  assert(/[a-z]/.test(made.key), 'lower case');
  assert(/[0-9]/.test(made.key), 'digits');
  assert(/[!*_.~+=@]/.test(made.key), 'symbols');

  eq(keys.parse(made.key).ok, true);
  eq(keys.parse(keys.format(made.key)).ok, true, 'the grouped display form parses');
  eq(keys.parse(`  ${keys.format(made.key)}\n`).ok, true, 'a pasted key with spaces and newlines parses');

  const last = made.key.slice(-1);
  const swapped = made.key.slice(0, -1) + (last === 'a' ? 'b' : 'a');
  eq(keys.parse(swapped).ok, false, 'a changed character fails the checksum');
  eq(keys.parse('GOAZ-1234').reason, 'format');
  eq(keys.parse('').reason, 'format');

  const hash = keys.hashKey(made.key);
  eq(hash.length, 64);
  assert(hash !== made.key, 'the stored form is not the key');
  eq(keys.hashKey(made.key), hash, 'the same key hashes the same way');
  assert(keys.hashKey(made.key, 'pepper') !== hash, 'a pepper changes the hash');
  eq(keys.keyPrefix(made.key), made.key.slice(0, 6));
});

test('the store keeps hashes, never key text', () => {
  const world = makeWorld();
  try {
    const { licensing, store } = world;
    const made = licensing.generate({ plan: 'pro' });
    const key = made.keys[0].key;
    const guild = guildOf('8000000000000000aa');
    licensing.activate(key, { guildId: guild.id });

    const raw = JSON.stringify(store.data);
    assert(!raw.includes(key), 'the key text is nowhere in the database');
    assert(!raw.includes(keys.format(key)), 'not even in its grouped form');

    const stored = Object.values(store.data.licenseKeys);
    eq(stored.length, 1);
    eq(stored[0].hash, keys.hashKey(key));
    eq(stored[0].prefix, key.slice(0, 6));
    eq(licensing.resolve(guild.id, { guild }).status, 'active');
    eq(licensing.listKeys()[0].id, stored[0].id);
  } finally {
    world.cleanup();
  }
});

test('plans: Free carries welcome and filters, Pro carries the rest, and a config edit moves a tier', () => {
  const world = makeWorld();
  try {
    const { licensing } = world;
    eq(
      licensing.featuresFor('free').map((f) => f.key),
      ['welcome', 'filters', 'moderation'],
      'the free plan is the welcome and filter modules',
    );
    eq(licensing.featuresFor('pro').length, Object.keys(licensing.catalog.features).length, 'pro has everything');
    eq(licensing.lockedFor('pro'), []);
    eq(licensing.planHasFeature('owner', 'whiteLabel'), true, 'the owner plan includes everything');
    eq(licensing.planHasFeature('free', 'games'), false);
    eq(licensing.planHasFeature('free', 'whiteLabel'), false, 'removing the bot branding is Pro');

    // Moving a feature between tiers is a config edit, not a code change.
    const moved = buildCatalog({ featurePlans: { games: 'free' } });
    eq(moved.features.games.tier, 'free');
    const config = baseConfig();
    config.licensing = { ...config.licensing, featurePlans: { games: 'free' } };
    const movedLicensing = new Licensing({ store: world.store, config }, { now: () => START });
    eq(movedLicensing.planHasFeature('free', 'games'), true, 'free includes games after the config change');
    eq(
      movedLicensing.lockedFor('free').some((f) => f.key === 'games'),
      false,
    );
  } finally {
    world.cleanup();
  }
});

test('activate: a Pro key unlocks the paid modules, 24/7 voice and white-label', () => {
  const world = makeWorld();
  try {
    const { licensing } = world;
    const made = licensing.generate({ plan: 'pro', actorId: 'owner-1' });
    eq(made.ok, true);
    eq(made.termDays, 30);

    const guild = guildOf('800000000000000101');
    const result = licensing.activate(made.keys[0].key, { guildId: guild.id, actorId: 'admin-1' });
    eq(result.ok, true, JSON.stringify(result));
    eq(result.plan, 'pro');

    const state = licensing.resolve(guild.id, { guild });
    eq(state.status, 'active');
    eq(state.valid, true);
    eq(state.daysLeft, 30);

    eq(licensing.check(guild.id, 'games', { guild }).allowed, true);
    eq(licensing.check(guild.id, 'backups', { guild }).allowed, true);
    eq(licensing.check(guild.id, 'voice247', { guild }).allowed, true);
    eq(licensing.check(guild.id, 'whiteLabel', { guild }).allowed, true);
    eq(licensing.check(guild.id, 'levels', { guild }).allowed, true);

    // Activating the same key on the same server again changes nothing.
    const again = licensing.activate(made.keys[0].key, { guildId: guild.id, actorId: 'admin-1' });
    eq(again.ok, true);
    eq(again.already, true);
    eq(licensing.resolve(guild.id, { guild }).expiresAt, state.expiresAt);
  } finally {
    world.cleanup();
  }
});

test('reuse refusal: a key capped at one server cannot be activated on a second server', () => {
  const world = makeWorld({ licensing: { plans: { pro: { maxServers: 1 } } } });
  try {
    const { licensing } = world;
    const key = licensing.generate({ plan: 'pro' }).keys[0].key;
    const a = guildOf('800000000000000201');
    const b = guildOf('800000000000000202');

    eq(licensing.activate(key, { guildId: a.id }).ok, true);
    const second = licensing.activate(key, { guildId: b.id });
    eq(second.ok, false);
    eq(second.reason, 'in-use-elsewhere');
    eq(second.guildIds, [a.id]);
    eq(second.maxServers, 1);

    eq(licensing.resolve(b.id, { guild: b }).status, 'free');
    eq(licensing.check(b.id, 'games', { guild: b }).allowed, false, 'the second server stays on Free');
  } finally {
    world.cleanup();
  }
});

test('a Pro key covers three servers and refuses the fourth', () => {
  const world = makeWorld();
  try {
    const { licensing } = world;
    const key = licensing.generate({ plan: 'pro' }).keys[0].key;
    const guilds = ['800000000000000301', '800000000000000302', '800000000000000303', '800000000000000304'].map((id) =>
      guildOf(id),
    );
    for (const guild of guilds.slice(0, 3)) {
      eq(licensing.activate(key, { guildId: guild.id }).ok, true, `activated on ${guild.id}`);
      eq(licensing.check(guild.id, 'voice247', { guild }).allowed, true);
    }
    const fourth = licensing.activate(key, { guildId: guilds[3].id });
    eq(fourth.ok, false);
    eq(fourth.reason, 'in-use-elsewhere');
    eq(fourth.guildIds.length, 3);
    eq(licensing.listServers().length, 3);
  } finally {
    world.cleanup();
  }
});

test('expiry: the plan holds through the grace days, then the server is Free again', () => {
  const world = makeWorld();
  try {
    const { licensing, store } = world;
    const guild = guildOf('800000000000000401');
    const key = licensing.generate({ plan: 'pro', termDays: 30, graceDays: 3 }).keys[0].key;
    licensing.activate(key, { guildId: guild.id });

    store.setPath(`coins.${guild.id}.u1`, 500);

    world.advance(30 * DAY + 1000); // just past the term
    const inGrace = licensing.resolve(guild.id, { guild });
    eq(inGrace.status, 'grace');
    eq(inGrace.valid, true);
    eq(licensing.check(guild.id, 'games', { guild }).allowed, true, 'grace keeps the paid features');

    world.advance(3 * DAY); // past the grace window
    const expired = licensing.resolve(guild.id, { guild });
    eq(expired.status, 'expired');
    eq(expired.valid, false);
    eq(expired.planLabel, 'Pro', 'the old plan is still named in the notice');
    eq(licensing.check(guild.id, 'games', { guild }).allowed, false);
    eq(store.getPath(`coins.${guild.id}.u1`), 500, 'nothing on the server was touched by the expiry');
  } finally {
    world.cleanup();
  }
});

test('deactivate releases the key so it can move to another server', () => {
  const world = makeWorld();
  try {
    const { licensing } = world;
    const key = licensing.generate({ plan: 'pro' }).keys[0].key;
    const a = guildOf('800000000000000501');
    const b = guildOf('800000000000000502');
    licensing.activate(key, { guildId: a.id });

    const released = licensing.deactivate(a.id, { actorId: 'admin-1' });
    eq(released.ok, true);
    eq(licensing.resolve(a.id, { guild: a }).status, 'free', 'the old server drops to Free immediately');
    eq(licensing.activate(key, { guildId: b.id }).ok, true, 'the key works on the new server');
    eq(licensing.resolve(b.id, { guild: b }).status, 'active');
  } finally {
    world.cleanup();
  }
});

test('revoke drops every server on the key and the key cannot be reused', () => {
  const world = makeWorld();
  try {
    const { licensing } = world;
    const key = licensing.generate({ plan: 'pro' }).keys[0].key;
    const a = guildOf('800000000000000601');
    const b = guildOf('800000000000000602');
    licensing.activate(key, { guildId: a.id });
    licensing.activate(key, { guildId: b.id });

    const revoked = licensing.revoke(key, { actorId: 'owner-1', reason: 'chargeback' });
    eq(revoked.ok, true);
    eq(revoked.affected.sort(), [a.id, b.id].sort());
    eq(licensing.resolve(a.id, { guild: a }).status, 'free');
    eq(licensing.check(b.id, 'games', { guild: b }).allowed, false);

    const again = licensing.activate(key, { guildId: a.id });
    eq(again.ok, false);
    eq(again.reason, 'revoked');
    eq(licensing.revoke(key).reason, 'already-revoked');
  } finally {
    world.cleanup();
  }
});

test('extend adds days, and an expired licence restarts from today', () => {
  const world = makeWorld();
  try {
    const { licensing } = world;
    const guild = guildOf('800000000000000701');
    const key = licensing.generate({ plan: 'pro', termDays: 30 }).keys[0].key;
    licensing.activate(key, { guildId: guild.id });
    const first = licensing.resolve(guild.id, { guild }).expiresAt;

    const extended = licensing.extend({ key, days: 10, actorId: 'owner-1' });
    eq(extended.ok, true);
    eq(extended.extended, 1);
    eq(licensing.resolve(guild.id, { guild }).expiresAt, first + 10 * DAY);

    world.advance(60 * DAY); // long expired, past the grace window
    eq(licensing.resolve(guild.id, { guild }).status, 'expired');
    const restarted = licensing.extend({ guildId: guild.id, days: 5, actorId: 'owner-1' });
    eq(restarted.ok, true);
    const state = licensing.resolve(guild.id, { guild });
    eq(state.status, 'active', 'paying again brings the plan back at once');
    eq(state.daysLeft, 5);
    assert(state.expiresAt > world.clock(), 'the new term runs from now, not from the old expiry');
  } finally {
    world.cleanup();
  }
});

test('a new key on a server that already has one replaces it and says so', () => {
  const world = makeWorld();
  try {
    const { licensing } = world;
    const guild = guildOf('800000000000000801');
    const first = licensing.generate({ plan: 'pro', termDays: 10 }).keys[0].key;
    const second = licensing.generate({ plan: 'pro', termDays: 90 }).keys[0].key;
    licensing.activate(first, { guildId: guild.id });
    const replaced = licensing.activate(second, { guildId: guild.id });
    eq(replaced.ok, true);
    eq(replaced.replaced.plan, 'pro');
    assert(replaced.replaced.keyId, 'the replaced key is named by its id');
    eq(licensing.resolve(guild.id, { guild }).plan, 'pro');
    eq(licensing.resolve(guild.id, { guild }).daysLeft, 90);
  } finally {
    world.cleanup();
  }
});

test('unknown and malformed keys are refused with a plain reason', () => {
  const world = makeWorld();
  try {
    const { licensing } = world;
    const guild = guildOf('800000000000000901');
    eq(licensing.activate('nope', { guildId: guild.id }).reason, 'bad-format');

    const made = keys.generate();
    const last = made.key.slice(-1);
    const typo = made.key.slice(0, -1) + (last === 'a' ? 'b' : 'a');
    eq(licensing.activate(typo, { guildId: guild.id }).reason, 'bad-checksum');

    // Well formed, but never issued: not a licence.
    const forged = keys.generate();
    const unknown = licensing.activate(forged.key, { guildId: guild.id });
    eq(unknown.ok, false);
    eq(unknown.reason, 'unknown-key');
    eq(licensing.resolve(guild.id, { guild }).status, 'free');
  } finally {
    world.cleanup();
  }
});

test('the free tier keeps working and the locked notice says what to do', () => {
  const world = makeWorld();
  try {
    const { licensing, store } = world;
    const guild = guildOf('800000000000001001');
    store.setPath(`levels.${guild.id}.u1`, { xp: 42, level: 3 });

    const decision = licensing.check(guild.id, 'games', { guild });
    eq(decision.allowed, false);
    eq(decision.requiredPlan.id, 'pro');
    eq(licensing.check(guild.id, 'welcome', { guild }).allowed, true, 'the free modules keep working');

    const payload = lockedPayload(decision);
    const text = embedText(payload);
    assert(text.includes('locked'), `title names the lock: ${text}`);
    assert(text.includes('/license activate'), 'the notice says how to unlock it');
    assert(text.includes('Pro'), 'the notice names the plan that includes it');
    assert(text.includes('Free plan'), 'the notice says which plan the server is on');
    eq(payload.flags, 64, 'the notice is ephemeral');

    // Nothing was written by asking.
    eq(store.getPath(`levels.${guild.id}.u1`), { xp: 42, level: 3 });
    eq(licensing.listServers(), []);
  } finally {
    world.cleanup();
  }
});

test('the owner server and a build with licensing off are never gated', () => {
  const world = makeWorld({ licensing: { ownerIds: ['1093503191951347783'] } });
  try {
    const { licensing } = world;
    const home = guildOf('800000000000001101', '1093503191951347783');
    const state = licensing.resolve(home.id, { guild: home });
    eq(state.status, 'owner');
    eq(state.valid, true);
    eq(licensing.check(home.id, 'voice247', { guild: home }).allowed, true);

    const other = guildOf('800000000000001102', '900000000000000001');
    eq(licensing.check(other.id, 'voice247', { guild: other }).allowed, false);

    const offWorld = makeWorld({ licensing: { enabled: false } });
    try {
      eq(offWorld.licensing.check('800000000000001103', 'voice247', {}).allowed, true);
      eq(offWorld.licensing.resolve('800000000000001103').status, 'disabled');
    } finally {
      offWorld.cleanup();
    }
  } finally {
    world.cleanup();
  }
});

test('/license: owner tools generate, list, extend and show servers; others are refused', async () => {
  const world = makeWorld();
  try {
    const app = appFor(world);
    const guild = guildOf('800000000000001201');
    const owner = adminMember('1093503191951347783', guild);
    // The customer is an admin on their own server: admins activate, only the
    // bot owner generates keys.
    const customer = adminMember('900000000000000123', guild);

    const denied = fakeInteraction({ sub: 'generate', options: { plan: 'pro' }, guild, member: customer });
    await handleLicenseCommand(app, denied);
    eq(denied.last().content, "You don't have permission!");

    const made = fakeInteraction({
      sub: 'generate',
      options: { plan: 'pro', count: 2, note: 'order 7' },
      guild,
      member: owner,
    });
    await handleLicenseCommand(app, made);
    const madeText = embedText(made.last());
    const issued = [...madeText.matchAll(/`([^`]{64})`/g)].map((m) => m[1]);
    eq(issued.length, 2, `two keys in the reply: ${madeText}`);
    assert(madeText.includes('order 7'), 'the note is kept on the key');
    eq(world.licensing.listKeys().length, 2);

    const list = fakeInteraction({ sub: 'list', guild, member: owner });
    await handleLicenseCommand(app, list);
    assert(embedText(list.last()).includes('Licence keys (2)'));

    // The customer activates their own key.
    const activate = fakeInteraction({ sub: 'activate', options: { key: issued[0] }, guild, member: customer });
    await handleLicenseCommand(app, activate);
    const activateText = embedText(activate.last());
    assert(activateText.includes('Licence activated'), activateText);
    eq(world.licensing.resolve(guild.id, { guild }).plan, 'pro');

    const servers = fakeInteraction({ sub: 'servers', guild, member: owner });
    await handleLicenseCommand(app, servers);
    const serversText = embedText(servers.last());
    assert(serversText.includes(guild.id), 'the server id is listed');
    assert(serversText.includes('Pro'), 'with its plan');

    const extend = fakeInteraction({ sub: 'extend', options: { key: issued[0], days: 30 }, guild, member: owner });
    await handleLicenseCommand(app, extend);
    assert(embedText(extend.last()).includes('Licence extended'));
    eq(world.licensing.resolve(guild.id, { guild }).daysLeft, 60);

    const status = fakeInteraction({ sub: 'status', guild, member: customer });
    await handleLicenseCommand(app, status);
    const statusText = embedText(status.last());
    assert(statusText.includes('Pro') && statusText.includes('Included'), statusText);
    assert(statusText.includes('24/7 voice'), 'the locked feature is named with its plan');

    const plans = fakeInteraction({ sub: 'plans', guild, member: customer });
    await handleLicenseCommand(app, plans);
    const plansText = embedText(plans.last());
    assert(plansText.includes('Free') && plansText.includes('Pro'), plansText);
    assert(plansText.includes('Modules:'), 'plans list the modules each one carries');
  } finally {
    world.cleanup();
  }
});

test('the owner tools belong to the bot owner, not to whoever owns the server', async () => {
  const world = makeWorld();
  try {
    const app = appFor(world);
    const guild = guildOf('800000000000001401', '800000000000001499');
    // The customer owns their own copy's server: they may activate, never issue.
    const serverOwner = {
      id: '800000000000001499',
      guild,
      roles: { cache: { has: () => false } },
      permissions: { has: () => false },
    };
    eq(world.licensing.isBotOwner(serverOwner), false);
    eq(world.licensing.isOwnerMember(serverOwner), true);

    const denied = fakeInteraction({ sub: 'generate', options: { plan: 'pro' }, guild, member: serverOwner });
    await handleLicenseCommand(app, denied);
    eq(denied.last().content, "You don't have permission!");

    const listDenied = fakeInteraction({ sub: 'servers', guild, member: serverOwner });
    await handleLicenseCommand(app, listDenied);
    eq(listDenied.last().content, "You don't have permission!");

    // Activation is theirs: it is their key and their server.
    const key = world.licensing.generate({ plan: 'pro' }).keys[0].key;
    const activate = fakeInteraction({ sub: 'activate', options: { key }, guild, member: serverOwner });
    await handleLicenseCommand(app, activate);
    assert(embedText(activate.last()).includes('Licence activated'), embedText(activate.last()));

    // The bot owner still issues.
    const botOwner = adminMember('1093503191951347783', guild);
    const allowed = fakeInteraction({ sub: 'generate', options: { plan: 'pro' }, guild, member: botOwner });
    await handleLicenseCommand(app, allowed);
    assert(embedText(allowed.last()).includes('key(s)'), embedText(allowed.last()));
  } finally {
    world.cleanup();
  }
});

test('a server granted Pro in config needs no key and gets the Pro features', () => {
  const granted = '1539363168579747840';
  const world = makeWorld({ licensing: { proGuildIds: [granted] } });
  try {
    const { licensing } = world;
    const state = licensing.resolve(granted, { guild: guildOf(granted, '900000000000000001') });
    eq(state.plan, 'pro');
    eq(state.status, 'granted');
    eq(state.valid, true);
    eq(state.expiresAt, null, 'it never expires');
    eq(licensing.check(granted, 'levels', {}).allowed, true);
    eq(licensing.check(granted, 'voice247', {}).allowed, true);
    eq(licensing.check(granted, 'whiteLabel', {}).allowed, true);

    const other = '800000000000001501';
    eq(licensing.resolve(other, { guild: guildOf(other) }).status, 'free');
    eq(licensing.check(other, 'levels', {}).allowed, false);
  } finally {
    world.cleanup();
  }
});

test('the payment seam: no provider means no checkout, a provider turns a paid event into a key', async () => {
  const world = makeWorld();
  try {
    const { licensing } = world;
    const guild = guildOf('800000000000001301');

    const bare = await licensing.beginPurchase({ plan: 'pro', guildId: guild.id });
    eq(bare.ok, false);
    eq(bare.reason, 'no-provider');
    eq(bare.seam, 'src/licensing/payments.js');

    const checkoutCalls = [];
    payments.registerProvider({
      id: 'testpay',
      label: 'TestPay',
      async createCheckout(input) {
        checkoutCalls.push(input);
        return { url: 'https://pay.example/checkout/1', reference: 'ref-1' };
      },
      async verifyEvent({ rawBody }) {
        const parsed = JSON.parse(String(rawBody || '{}'));
        return { ok: parsed.signature === 'good', event: parsed.event };
      },
    });

    try {
      const checkout = await licensing.beginPurchase({
        plan: 'pro',
        guildId: guild.id,
        actorId: 'u1',
        providerId: 'testpay',
      });
      eq(checkout.ok, true);
      eq(checkout.url, 'https://pay.example/checkout/1');
      eq(checkoutCalls[0].plan, 'pro');
      eq(checkoutCalls[0].guildId, guild.id);

      const refused = await licensing.applyPurchase({
        providerId: 'testpay',
        rawBody: JSON.stringify({
          signature: 'bad',
          event: { type: 'purchase.completed', guildId: guild.id, plan: 'plus' },
        }),
      });
      eq(refused.ok, false);
      eq(refused.reason, 'unverified');
      eq(licensing.listKeys().length, 0, 'a refused event creates no key');

      const applied = await licensing.applyPurchase({
        providerId: 'testpay',
        rawBody: JSON.stringify({
          signature: 'good',
          event: { type: 'purchase.completed', guildId: guild.id, plan: 'pro', reference: 'ref-1' },
        }),
      });
      eq(applied.ok, true, JSON.stringify(applied));
      assert(keys.parse(applied.key).ok, 'a real key came back');
      eq(licensing.resolve(guild.id, { guild }).plan, 'pro');
      eq(licensing.listKeys()[0].note, 'paid: ref-1');
    } finally {
      payments.unregisterProvider('testpay');
    }
  } finally {
    world.cleanup();
  }
});

run('licensing');
