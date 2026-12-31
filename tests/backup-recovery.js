'use strict';

// Recovery system tests (src/systems/backup.js + the /rc and .rc doors):
// - the snapshot carries roles, channels (slowmode, position) and member data,
// - the rolling history is written to disk, survives a restart and is pruned,
// - a nuke-shaped drop is recorded but never becomes the restore target,
// - preview reports the diff, restore recreates/edits without wiping,
// - selective restore (roles / channels / members / one item),
// - member roles go back through the recreated-role mapping,
// - rate limits are waited out instead of aborting the restore,
// - .rc and /rc are admin-only and the confirmation token is single-use.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, eq, run } = require('./helpers/harness');
const { Store } = require('../src/database/store');
const { Coins } = require('../src/systems/coins');
const backup = require('../src/systems/backup');
const { createWorld } = require('./helpers/mocks');
const messageCreate = require('../src/events/messageCreate');
const interactionCreate = require('../src/events/interactionCreate');

const GUILD = '800000000000000001';
const ADMIN_ROLE = '1576700291892384065';
let seq = 0;
const nextId = (prefix = '9') => `${prefix}${String(100000000000000000n + BigInt((seq += 1)))}`;

function makeApp(dir) {
  const store = new Store(path.join(dir, 'milan-db.json'), { debounceMs: 5, backups: false });
  return { store, rootDir: dir, config: { roles: { admin: ADMIN_ROLE } }, coins: new Coins(store), timers: [] };
}

function makeRole(guild, opts) {
  const role = {
    id: opts.id,
    name: opts.name,
    position: opts.position ?? 0,
    color: opts.color ?? 0,
    hoist: opts.hoist ?? false,
    mentionable: opts.mentionable ?? false,
    managed: opts.managed ?? false,
    permissions: { bitfield: BigInt(opts.permissions ?? 0) },
    edits: [],
    deleted: false,
  };
  role.edit = async (payload) => {
    role.edits.push(payload);
    if (payload.name !== undefined) role.name = payload.name;
    if (payload.color !== undefined) role.color = payload.color;
    if (payload.hoist !== undefined) role.hoist = payload.hoist;
    if (payload.mentionable !== undefined) role.mentionable = payload.mentionable;
    if (payload.permissions !== undefined) role.permissions = { bitfield: BigInt(payload.permissions) };
  };
  role.delete = async () => {
    role.deleted = true;
    guild.roles.cache.delete(role.id);
  };
  role.setPosition = async (p) => {
    role.position = p;
  };
  guild.roles.cache.set(role.id, role);
  return role;
}

function makeChannel(guild, opts) {
  const ch = {
    id: opts.id,
    name: opts.name,
    type: opts.type ?? 0,
    parentId: opts.parentId ?? null,
    position: opts.position ?? 0,
    topic: opts.topic ?? null,
    nsfw: opts.nsfw ?? false,
    rateLimitPerUser: opts.slowmode ?? 0,
    guild,
    edits: [],
    parents: [],
    slowmodes: [],
    permissionOverwrites: {
      cache: new Map(),
      async set(list) {
        ch.overwriteSets = [...(ch.overwriteSets || []), list];
        ch.permissionOverwrites.cache.clear();
        for (const o of list) ch.permissionOverwrites.cache.set(String(o.id), o);
      },
      async edit() {},
      async delete(id) {
        ch.permissionOverwrites.cache.delete(String(id));
      },
    },
    isThread: () => false,
  };
  ch.edit = async (payload) => {
    ch.edits.push(payload);
    if (payload.name !== undefined) ch.name = payload.name;
    if (payload.topic !== undefined) ch.topic = payload.topic;
    if (payload.nsfw !== undefined) ch.nsfw = payload.nsfw;
  };
  ch.setParent = async (parent) => {
    ch.parents.push(parent);
    ch.parentId = parent;
  };
  ch.setRateLimitPerUser = async (value) => {
    ch.slowmodes.push(value);
    ch.rateLimitPerUser = value;
  };
  ch.setPosition = async (p) => {
    ch.position = p;
  };
  guild.channels.cache.set(ch.id, ch);
  return ch;
}

function makeMember(guild, id, roleIds = []) {
  const cache = new Map(roleIds.map((rid) => [rid, guild.roles.cache.get(rid)]));
  const member = {
    id,
    user: { id, bot: false },
    added: [],
    removed: [],
    roles: {
      cache,
      async add(ids) {
        for (const rid of [].concat(ids)) {
          cache.set(rid, guild.roles.cache.get(rid));
          member.added.push(rid);
        }
      },
      async remove(ids) {
        for (const rid of [].concat(ids)) {
          cache.delete(rid);
          member.removed.push(rid);
        }
      },
    },
  };
  guild.members.cache.set(id, member);
  return member;
}

function makeGuild() {
  const guild = {
    id: GUILD,
    roles: { cache: new Map() },
    channels: { cache: new Map() },
    members: { cache: new Map() },
  };
  guild.roles.create = async (opts) => {
    const role = makeRole(guild, {
      id: nextId('7'),
      name: opts.name,
      color: opts.color,
      hoist: opts.hoist,
      mentionable: opts.mentionable,
      permissions: opts.permissions,
      position: 0,
    });
    role.created = true;
    return role;
  };
  guild.channels.create = async (opts) => {
    const ch = makeChannel(guild, {
      id: nextId('6'),
      name: opts.name,
      type: opts.type,
      parentId: opts.parent || null,
      topic: opts.topic,
      nsfw: opts.nsfw,
      slowmode: opts.rateLimitPerUser || 0,
    });
    ch.created = true;
    return ch;
  };
  guild.members.fetch = async (id) => guild.members.cache.get(id) || null;
  return guild;
}

// A small but realistic world: a category with a text room, a member role, a
// member holding it, an admin role, and a member with coins and a level.
function makeWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-recovery-'));
  const app = makeApp(dir);
  const guild = makeGuild();
  makeRole(guild, { id: GUILD, name: '@everyone', position: 0 });
  const admin = makeRole(guild, { id: ADMIN_ROLE, name: 'Admins', position: 90, permissions: 8n });
  const staff = makeRole(guild, { id: '700000000000000010', name: 'Staff', position: 50, color: 0x00ff00 });
  const managed = makeRole(guild, { id: '700000000000000011', name: 'BotRole', position: 40, managed: true });
  const helper = makeRole(guild, { id: '700000000000000012', name: 'Helper', position: 45, color: 0x123456 });
  const category = makeChannel(guild, { id: '600000000000000010', name: 'main', type: 4, position: 0 });
  const general = makeChannel(guild, {
    id: '600000000000000011',
    name: 'general',
    type: 0,
    parentId: category.id,
    position: 1,
    topic: 'hello',
    slowmode: 30,
  });
  const member = makeMember(guild, '100000000000000004', [staff.id]);
  app.coins.set(GUILD, member.id, 500);
  app.store.setPath(`levels.${GUILD}.${member.id}`, { messages: 120, xp: 900, level: 4 });
  guild.memberCount = 1;
  const cleanup = () => {
    app.store.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { app, guild, dir, admin, staff, helper, managed, category, general, member, cleanup };
}

const original = { ...backup.limits };
function resetLimits() {
  Object.assign(backup.limits, original);
  backup.limits.paceMs = 0;
}

test('snapshot: roles, channels (slowmode, position) and member roles/coins/levels', async () => {
  resetLimits();
  const w = makeWorld();
  const snap = backup.capture(w.guild, w.app);
  eq(snap.roles.length, 5, 'every role is captured');
  const ch = snap.channels.find((c) => c.id === w.general.id);
  eq(ch.slowmode, 30, 'channel slowmode is captured');
  eq(ch.position, 1, 'channel position is captured');
  eq(ch.parentId, w.category.id, 'channel parent is captured');
  const row = snap.members.find((m) => m.id === w.member.id);
  eq(row.roles, [w.staff.id], 'member roles are captured');
  eq(row.coins, 500, 'member coins are captured');
  eq(row.level, 4, 'member level is captured');
  eq(row.xp, 900, 'member xp is captured');
  assert(JSON.stringify(snap), 'the snapshot is JSON-safe');
  w.cleanup();
});

test('automatic snapshots run every 30 minutes by default', async () => {
  resetLimits();
  const w = makeWorld();
  eq(backup.limits.intervalMinutes, 30, 'default interval is 30 minutes');
  const timer = backup.startAutoSnapshots(w.app, w.guild);
  assert(timer, 'a timer is started');
  assert(backup._autoTimers.get(w.guild.id) === timer, 'the timer is tracked for shutdown');
  assert(w.app.timers.includes(timer), 'the timer is registered with the app');
  eq(w.app.store.getPath(`backups.${w.guild.id}.intervalMinutes`), 30, 'the interval is stored');
  backup.stopAutoSnapshots(w.guild.id);
  eq(backup._autoTimers.get(w.guild.id), undefined, 'the timer can be stopped');
  // A periodic pass writes a snapshot file and moves the current target.
  await backup.autoSnapshot(w.app, w.guild);
  assert(backup.getSnapshot(w.app, w.guild.id), 'the periodic pass stores a snapshot');
  eq(backup.listHistory(w.app, w.guild.id).length, 1, 'the periodic pass lands in the history');
  w.cleanup();
});

test('history: one file per snapshot, survives a restart, pruned and bounded', async () => {
  resetLimits();
  const w = makeWorld();
  const first = backup.takeSnapshot(w.app, w.guild, { source: 'manual' });
  const second = backup.takeSnapshot(w.app, w.guild, { source: 'auto' });
  const dir = backup.snapshotDir(w.app, w.guild.id);
  const files = fs.readdirSync(dir);
  eq(files.length, 2, 'one file per snapshot');
  assert(
    files.some((f) => f.includes(first.id)) && files.some((f) => f.includes(second.id)),
    'files are named with the snapshot id',
  );
  const history = backup.listHistory(w.app, w.guild.id);
  eq(history.length, 2, 'both snapshots are indexed');
  eq(history[0].id, second.id, 'newest first');
  eq(history[0].members, 1, 'the index carries the member count');
  // Restart: a brand new store over the same file still sees the history.
  w.app.store.flush();
  const reopened = makeApp(w.dir);
  eq(backup.listHistory(reopened, w.guild.id).length, 2, 'history survives a restart');
  const loaded = backup.loadEntrySnapshot(reopened, w.guild.id, backup.listHistory(reopened, w.guild.id)[0]);
  assert(loaded && loaded.roles.length === 5, 'the snapshot body is read back from disk');
  // Pruning: keep 2 recent, no hourly keep, and take more.
  backup.limits.keepRecent = 2;
  backup.limits.keepHourlyHours = 0;
  backup.limits.maxSnapshots = 2;
  for (let i = 0; i < 3; i += 1) backup.takeSnapshot(w.app, w.guild, { source: 'auto' });
  const pruned = backup.listHistory(w.app, w.guild.id);
  eq(pruned.length, 2, 'the history is capped');
  eq(fs.readdirSync(dir).length, 2, 'the files of dropped snapshots are deleted');
  w.cleanup();
});

test('a nuke-shaped drop is recorded but never becomes the restore target', async () => {
  resetLimits();
  const w = makeWorld();
  backup.takeSnapshot(w.app, w.guild, { source: 'manual' });
  const good = backup.getSnapshot(w.app, w.guild.id);
  // Wipe the server the way a nuke would: roles and channels gone.
  for (const id of [...w.guild.channels.cache.keys()]) w.guild.channels.cache.delete(id);
  for (const id of [...w.guild.roles.cache.keys()]) if (id !== GUILD) w.guild.roles.cache.delete(id);
  const result = backup.saveSnapshotSync(w.app, w.guild, { source: 'auto' });
  eq(result.anomaly, true, 'the drop is flagged as an anomaly');
  eq(backup.getSnapshot(w.app, w.guild.id).id, good.id, 'the last good snapshot stays the target');
  const newest = backup.listHistory(w.app, w.guild.id)[0];
  eq(newest.anomaly, true, 'the wreckage is still in the history for the record');
  const target = backup.latestTarget(w.app, w.guild.id);
  eq(target.snap.id, good.id, 'the default restore target is still the good snapshot');
  w.cleanup();
});

test('snapshot references: index, age, pre-restore and id', async () => {
  resetLimits();
  const w = makeWorld();
  const one = backup.takeSnapshot(w.app, w.guild, { source: 'manual' });
  const two = backup.takeSnapshot(w.app, w.guild, { source: 'auto' });
  eq(backup.resolveSnapshot(w.app, w.guild.id, '1').snap.id, two.id, '1 is the newest');
  eq(backup.resolveSnapshot(w.app, w.guild.id, '2').snap.id, one.id, '2 is the one before');
  eq(backup.resolveSnapshot(w.app, w.guild.id, two.id).snap.id, two.id, 'a full id resolves');
  eq(backup.resolveSnapshot(w.app, w.guild.id, two.id.slice(0, 6)).snap.id, two.id, 'an id prefix resolves');
  eq(backup.resolveSnapshot(w.app, w.guild.id, '30m').snap.id, one.id, 'an age picks the newest at or before it');
  eq(backup.resolveSnapshot(w.app, w.guild.id, '').snap.id, two.id, 'empty means the last good snapshot');
  eq(backup.resolveSnapshot(w.app, w.guild.id, 'nonsense'), null, 'an unknown reference resolves to nothing');
  backup.savePreRestore(w.app, w.guild);
  eq(backup.resolveSnapshot(w.app, w.guild.id, 'pre').snap.source, 'pre-restore', '"pre" is the undo point');
  w.cleanup();
});

test('preview reports the diff without touching anything', async () => {
  resetLimits();
  const w = makeWorld();
  const snap =
    backup.takeSnapshot(w.app, w.guild, { source: 'manual' }).current || backup.getSnapshot(w.app, w.guild.id);
  // Change things: rename the room, rename the role, delete a role, add a role.
  w.general.name = 'general-renamed';
  w.helper.name = 'HelperRenamed';
  w.guild.roles.cache.delete(w.staff.id);
  makeRole(w.guild, { id: '700000000000000099', name: 'AddedLater', position: 10 });
  const plan = backup.previewPlan(w.app, w.guild, snap, { scope: 'all' });
  eq(plan.roles.update.length, 1, 'the renamed role is an update');
  eq(plan.roles.update[0].changes, ['name'], 'the changed field is named');
  eq(plan.roles.create.length, 1, 'the deleted role would be recreated');
  eq(plan.roles.extra.length, 1, 'the role added later is listed as extra');
  eq(plan.channels.update.length, 1, 'the renamed channel is an update');
  eq(plan.channels.update[0].changes, ['name'], 'the channel change is named');
  eq(w.general.edits.length, 0, 'preview never edits');
  eq(w.guild.roles.cache.size, 5, 'preview never creates or deletes');
  w.cleanup();
});

test('restore recreates and edits, keeps what was added later, exact only removes roles', async () => {
  resetLimits();
  const w = makeWorld();
  backup.takeSnapshot(w.app, w.guild, { source: 'manual' });
  const snap = backup.latestTarget(w.app, w.guild.id).snap;
  // Damage: delete a role and a channel, rename the other role, add an extra role.
  w.guild.roles.cache.delete(w.staff.id);
  w.guild.channels.cache.delete(w.general.id);
  w.helper.name = 'HelperRenamed';
  w.category.name = 'main-renamed';
  const extra = makeRole(w.guild, { id: '700000000000000099', name: 'AddedLater', position: 10 });
  const result = await backup.restore(w.app, w.guild, snap, {});
  eq(result.roles.recreated, 1, 'the deleted role came back');
  eq(result.roles.updated, 1, 'the renamed role was edited back');
  eq(w.helper.name, 'Helper', 'the role name is restored');
  eq(result.roles.deleted, 0, 'a normal restore deletes nothing');
  assert(w.guild.roles.cache.has(extra.id), 'the role added later is kept');
  eq(result.channels.recreated, 1, 'the deleted channel came back');
  eq(w.category.name, 'main', 'the category name is restored');
  const recreated = [...w.guild.channels.cache.values()].find((c) => c.created && c.name === 'general');
  assert(recreated, 'the channel was recreated');
  eq(recreated.parentId, w.category.id, 'it is back under its category');
  eq(recreated.rateLimitPerUser, 30, 'its slowmode is restored');
  // Exact restore removes the extra role, and still never deletes a channel.
  const before = w.guild.channels.cache.size;
  const exact = await backup.restore(w.app, w.guild, snap, { exact: true });
  eq(exact.roles.deleted, 1, 'exact restore removes the extra role');
  assert(extra.deleted, 'the extra role is gone');
  eq(w.guild.channels.cache.size, before, 'exact restore still deletes no channel');
  assert(w.guild.roles.cache.has(ADMIN_ROLE), 'the admin role is never touched');
  w.cleanup();
});

test('a role or channel that still exists under a new id is matched by name, not duplicated', async () => {
  resetLimits();
  const w = makeWorld();
  backup.takeSnapshot(w.app, w.guild, { source: 'manual' });
  const snap = backup.latestTarget(w.app, w.guild.id).snap;
  // The room was deleted and recreated: same name and parent, new id.
  w.guild.channels.cache.delete(w.general.id);
  const replacement = makeChannel(w.guild, {
    id: '600000000000000099',
    name: 'general',
    type: 0,
    parentId: w.category.id,
    position: 1,
    topic: 'old topic',
  });
  const result = await backup.restore(w.app, w.guild, snap, {});
  eq(result.channels.recreated, 0, 'no duplicate channel was created');
  eq(replacement.topic, 'hello', 'the existing channel was edited back to the snapshot');
  w.cleanup();
});

test('selective restore: roles only, channels only, and one item', async () => {
  resetLimits();
  const w = makeWorld();
  backup.takeSnapshot(w.app, w.guild, { source: 'manual' });
  const snap = backup.latestTarget(w.app, w.guild.id).snap;
  w.staff.name = 'Renamed';
  w.general.name = 'renamed-room';
  // Roles only.
  let result = await backup.restore(w.app, w.guild, snap, { scope: 'roles' });
  eq(w.staff.name, 'Staff', 'roles were restored');
  eq(w.general.name, 'renamed-room', 'channels were left alone');
  eq(result.channels, null, 'the channel half did not run');
  // Channels only.
  result = await backup.restore(w.app, w.guild, snap, { scope: 'channels' });
  eq(w.general.name, 'general', 'channels were restored');
  eq(result.roles, null, 'the role half did not run');
  // One item: a single channel.
  w.general.name = 'again';
  w.staff.name = 'AgainRole';
  result = await backup.restore(w.app, w.guild, snap, { targetId: w.general.id });
  eq(w.general.name, 'general', 'only the named channel was restored');
  eq(w.staff.name, 'AgainRole', 'the other item was untouched');
  eq(result.targetId, w.general.id, 'the result names the item');
  // One item that is not in the snapshot.
  const missing = await backup.restore(w.app, w.guild, snap, { targetId: '123456789012345678' });
  eq(missing.error, 'not_in_snapshot', 'an id outside the snapshot is refused');
  w.cleanup();
});

test('member restore: roles go back through recreated role ids, coins are never touched in bulk', async () => {
  resetLimits();
  const w = makeWorld();
  backup.takeSnapshot(w.app, w.guild, { source: 'manual' });
  const snap = backup.latestTarget(w.app, w.guild.id).snap;
  // Nuke: every role except @everyone and admin gone, the member lost theirs.
  w.guild.roles.cache.delete(w.staff.id);
  w.member.roles.cache.clear();
  w.app.coins.set(GUILD, w.member.id, 0);
  await backup.restore(w.app, w.guild, snap, { scope: 'roles' });
  const result = await backup.restore(w.app, w.guild, snap, { scope: 'members' });
  const recreated = [...w.guild.roles.cache.values()].find((r) => r.name === 'Staff');
  assert(recreated, 'the role was recreated by the role half');
  eq(result.members.rolesAdded, 1, 'the member got the role back');
  assert(w.member.roles.cache.has(recreated.id), 'the member holds the NEW role id, not the dead one');
  eq(w.app.coins.balance(GUILD, w.member.id), 0, 'a bulk member restore never touches coins');
  eq(result.members.rolesRemoved, 0, 'a bulk member restore never removes a role');
  w.cleanup();
});

test('one member: roles put back exactly, coins and level restored from the snapshot', async () => {
  resetLimits();
  const w = makeWorld();
  backup.takeSnapshot(w.app, w.guild, { source: 'manual' });
  const snap = backup.latestTarget(w.app, w.guild.id).snap;
  const extraRole = makeRole(w.guild, { id: '700000000000000098', name: 'GivenLater', position: 20 });
  w.member.roles.cache.set(extraRole.id, extraRole);
  w.app.coins.set(GUILD, w.member.id, 0);
  w.app.store.setPath(`levels.${GUILD}.${w.member.id}`, { messages: 0, xp: 0, level: 0 });
  const plan = backup.previewPlan(w.app, w.guild, snap, { targetId: w.member.id });
  eq(plan.members.item.coins, { from: 0, to: 500 }, 'the preview shows the coin change');
  eq(plan.members.item.level, { from: 0, to: 4 }, 'the preview shows the level change');
  eq(plan.members.item.remove, [extraRole.id], 'the preview shows the role that would be removed');
  const result = await backup.restore(w.app, w.guild, snap, { targetId: w.member.id });
  eq(result.members.rolesRemoved, 1, 'the role given later was removed for this member');
  eq(w.app.coins.balance(GUILD, w.member.id), 500, 'coins restored');
  eq(w.app.store.getPath(`levels.${GUILD}.${w.member.id}.level`), 4, 'level restored');
  eq(w.app.store.getPath(`levels.${GUILD}.${w.member.id}.xp`), 900, 'xp restored');
  w.cleanup();
});

test('rate limits are waited out, not fatal', async () => {
  resetLimits();
  const w = makeWorld();
  backup.takeSnapshot(w.app, w.guild, { source: 'manual' });
  const snap = backup.latestTarget(w.app, w.guild.id).snap;
  w.staff.name = 'Renamed';
  let attempts = 0;
  const realEdit = w.staff.edit;
  w.staff.edit = async (payload) => {
    attempts += 1;
    if (attempts < 3) {
      const err = new Error('rate limited');
      err.status = 429;
      err.rawError = { retry_after: 0.001 };
      throw err;
    }
    return realEdit(payload);
  };
  const result = await backup.restore(w.app, w.guild, snap, { scope: 'roles' });
  eq(attempts, 3, 'the edit was retried twice before it went through');
  eq(result.roles.updated, 1, 'the restore still completed');
  eq(w.staff.name, 'Staff', 'the role was restored after the retries');
  w.cleanup();
});

// --- the .rc text command and the /rc slash command over the mock world -----

const cmd = async (w, member, content) => {
  w.app.cooldowns.clear();
  const m = w.say(member, w.chat, content);
  await messageCreate.execute(w.app, m);
  return m;
};
const lastText = (w) => {
  const p = (w.lastSent(w.chat.id) || { payload: {} }).payload;
  if (p.content) return p.content;
  return p.embeds?.[0]?.data?.description ?? '';
};
const act = (w, i) => interactionCreate.execute(w.app, i);

test('.rc: admin-only, saves, lists, previews and restores after a confirmation', async () => {
  resetLimits();
  const w = createWorld();
  await w.loadEmojis();
  // A plain member is refused, and nothing is stored.
  await cmd(w, w.user, '.rc save');
  assert(/permission/i.test(lastText(w)), 'a plain member cannot save a snapshot');
  eq(w.store.getPath(`backups.${w.guild.id}`), undefined, 'nothing was stored for a non-admin');
  // An admin saves.
  await cmd(w, w.admin, '.rc save');
  assert(/Snapshot saved/.test(lastText(w)), 'the snapshot is confirmed');
  const history = backup.listHistory(w.app, w.guild.id);
  eq(history.length, 1, 'one snapshot in the history');
  // list + status + preview
  await cmd(w, w.admin, '.rc list');
  // The house card style lowercases titles, so compare without case.
  assert(
    /^snapshots$/i.test((w.lastSent(w.chat.id).payload.embeds || [])[0]?.data?.title || ''),
    'list shows the snapshots',
  );
  await cmd(w, w.admin, '.rc status');
  assert(/Recovery status/i.test((w.lastSent(w.chat.id).payload.embeds || [])[0]?.data?.title || ''), 'status card');
  await cmd(w, w.admin, '.rc preview');
  assert(/Snapshot /.test(lastText(w)), 'preview shows the diff');
  eq(w.store.getPath(`backups.${w.guild.id}.beforeRestore`), undefined, 'preview changed nothing');
  // restore -> preview card with buttons, no change yet
  await cmd(w, w.admin, '.rc restore');
  const card = w.lastSent(w.chat.id);
  const button = card.payload.components?.[0]?.components?.[0];
  assert(button, 'the restore card carries a confirm button');
  const customId = button.data.custom_id;
  assert(customId.startsWith(`confirm:rc-restore:yes:${w.admin.id}:`), 'the button is bound to the admin');
  eq(w.store.getPath(`backups.${w.guild.id}.beforeRestore`), undefined, 'nothing ran before the button');
  // Another member cannot press it.
  const other = w.interaction('button', { customId, user: w.user.user, member: w.user, channel: w.chat });
  await act(w, other);
  assert(/Only the member who ran the command/.test(other.last().content), 'the button is not for everyone');
  // The admin can.
  const press = w.interaction('button', { customId, user: w.admin.user, member: w.admin, channel: w.chat });
  await act(w, press);
  assert(press.last().content.includes('Snapshot restored'), 'the restore ran');
  assert(w.store.getPath(`backups.${w.guild.id}.beforeRestore`), 'the undo point was saved');
  // Pressing it again is refused: the token is single use.
  const again = w.interaction('button', { customId, user: w.admin.user, member: w.admin, channel: w.chat });
  await act(w, again);
  assert(/expired/i.test(again.last().content), 'the token cannot be replayed');
  w.cleanup();
});

test('.rc: parses scope, snapshot reference and exact; aliases .rec', async () => {
  resetLimits();
  const w = createWorld();
  await w.loadEmojis();
  await cmd(w, w.admin, '.rc save');
  await cmd(w, w.admin, '.rc save');
  eq(backup.listHistory(w.app, w.guild.id).length, 2, 'two snapshots');
  // .rec is the alias and restores the latest.
  await cmd(w, w.admin, '.rec restore 2 roles');
  const card = w.lastSent(w.chat.id);
  assert(/Scope: \*\*roles\*\*/.test(card.payload.embeds[0].data.description), 'the scope is applied');
  const customId = card.payload.components[0].components[0].data.custom_id;
  const press = w.interaction('button', { customId, user: w.admin.user, member: w.admin, channel: w.chat });
  await act(w, press);
  assert(press.last().content.includes('Snapshot restored'), 'the selective restore ran');
  // Exact flag reaches the pending plan.
  await cmd(w, w.admin, '.rc restore 1 exact');
  const card2 = w.lastSent(w.chat.id);
  assert(/exact/.test(card2.payload.embeds[0].data.description), 'the exact flag is shown in the preview');
  const id2 = card2.payload.components[0].components[0].data.custom_id;
  const token = id2.split(':')[4];
  const planned = backup.peekPending(token);
  eq(planned.exact, true, 'the pending plan carries exact');
  eq(planned.entry.id, backup.listHistory(w.app, w.guild.id)[0].id, 'the pending plan carries the snapshot');
  // An unknown snapshot reference is a friendly no-op.
  await cmd(w, w.admin, '.rc restore 99');
  assert(/No snapshot matches/.test(lastText(w)), 'an unknown snapshot is reported');
  w.cleanup();
});

run('recovery system tests');
