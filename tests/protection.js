'use strict';

// Regression tests for the protection pass:
// - anti-nuke (src/systems/antiNuke.js): bursts of destructive actions are
//   stopped, undone where Discord allows it, and the executor is disarmed;
// - slash command rate limit (src/utils/slashRateLimiter.js + interactionCreate);
// - pinned updater (start.js): no pin = no download, wrong hash = no update;
// - anti-spam (src/systems/antiSpam.js): near copies, alternation, cross-channel
//   copies, bursts and mention spam;
// - anti-raid (src/systems/antiRaid.js): a join wave flips raid mode.
//
// Each protection test asserts both directions: that it fires for a normal
// member and that it does not fire for the owner / whitelist.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { Collection } = require('discord.js');
const { AuditLogEvent, Events } = require('discord.js');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld, GUILD_ID } = require('./helpers/mocks');
const antiSpam = require('../src/systems/antiSpam');
const protectionSettings = require('../src/systems/protectionSettings');
const { SlashRateLimiter, optionsFrom } = require('../src/utils/slashRateLimiter');
const interactionCreate = require('../src/events/interactionCreate');
const start = require('../start.js');

const OWNER_ID = '100000000000000001'; // guild.ownerId in the mock world
const PROTECTION_LOG = '1585936002051080274'; // config.channels.protectionLogs

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'glory-prot-'));

function entry(action, executorId, targetId, changes = []) {
  return {
    id: `audit-${action}-${targetId}-${Math.random().toString(36).slice(2, 8)}`,
    action,
    executorId,
    targetId,
    target: { id: targetId },
    changes,
    createdTimestamp: Date.now(),
  };
}

// Minimal stored-only zip, enough for the updater's reader.
function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10); // stored
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([Buffer.concat(locals), centralBuf, eocd]);
}

function archiveFor(commit) {
  return makeZip({
    [`Goaz-${commit}/index.js`]: "'use strict';\n",
    [`Goaz-${commit}/package.json`]: '{"name":"goaz"}\n',
    [`Goaz-${commit}/src/app.js`]: "'use strict';\nmodule.exports = {};\n",
  });
}

function fetchReturning(buffer) {
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: () => String(buffer.length) },
    arrayBuffer: async () => buffer,
  });
}

// --------------------------------------------------------------------------
// anti-nuke
// --------------------------------------------------------------------------

test('anti-nuke: a burst of bans is stopped, the bans are lifted and the executor is disarmed', async () => {
  const w = createWorld();
  try {
    w.register();
    const nuker = w.makeMember('200000000000000001', { name: 'Nuker', roleIds: ['700000000000000003'] });
    const victims = ['300000000000000001', '300000000000000002', '300000000000000003'];
    for (const id of victims) {
      await w.client.emit(Events.GuildAuditLogEntryCreate, entry(AuditLogEvent.MemberBanAdd, nuker.id, id));
      await w.sleep(5);
    }
    eq((w.unbans || []).length, 3, 'all three bans were lifted');
    eq(
      (w.unbans || []).map(([id]) => id).sort(),
      [...victims].sort(),
      'the lifted bans are the ones this executor made',
    );
    assert(
      nuker.roleOps.some(([op, id]) => op === 'remove' && id === '700000000000000003'),
      'the executor lost their role',
    );
    const logs = w.sentTo(PROTECTION_LOG);
    eq(logs.length, 1, 'exactly one protection log line for the whole burst');
    const text = JSON.stringify(logs[0].payload);
    // The house card style lowercases titles, so match without case.
  assert(/anti-nuke/i.test(text), 'the log names anti-nuke');
    assert(text.includes(nuker.id), 'the log names the executor');

    // While the punishment is cooling down, more bans are not punished twice.
    const before = (w.unbans || []).length;
    await w.client.emit(
      Events.GuildAuditLogEntryCreate,
      entry(AuditLogEvent.MemberBanAdd, nuker.id, '300000000000000009'),
    );
    await w.sleep(5);
    eq((w.unbans || []).length, before, 'no second punishment inside the cooldown window');
  } finally {
    w.cleanup();
  }
});

test('anti-nuke: two bans under the threshold change nothing', async () => {
  const w = createWorld();
  try {
    w.register();
    const mod = w.makeMember('200000000000000002', { name: 'BulkMod', roleIds: ['700000000000000003'] });
    for (const id of ['300000000000000011', '300000000000000012']) {
      await w.client.emit(Events.GuildAuditLogEntryCreate, entry(AuditLogEvent.MemberBanAdd, mod.id, id));
      await w.sleep(5);
    }
    eq((w.unbans || []).length, 0, 'no bans lifted below the threshold');
    eq(mod.roleOps.filter(([op]) => op === 'remove').length, 0, 'no roles pulled below the threshold');
    eq(w.sentTo(PROTECTION_LOG).length, 0, 'no protection log below the threshold');
  } finally {
    w.cleanup();
  }
});

test('anti-nuke: the owner and whitelisted members are never punished', async () => {
  const w = createWorld();
  try {
    w.register();
    const owner = w.makeMember(OWNER_ID, { name: 'ServerOwner', roleIds: ['700000000000000003'] });
    const trusted = w.makeMember('200000000000000003', { name: 'Trusted', roleIds: ['700000000000000003'] });
    protectionSettings.addToWhitelist(w.app, trusted.id);
    for (const id of ['300000000000000021', '300000000000000022', '300000000000000023', '300000000000000024']) {
      await w.client.emit(Events.GuildAuditLogEntryCreate, entry(AuditLogEvent.MemberBanAdd, owner.id, id));
      await w.client.emit(Events.GuildAuditLogEntryCreate, entry(AuditLogEvent.MemberBanAdd, trusted.id, id));
      await w.sleep(3);
    }
    eq((w.unbans || []).length, 0, 'nothing was lifted for the owner or the whitelisted member');
    eq(owner.roleOps.filter(([op]) => op === 'remove').length, 0, 'the owner keeps their roles');
    eq(trusted.roleOps.filter(([op]) => op === 'remove').length, 0, 'the whitelisted member keeps their roles');
    eq(w.sentTo(PROTECTION_LOG).length, 0, 'no protection log for exempt executors');
  } finally {
    w.cleanup();
  }
});

test('protection: the configured superusers are exempt from every system', async () => {
  const w = createWorld();
  try {
    w.register();
    const superusers = w.config.protection.whitelist;
    assert(superusers.length >= 2, 'the owner-configured superusers live in config.json');
    for (const id of superusers) {
      eq(protectionSettings.whitelistIds(w.app).has(String(id)), true, `${id} is on the merged whitelist`);
      const member = w.makeMember(String(id), {
        name: `super${String(id).slice(-4)}`,
        roleIds: ['700000000000000004'],
      });
      // Anti-nuke: five bans from a superuser do nothing.
      for (const victim of ['300000000000000041', '300000000000000042', '300000000000000043', '300000000000000044']) {
        await w.client.emit(Events.GuildAuditLogEntryCreate, entry(AuditLogEvent.MemberBanAdd, member.id, victim));
        await w.sleep(2);
      }
      eq(member.roleOps.filter(([op]) => op === 'remove').length, 0, 'a superuser keeps their roles');
      // Anti-spam: six identical messages are left alone.
      antiSpam._reset(w.app);
      for (let i = 0; i < 6; i += 1) {
        const message = w.say(member, w.chat, 'من فضلكم التزموا بالقوانين');
        eq(await antiSpam.handleRepeatedMessages(w.app, message), false, 'a superuser is never treated as spam');
      }
      // Anti-raid: a superuser joining during raid mode is not kicked.
      w.app.antiRaid.raids.set(GUILD_ID, { until: Date.now() + 60000, kicked: 0, joins: 0, startedAt: Date.now() });
      eq((await w.app.antiRaid.onMemberAdd(member)).kicked, false, 'a superuser is never kicked by anti-raid');
      w.app.antiRaid.clear();
      // Slash limits: twenty commands in a row are all allowed.
      w.app.slashLimiter.clear();
      for (let i = 0; i < 20; i += 1) {
        const i2 = slash(w, member, 'coins');
        await interactionCreate.execute(w.app, i2);
        assert(
          !(i2.responses[0]?.content || '').includes('Too many'),
          `a superuser is never rate limited (${i2.responses[0]?.content})`,
        );
      }
    }
    eq((w.unbans || []).length, 0, 'no ban was lifted for a superuser');
    eq(w.sentTo(PROTECTION_LOG).length, 0, 'no protection log for a superuser');
  } finally {
    antiSpam._reset(w.app);
    w.cleanup();
  }
});

test('anti-nuke: deleted channels and roles are recreated from the snapshot', async () => {
  const w = createWorld();
  try {
    w.register();
    w.app.antiNuke.seed(w.guild);
    const nuker = w.makeMember('200000000000000004', { name: 'ChannelNuker', roleIds: ['700000000000000003'] });
    const channels = [w.config.channels.rankRoom, w.config.channels.relay, w.config.channels.chat];
    for (const id of channels) {
      w.guild.channels.cache.delete(id);
      w.client.channels.cache.delete(id);
      await w.client.emit(Events.GuildAuditLogEntryCreate, entry(AuditLogEvent.ChannelDelete, nuker.id, id));
      await w.sleep(5);
    }
    const created = w.created || [];
    eq(created.length, 3, 'three channels came back');
    eq(
      created.map((c) => c.createOpts?.name).sort(),
      ['chat', 'rankRoom', 'relay'],
      'each channel is recreated with its own name',
    );

    // A second executor: the first one is inside the punishment cooldown.
    const roleNuker = w.makeMember('200000000000000008', { name: 'RoleNuker', roleIds: ['700000000000000003'] });
    const roles = [w.config.roles.support, w.config.roles.escalation, w.config.roles.levelManager];
    const expected = roles.map((id) => w.app.antiNuke.roles.get(id).name).sort();
    const before = (w.createdRoles || []).length;
    for (const id of roles) {
      w.guild.roles.cache.delete(id);
      await w.client.emit(Events.GuildAuditLogEntryCreate, entry(AuditLogEvent.RoleDelete, roleNuker.id, id));
      await w.sleep(5);
    }
    const recreated = (w.createdRoles || []).slice(before);
    eq(recreated.length, 3, 'three roles came back');
    eq(recreated.map((r) => r.createOpts?.name).sort(), expected, 'each role is recreated with its own name');
    const logs = w.sentTo(PROTECTION_LOG);
    eq(logs.length, 2, 'one protection log per executor, not one per action');
    const text = JSON.stringify(logs.map((l) => l.payload));
    assert(text.includes(nuker.id) && text.includes(roleNuker.id), 'each log names the executor it stopped');
  } finally {
    w.cleanup();
  }
});

test('anti-nuke: webhooks created in a burst are removed and role permissions are put back', async () => {
  const w = createWorld();
  try {
    w.register();
    w.app.antiNuke.seed(w.guild);
    const nuker = w.makeMember('200000000000000005', { name: 'HookNuker', roleIds: ['700000000000000003'] });
    const hookA = w.addWebhook('400000000000000001');
    const hookB = w.addWebhook('400000000000000002');
    await w.client.emit(Events.GuildAuditLogEntryCreate, entry(AuditLogEvent.WebhookCreate, nuker.id, hookA.id));
    await w.sleep(3);
    await w.client.emit(Events.GuildAuditLogEntryCreate, entry(AuditLogEvent.WebhookCreate, nuker.id, hookB.id));
    await w.sleep(5);
    assert(hookA.deleted && hookB.deleted, 'both webhooks were deleted');

    // Role permissions: five permission edits in the window are reverted.
    const role = w.guild.roles.cache.get(w.config.roles.support);
    role.permissions = { bitfield: 8n };
    w.app.antiNuke.rememberRole(role);
    const other = w.makeMember('200000000000000006', { name: 'PermNuker', roleIds: ['700000000000000003'] });
    for (let i = 0; i < 5; i += 1) {
      await w.client.emit(
        Events.GuildAuditLogEntryCreate,
        entry(AuditLogEvent.RoleUpdate, other.id, role.id, [{ key: 'permissions', old: '0', new: '8' }]),
      );
      await w.sleep(3);
    }
    assert(
      role.permissionSets.some(([bits]) => bits === '0'),
      'the role permissions were restored to their previous bitfield',
    );
  } finally {
    w.cleanup();
  }
});

test('anti-nuke: switching it off stops every action', async () => {
  const w = createWorld();
  try {
    w.register();
    protectionSettings.setEnabled(w.app, 'antinuke', false);
    const nuker = w.makeMember('200000000000000007', { name: 'OffNuker', roleIds: ['700000000000000003'] });
    for (const id of ['300000000000000031', '300000000000000032', '300000000000000033']) {
      await w.client.emit(Events.GuildAuditLogEntryCreate, entry(AuditLogEvent.MemberBanAdd, nuker.id, id));
      await w.sleep(3);
    }
    eq((w.unbans || []).length, 0, 'nothing happens while anti-nuke is off');
    eq(w.sentTo(PROTECTION_LOG).length, 0, 'no log while anti-nuke is off');
    eq(protectionSettings.isEnabled(w.app, 'antinuke'), false, 'the switch sticks in the database');
  } finally {
    w.cleanup();
  }
});

// --------------------------------------------------------------------------
// slash rate limit
// --------------------------------------------------------------------------

function slash(w, member, name = 'coins') {
  return w.interaction('chat', { member, commandName: name, options: { sub: 'balance' } });
}

test('slash rate limit: a spammer gets a visible refusal, the owner is exempt', async () => {
  const w = createWorld();
  try {
    const spammer = w.makeMember('500000000000000001', { name: 'CmdSpammer', roleIds: ['700000000000000004'] });
    const results = [];
    for (let i = 0; i < 12; i += 1) {
      const i2 = slash(w, spammer, `cmd${i}`);
      await interactionCreate.execute(w.app, i2);
      results.push(i2);
    }
    const refused = results.filter((i2) => (i2.responses[0]?.content || '').includes('Too many'));
    assert(refused.length > 0, 'the burst was refused');
    assert(refused[0].responses[0].flags, 'the refusal is an ephemeral answer, not a silent drop');
    eq(w.app.slashLimiter.check({ user: { id: spammer.id }, commandName: 'x' }).allowed, false, 'still limited');

    // Per-command limit: the same command four times is refused even when the
    // member-wide window still has room.
    w.app.slashLimiter.clear();
    const other = w.makeMember('500000000000000002', { name: 'CmdUser', roleIds: ['700000000000000004'] });
    const same = [];
    for (let i = 0; i < 6; i += 1) {
      const i2 = slash(w, other, 'level');
      await interactionCreate.execute(w.app, i2);
      same.push(i2);
    }
    assert(
      (same[5].responses[0]?.content || '').includes('/level'),
      `the refusal names the command that is being limited (${same[5].responses[0]?.content})`,
    );

    // The owner is never limited.
    w.app.slashLimiter.clear();
    const owner = w.makeMember(OWNER_ID, { name: 'Owner', perms: ['Administrator'] });
    let ownerRefused = 0;
    for (let i = 0; i < 30; i += 1) {
      const i2 = slash(w, owner, `own${i % 3}`);
      await interactionCreate.execute(w.app, i2);
      if ((i2.responses[0]?.content || '').includes('Too many')) ownerRefused += 1;
    }
    eq(ownerRefused, 0, 'the owner is never rate limited');
  } finally {
    w.cleanup();
  }
});

test('slash rate limit: the limiter itself allows the configured budget and refuses after it', () => {
  const limiter = new SlashRateLimiter({ limit: 3, windowMs: 10000, commandLimit: 2, commandWindowMs: 10000 });
  const i = { user: { id: 'u1' }, commandName: 'a' };
  eq(limiter.check(i, { now: 1000 }).allowed, true);
  eq(limiter.check(i, { now: 1001 }).allowed, true);
  const third = limiter.check(i, { now: 1002 });
  eq(third.allowed, false, 'the third use of the same command is refused');
  eq(third.scope, 'command');
  assert(third.retryAfterMs > 0, 'the refusal carries a wait time');
  const exempt = limiter.check(i, { now: 1003, exempt: true });
  eq(exempt.allowed, true, 'an exempt member is never refused');
  eq(optionsFrom({ limit: 4, windowSeconds: 5 }).limit, 4, 'config values are read');
});

// --------------------------------------------------------------------------
// pinned updater
// --------------------------------------------------------------------------

test('updater: pinned mode with no pin downloads nothing and keeps the code on disk', async () => {
  const root = tmpRoot();
  let fetched = 0;
  const logs = [];
  const realLog = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  const result = await start.selfUpdate({
    root,
    env: { GLORY_UPDATE_BRANCH: 'main' },
    fetchImpl: async () => {
      fetched += 1;
      throw new Error('must not fetch without a pin');
    },
  });
  eq(result.skipped, true);
  eq(result.reason, 'no-pin');
  eq(fetched, 0, 'no network call at all');
  eq(fs.existsSync(path.join(root, 'index.js')), false, 'nothing written');
  const line = logs.join('\n');
  assert(/updates are disabled until a commit is pinned/.test(line), 'the boot line says updates are off');
  assert(/not an error/.test(line), 'and says it is not a failure');
  assert(/node scripts\/pin-update\.js --ref main/.test(line), 'and carries the exact command to allow one');
  eq(logs.filter((l) => l.includes('pinned')).length, 1, 'exactly one line, not a wall of text');
  console.log = realLog;
});

test('updater: a wrong archive hash aborts before anything is staged', async () => {
  const root = tmpRoot();
  const commit = 'a'.repeat(40);
  let error = null;
  try {
    await start.selfUpdate({
      root,
      env: { GLORY_UPDATE_COMMIT: commit, GLORY_UPDATE_SHA256: 'f'.repeat(64) },
      fetchImpl: fetchReturning(archiveFor(commit)),
    });
  } catch (err) {
    error = err;
  }
  assert(error, 'the update was refused');
  assert(/SHA-256 mismatch/.test(error.message), `hash mismatch is reported (${error && error.message})`);
  eq(fs.existsSync(path.join(root, 'index.js')), false, 'no file was written');
  eq(fs.existsSync(path.join(root, 'data', '.update-pending.json')), false, 'no boot marker');
});

test('updater: a pinned commit with the matching hash is applied', async () => {
  const root = tmpRoot();
  const commit = 'b'.repeat(40);
  const zip = archiveFor(commit);
  const sha = require('crypto').createHash('sha256').update(zip).digest('hex');
  const result = await start.selfUpdate({
    root,
    env: { GLORY_UPDATE_COMMIT: commit, GLORY_UPDATE_SHA256: sha },
    fetchImpl: fetchReturning(zip),
  });
  eq(result.written, 3, 'the three archive files were written');
  assert(fs.existsSync(path.join(root, 'index.js')), 'index.js landed');
  assert(fs.existsSync(path.join(root, 'src', 'app.js')), 'src/app.js landed');
  eq(start.readUpdatePin(root), null, 'no pin file was invented by the update');
});

test('updater: an archive from another commit is refused, and a pin file is honoured', async () => {
  const root = tmpRoot();
  const pinned = 'c'.repeat(40);
  const other = 'd'.repeat(40);
  let error = null;
  try {
    await start.selfUpdate({
      root,
      env: { GLORY_UPDATE_COMMIT: pinned },
      fetchImpl: fetchReturning(archiveFor(other)),
    });
  } catch (err) {
    error = err;
  }
  assert(error && /pinned commit/.test(error.message), 'a different commit is refused');
  eq(fs.existsSync(path.join(root, 'index.js')), false, 'nothing written for a refused archive');

  // The pin file is the operator's approval; a malformed one is ignored.
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'data', '.update-pin.json'),
    JSON.stringify({ commit: pinned, sha256: 'e'.repeat(64) }),
  );
  const pin = start.readUpdatePin(root);
  eq(pin.commit, pinned);
  eq(pin.sha256, 'e'.repeat(64));
  const policy = start.resolveUpdatePolicy({}, pin);
  eq(policy.mode, 'pinned');
  eq(policy.commit, pinned);

  fs.writeFileSync(path.join(root, 'data', '.update-pin.json'), JSON.stringify({ commit: 'not-a-sha' }));
  eq(start.readUpdatePin(root), null, 'a malformed pin is treated as no pin');
  eq(start.resolveUpdatePolicy({}, null).mode, 'skip', 'and nothing is downloaded');
  eq(start.resolveUpdatePolicy({ GLORY_UPDATE_MODE: 'latest' }, null).mode, 'latest', 'legacy mode is opt-in');
  eq(start.resolveUpdatePolicy({ GLORY_AUTO_UPDATE: '0' }, pin).mode, 'off');
});

// --------------------------------------------------------------------------
// anti-spam
// --------------------------------------------------------------------------

test('anti-spam: near copies, alternation and cross-channel copies are all caught', async () => {
  const w = createWorld();
  try {
    antiSpam._reset(w.app);
    const room = w.chat;
    const second = w.makeChannel('600000000000000002', { name: 'general-2' });

    // One character changed in every copy: the old counter reset each time.
    const copies = ['هلا بيك في السيرفر', 'هلا بيك في السيرفرا', 'هلا بيك في السيرفرن', 'هلا بيك في السيرفرم'];
    const sent = copies.map((text) => w.say(w.user, room, text));
    for (const message of sent) {
      const handled = await antiSpam.handleRepeatedMessages(w.app, message);
      if (handled) break;
    }
    const last = w.say(w.user, room, 'هلا بيك في السيرفرب');
    eq(await antiSpam.handleRepeatedMessages(w.app, last), true, 'the fifth near copy is caught');
    assert(last.deleted, 'the message that tipped the count is deleted');
    assert(
      sent.every((m) => m.deleted),
      'its near copies are deleted with it',
    );

    // Alternating two messages.
    antiSpam._reset(w.app);
    const a = () => w.say(w.user2, room, 'اشتري من الرابط ده');
    const b = () => w.say(w.user2, room, 'الرابط في البايو');
    const alternate = [a(), b(), a(), b()];
    for (const message of alternate) await antiSpam.handleRepeatedMessages(w.app, message);
    const closing = a();
    eq(await antiSpam.handleRepeatedMessages(w.app, closing), true, 'the alternating pattern is caught');
    assert(closing.deleted, 'the alternating message is deleted');

    // Spread over two channels.
    antiSpam._reset(w.app);
    const spread = [
      w.say(w.user, room, 'كلمني على الرقم ده'),
      w.say(w.user, second, 'كلمني على الرقم ده'),
      w.say(w.user, room, 'كلمني على الرقم ده'),
      w.say(w.user, second, 'كلمني على الرقم ده'),
    ];
    for (const message of spread) await antiSpam.handleRepeatedMessages(w.app, message);
    const fifth = w.say(w.user, room, 'كلمني على الرقم ده');
    eq(await antiSpam.handleRepeatedMessages(w.app, fifth), true, 'counting across channels catches the fifth copy');
    assert(
      spread.every((m) => m.deleted),
      'the copies in both channels are deleted',
    );
  } finally {
    antiSpam._reset(w.app);
    w.cleanup();
  }
});

test('anti-spam: a burst of different messages and mention spam are caught, normal chat is not', async () => {
  const w = createWorld();
  try {
    antiSpam._reset(w.app);
    const words = [
      'صباح الخير يا شباب',
      'المباراة النهاردة الساعة تسعة',
      'حد جرب المطعم الجديد',
      'انا مسافر بكرة الصبح',
      'شكرا على المساعدة',
      'الطقس حر جدا النهاردة',
      'ممكن حد يشرحلي الحاجة دي',
      'فيه تحديث جديد للتطبيق',
      'الجروب بقى هادي اوي',
      'هحاول اجي بكرة',
      'تمام كلامك صح',
    ];
    const messages = words.map((text) => w.say(w.user, w.chat, text));
    const handled = [];
    for (const message of messages) handled.push(await antiSpam.handleRepeatedMessages(w.app, message));
    assert(handled.some(Boolean), 'the burst is stopped');
    assert(messages[10].deleted, 'the eleventh message inside ten seconds is deleted');

    antiSpam._reset(w.app);
    const mentions = new Collection();
    for (let i = 0; i < 6; i += 1) {
      const member = w.makeMember(`60000000000000${1000 + i}`, { name: `ping${i}` });
      mentions.set(member.id, member);
    }
    const spam = w.say(w.user, w.chat, 'هيا كلكم');
    spam.mentions.members = mentions;
    eq(await antiSpam.handleRepeatedMessages(w.app, spam), true, 'mention spam is caught');
    assert(spam.deleted, 'the mention-spam message is deleted');

    // Normal chat: five different messages and a moderator repeating a notice.
    antiSpam._reset(w.app);
    const normal = ['صباح الخير', 'حد عنده فكرة عن المباراة؟', 'انا هتأخر شوية', 'تمام', 'شكرا يا جماعة'];
    for (const text of normal) {
      eq(
        await antiSpam.handleRepeatedMessages(w.app, w.say(w.user, w.chat, text)),
        false,
        `normal message passes: ${text}`,
      );
    }
    const mod = w.mod;
    for (let i = 0; i < 6; i += 1) {
      eq(
        await antiSpam.handleRepeatedMessages(w.app, w.say(mod, w.chat, 'من فضلك اقرأ القوانين')),
        false,
        'a moderator repeating a notice is left alone',
      );
    }
  } finally {
    antiSpam._reset(w.app);
    w.cleanup();
  }
});

// --------------------------------------------------------------------------
// anti-raid
// --------------------------------------------------------------------------

test('anti-raid: a join wave kicks the wave, logs once, and never touches the owner or bots', async () => {
  const w = createWorld();
  try {
    w.register();
    const joiners = [];
    for (let i = 0; i < 10; i += 1) {
      const member = w.makeMember(`70000000000000${2000 + i}`, { name: `raider${i}` });
      joiners.push(member);
      await w.app.antiRaid.onMemberAdd(member);
    }
    const kicked = joiners.filter((m) => m.calls.some(([kind]) => kind === 'kick'));
    assert(kicked.length >= 1, 'the join that tipped the count over was kicked');
    assert(w.app.antiRaid.inRaid(GUILD_ID), 'raid mode is on');
    eq(w.sentTo(PROTECTION_LOG).length, 1, 'one log line when raid mode starts, not one per join');

    const later = w.makeMember('700000000000009999', { name: 'late-joiner' });
    const result = await w.app.antiRaid.onMemberAdd(later);
    eq(result.kicked, true, 'a join during raid mode is kicked');

    const owner = w.makeMember(OWNER_ID, { name: 'Owner' });
    eq((await w.app.antiRaid.onMemberAdd(owner)).kicked, false, 'the owner is never kicked');
    const bot = w.makeMember('700000000000009998', { name: 'OtherBot', bot: true });
    eq((await w.app.antiRaid.onMemberAdd(bot)).kicked, false, 'a bot is never kicked');
    eq(later.calls.filter(([kind]) => kind === 'kick').length, 1, 'the late joiner was kicked once');
  } finally {
    w.cleanup();
  }
});

test('anti-raid: normal joins never trip it and the member-add event runs the check first', async () => {
  const w = createWorld();
  try {
    w.register();
    for (let i = 0; i < 5; i += 1) {
      const member = w.makeMember(`70000000000000${3000 + i}`, { name: `normal${i}` });
      eq((await w.app.antiRaid.onMemberAdd(member)).kicked, false, 'a normal join is left alone');
      eq(member.calls.filter(([kind]) => kind === 'kick').length, 0, 'nobody was kicked');
    }
    eq(w.app.antiRaid.inRaid(GUILD_ID), null, 'raid mode is off for a normal join rate');

    // Through the real event: a member joining during raid mode is removed
    // before the welcome flow can spend a card on them.
    w.app.antiRaid.raids.set(GUILD_ID, { until: Date.now() + 60000, kicked: 0, joins: 0, startedAt: Date.now() });
    const raider = w.makeMember('700000000000009997', { name: 'raider-event' });
    await w.client.emit(Events.GuildMemberAdd, raider);
    await w.sleep(20);
    eq(raider.calls.filter(([kind]) => kind === 'kick').length, 1, 'the join handler kicked the raider');
    eq(w.sentTo(w.config.channels.firstWelcome).length, 0, 'no welcome card for a kicked member');
  } finally {
    w.cleanup();
  }
});

run('protection tests');
