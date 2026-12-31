'use strict';

// Phase 2 access-control re-checks: the ticket member-add path, closing someone
// else's ticket, a panel pointing at a privileged role, and the owner gate.
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const { Registry, hasAccess } = require('../src/commands');

function ticketRecord(channelId, guildId, ownerId) {
  return {
    channelId,
    guildId,
    userId: ownerId,
    status: 'open',
    type: 'support',
    added: [],
    notes: [],
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    priority: 'normal',
  };
}

test('tickets: a plain member cannot add anyone through the add-member modal', async () => {
  const w = await createWorld();
  const channel = w.ch('ticketPanel');
  const owner = w.makeMember('300000000000002001', { name: 'owner', roleIds: [], perms: [] });
  w.app.tickets.records.set(channel.id, ticketRecord(channel.id, w.guild.id, owner.id));
  let edited = 0;
  channel.permissionOverwrites = {
    cache: new Map(),
    edit: async () => {
      edited += 1;
    },
  };
  const i = w.interaction('modal', {
    customId: 'ticket:addmodal',
    user: { id: w.user.id },
    member: w.user,
    channel,
    fields: { userId: '300000000000002002' },
  });
  await w.app.tickets.submitAdd(i);
  const reply = JSON.stringify(i.last());
  assert(/permission/i.test(reply), `the member-add modal refuses a non-staff member: ${reply}`);
  eq(edited, 0, 'no channel overwrite was touched');
  w.app.tickets.records.delete(channel.id);
  w.cleanup();
});

test('tickets: a stranger cannot close a ticket that is not theirs', async () => {
  const w = await createWorld();
  const channel = w.ch('ticketPanel');
  const owner = w.makeMember('300000000000002003', { name: 'owner', roleIds: [], perms: [] });
  w.app.tickets.records.set(channel.id, ticketRecord(channel.id, w.guild.id, owner.id));
  const i = w.interaction('button', { customId: 'ticket:close', user: { id: w.user2.id }, member: w.user2, channel });
  await w.app.tickets.close(i);
  assert(/permission/i.test(JSON.stringify(i.last())), "closing another member's ticket is refused");
  eq(w.app.tickets.get(channel.id).status, 'open', 'the ticket stays open');
  w.app.tickets.records.delete(channel.id);
  w.cleanup();
});

test('panels: the role path behind every self-service panel refuses a privileged role', async () => {
  const w = await createWorld();
  const member = w.user;
  const adminRoleId = w.config.roles.admin;
  const ok = await w.app.reactionRoles.roleOp(member, adminRoleId, 'add');
  eq(ok, false, 'an admin role is never granted by a self-service panel');
  eq(member.roles.cache.has(adminRoleId), false, 'and the member does not end up with it');
  const plainRoleId = Object.keys(w.config.reactionRoles)[0];
  const okPlain = await w.app.reactionRoles.roleOp(member, plainRoleId, 'add');
  eq(okPlain, true, 'an ordinary colour role still works');
  w.cleanup();
});

test('owner-only commands stay closed to an admin-role member', async () => {
  const w = await createWorld();
  const registry = new Registry();
  const adminMember = w.makeMember('300000000000002004', {
    name: 'admin',
    roleIds: [w.config.roles.admin],
    perms: ['Administrator'],
  });
  for (const name of ['sweep']) {
    const cmd = registry.get(name);
    assert(cmd && cmd.access === 'owner', `${name} is owner-gated`);
    eq(hasAccess(w.app, adminMember, cmd), false, `an Administrator still cannot run ${name}`);
    const owner = w.makeMember(w.guild.ownerId, { name: 'owner', roleIds: [], perms: [] });
    eq(hasAccess(w.app, owner, cmd), true, 'the server owner can');
  }
  w.cleanup();
});

run('phase 2 access tests');
