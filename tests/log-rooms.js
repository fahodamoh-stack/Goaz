'use strict';

// /logs: the one command that builds the log rooms inside the logs category.
// Create, re-run (idempotent), the Manage Channels refusal, and the rooms the
// logging system still uses that must survive the run.
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const { ensureLogChannels, LOG_ROOMS, LOG_CHANNELS, RETIRED_ROOMS } = require('../src/logs/logChannels');
const toggles = require('../src/logs/toggles');
const { handlers } = require('../src/slash');

const fresh = () => createWorld();

const roomsIn = (w, categoryId) =>
  [...w.guild.channels.cache.values()].filter((ch) => ch.parentId === categoryId && ch.type === 0);

const slash = async (w, member, options = {}) => {
  const i = w.interaction('chat', { commandName: 'logs', member, user: member.user, options, channel: w.chat });
  await handlers.logs(w.app, i);
  return i;
};

test('/logs creates one room per logging category inside the configured category', async () => {
  const w = fresh();
  const category = w.ch('logCategory');
  eq(category.type, 4, 'config.channels.logCategory is a category channel');
  eq(category.id, '1585560975258689637', 'the category the owner named is the configured one');

  const r = await ensureLogChannels(w.app, w.guild);
  eq(r.category.id, category.id);
  eq(r.created.length, LOG_ROOMS.length, 'every category room is created');
  eq(r.existed.length, 0);
  eq(roomsIn(w, category.id).length, LOG_ROOMS.length);

  for (const def of LOG_ROOMS) {
    const room = roomsIn(w, category.id).find((ch) => ch.name === def.name);
    assert(room, `room ${def.name} exists in the category`);
    // Permissions: nobody but staff and the bot can see it, and the bot writes.
    const overwrites = room.createOpts.permissionOverwrites;
    const everyone = overwrites.find((o) => o.id === w.guild.id);
    assert(everyone && everyone.deny.includes('ViewChannel'), `${def.name}: @everyone cannot view`);
    const staff = overwrites.find((o) => o.id === w.config.permissions.staffManagerRole);
    assert(staff && staff.allow.includes('ViewChannel'), `${def.name}: the log-manager role can view`);
    const me = overwrites.find((o) => o.id === w.app.client.user.id);
    assert(me && me.allow.includes('SendMessages'), `${def.name}: the bot can write`);
    // Routes: every store path the logging system reads points at this room.
    for (const route of def.routes) {
      eq(w.store.getPath(`settings.logChannels.${route}`), room.id, `${route} mirrored into settings.logChannels`);
      eq(w.app.settings.logChannel(route), room.id, `${route} resolves to its room`);
    }
    if (def.category) {
      eq(
        w.store.getPath(`settings.logging.categories.${def.key}.channel`),
        room.id,
        `${def.key} written into settings.logging.categories`,
      );
      eq(toggles.categoryChannel(w.app, def.key), room.id, `the ${def.key} category sends to its room`);
    }
  }
  w.cleanup();
});

test('/logs the second time reuses the rooms and creates nothing', async () => {
  const w = fresh();
  const category = w.ch('logCategory');
  const first = await ensureLogChannels(w.app, w.guild);
  const ids = first.created.map((e) => e.channel.id).sort();

  const second = await ensureLogChannels(w.app, w.guild);
  eq(second.created.length, 0, 'nothing created on the re-run');
  eq(second.existed.length, LOG_ROOMS.length, 'every room reported as already there');
  eq(roomsIn(w, category.id).length, LOG_ROOMS.length, 'no duplicate rooms');
  eq(second.existed.map((e) => e.channel.id).sort(), ids, 'the same rooms are reused');
  eq(
    LOG_ROOMS.flatMap((def) => def.routes.map((route) => w.store.getPath(`settings.logChannels.${route}`))).sort(),
    LOG_ROOMS.flatMap((def) => def.routes.map(() => ids[LOG_ROOMS.indexOf(def)])).sort(),
    'the routes still point at the first run rooms',
  );

  // Through the command, the person sees "Already there" and no duplicate.
  const logMgr = w.makeMember('100000000000000070', {
    name: 'LogMgr',
    roleIds: [w.config.permissions.staffManagerRole],
  });
  const i = await slash(w, logMgr);
  assert(i.last().content.includes('Already there'), 'the command says the rooms are already there');
  assert(!i.last().content.includes('Created'), 'the command created nothing');
  eq(roomsIn(w, category.id).length, LOG_ROOMS.length, 'still one room per category');
  w.cleanup();
});

test('/logs refuses cleanly when the bot lacks Manage Channels', async () => {
  const w = fresh();
  const category = w.ch('logCategory');
  w.botPerms.delete('ManageChannels');

  let err = null;
  try {
    await ensureLogChannels(w.app, w.guild);
  } catch (e) {
    err = e;
  }
  assert(err, 'the setup fails instead of throwing a raw Discord error');
  eq(err.code, 'MISSING_MANAGE_CHANNELS');
  assert(/Manage Channels/.test(err.message), 'the message names the permission the bot needs');
  eq(roomsIn(w, category.id).length, 0, 'no room was created');
  eq(w.store.getPath('settings.logChannels.members'), undefined, 'nothing was written to the store');

  // The command shows that message to the admin, in the same reply.
  const logMgr = w.makeMember('100000000000000070', {
    name: 'LogMgr',
    roleIds: [w.config.permissions.staffManagerRole],
  });
  const i = await slash(w, logMgr);
  assert(/Manage Channels/.test(i.last().content), 'the command replies with the permission it needs');
  eq(roomsIn(w, category.id).length, 0, 'the command created nothing either');
  w.cleanup();
});

test('/logs keeps the ticket, protection and security log rooms it does not replace', async () => {
  const w = fresh();
  const category = w.ch('logCategory');
  // The rooms the code still sends to, sitting inside the same category.
  const ticket = w.makeChannel('1581564564628185161', { name: 'ticket-log', parentId: category.id });
  const protection = w.makeChannel('1581564564628185162', { name: 'protection-log', parentId: category.id });
  const security = w.makeChannel('1581564564628185163', { name: 'security-log', parentId: category.id });
  // A room the bot made before the rebuild: it is replaced by the category rooms.
  const legacy = w.makeChannel('1581564564628185164', { name: 'member-log', parentId: category.id });
  // A room that was never a log room.
  const other = w.makeChannel('1581564564628185165', { name: 'general-chat', parentId: category.id });

  const retiredKeys = RETIRED_ROOMS.map((d) => d.key);
  assert(!retiredKeys.includes('ticketLogs'), 'ticketLogs is not retired');
  assert(!retiredKeys.includes('protectionLogs'), 'protectionLogs is not retired');
  assert(!retiredKeys.includes('securityLogs'), 'securityLogs is not retired');

  // A plain run only creates: nothing that already exists is deleted.
  await ensureLogChannels(w.app, w.guild);
  for (const ch of [ticket, protection, security, legacy, other]) {
    assert(w.guild.channels.cache.get(ch.id), `${ch.name} survives a run without cleanup`);
  }

  // Deleting the old split rooms is opt-in, and it still spares the rooms the
  // logging system keeps using.
  await ensureLogChannels(w.app, w.guild, { cleanup: true });
  assert(w.guild.channels.cache.get(ticket.id), 'the ticket log room survives cleanup');
  assert(w.guild.channels.cache.get(protection.id), 'the protection log room survives cleanup');
  assert(w.guild.channels.cache.get(security.id), 'the security log room survives cleanup');
  assert(!w.guild.channels.cache.get(legacy.id), 'the old member-log room is removed by cleanup');
  assert(w.guild.channels.cache.get(other.id), 'an unrelated room is never touched');
  eq(roomsIn(w, category.id).length, LOG_ROOMS.length + 4, 'the eight category rooms plus the four rooms that stay');

  // The command exposes the same switch.
  const logMgr = w.makeMember('100000000000000070', {
    name: 'LogMgr',
    roleIds: [w.config.permissions.staffManagerRole],
  });
  const legacy2 = w.makeChannel('1581564564628185166', { name: 'role-log', parentId: category.id });
  const i = await slash(w, logMgr, {});
  assert(w.guild.channels.cache.get(legacy2.id), 'a plain /logs run leaves the old rooms alone');
  assert(!i.last().content.includes('Removed'), 'and says nothing was removed');
  const i2 = await slash(w, logMgr, { cleanup: true });
  assert(!w.guild.channels.cache.get(legacy2.id), '/logs cleanup:true removes the old room');
  assert(i2.last().content.includes('Removed old room'), 'the command reports the removal');
  w.cleanup();
});

test('/logs lets the guild owner in even when the staff role is unset', async () => {
  const w = fresh();
  const category = w.ch('logCategory');
  // No log-manager role configured at all: the owner must still get through.
  w.config.permissions.staffManagerRole = null;
  const owner = w.makeMember(w.guild.ownerId, { name: 'Owner', roleIds: [], perms: [] });
  const i = await slash(w, owner);
  eq(roomsIn(w, category.id).length, LOG_ROOMS.length, 'the owner created every room');
  assert(i.last().content.includes('Created'), 'the owner sees the created rooms');
  assert(!i.last().content.includes("You don't have permission!"), 'the owner is not refused');
  w.cleanup();
});

test('/logs lets an Administrator and the bot owner account in, and refuses a plain member with the reason', async () => {
  const w = fresh();
  const category = w.ch('logCategory');
  const admin = w.makeMember('300000000000004001', { name: 'Admin', roleIds: [], perms: ['Administrator'] });
  await slash(w, admin);
  eq(roomsIn(w, category.id).length, LOG_ROOMS.length, 'an Administrator can build the rooms');

  // The bot owner's own account passes even with no roles and no Administrator.
  const botOwner = w.makeMember('1093503191951347783', { name: 'BotOwner', roleIds: [], perms: [] });
  const w2 = fresh();
  const category2 = w2.ch('logCategory');
  await slash(w2, botOwner);
  eq(roomsIn(w2, category2.id).length, LOG_ROOMS.length, 'the bot owner account can build the rooms');

  // A plain member is refused, and the refusal says which check failed.
  const w3 = fresh();
  const category3 = w3.ch('logCategory');
  const plain = w3.makeMember('300000000000004002', { name: 'Plain', roleIds: [], perms: [] });
  const i = await slash(w3, plain);
  const said = i.last().content;
  assert(said.includes("You don't have permission!"), 'the refusal still reads the same way');
  assert(said.includes('server owner: no'), 'it reports the owner check');
  assert(said.includes('Administrator: no'), 'it reports the Administrator check');
  assert(said.includes('log-manager role: no'), 'it reports the role check');
  assert(said.includes('bot owner account: no'), 'it reports the bot-owner check');
  assert(said.includes(`you are ${plain.id}`), 'it names the member it checked');
  eq(roomsIn(w3, category3.id).length, 0, 'a plain member created nothing');
  w.cleanup();
  w2.cleanup();
  w3.cleanup();
});

test('/logs takes an explicit category and refuses a room that is not a category', async () => {
  const w = fresh();
  const other = w.makeChannel('1581564564628185199', { name: 'logs-2027' });
  other.type = 4;
  const r = await ensureLogChannels(w.app, w.guild, { categoryId: other.id });
  eq(r.category.id, other.id);
  eq(roomsIn(w, other.id).length, LOG_ROOMS.length, 'the rooms land in the category it was given');
  eq(roomsIn(w, w.ch('logCategory').id).length, 0, 'the default category stays empty');

  let err = null;
  try {
    await ensureLogChannels(w.app, w.guild, { categoryId: w.chat.id });
  } catch (e) {
    err = e;
  }
  assert(err && /not a category channel/.test(err.message), 'a text room is refused with a clear message');

  let missing = null;
  try {
    await ensureLogChannels(w.app, w.guild, { categoryId: '1581564564628185177' });
  } catch (e) {
    missing = e;
  }
  assert(missing && /was not found/.test(missing.message), 'an id that is not in this server is refused');
  eq(LOG_CHANNELS.length, LOG_ROOMS.length);
  w.cleanup();
});

run('log rooms');
