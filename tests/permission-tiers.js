'use strict';

// The three tiers side by side: a plain member, a staff member (support role)
// and a superuser, against representative gates of every kind.
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const { Registry, hasAccess } = require('../src/commands');

test('permissions: plain, staff and superuser each open only their own gates', async () => {
  const w = await createWorld();
  const registry = new Registry();
  const plain = w.makeMember('300000000000003001', { name: 'plain', roleIds: [], perms: [] });
  const staff = w.makeMember('300000000000003002', { name: 'staff', roleIds: [w.config.roles.support], perms: [] });
  const superuserId = (w.config.superusers && w.config.superusers[0]) || '1093503191951347783';
  const superuser = w.makeMember(superuserId, { name: 'superuser', roleIds: [], perms: [] });
  const ticketStaff = w.makeMember('300000000000003003', {
    name: 'ticketstaff',
    roleIds: [w.config.roles.support],
    perms: [],
  });

  const can = (member, name) => {
    const cmd = registry.get(name);
    assert(cmd, `${name} exists`);
    return hasAccess(w.app, member, cmd);
  };

  // Plain member: nothing gated.
  for (const name of ['say', 'rst', 'setprefix', 'dash', 'sweep', 'tcategory', 'tblacklist']) {
    eq(can(plain, name), false, `a plain member cannot run ${name}`);
  }

  // Staff: ticket staff actions open, admin/owner/superuser gates stay shut.
  const { isTicketStaff } = require('../src/utils/permissions');
  eq(isTicketStaff(ticketStaff, w.app), true, 'the support role is ticket staff');
  eq(isTicketStaff(plain, w.app), false, 'a plain member is not ticket staff');
  for (const name of ['tcategory', 'tblacklist']) {
    eq(can(ticketStaff, name), false, `ticket staff still cannot run the admin command ${name}`);
  }
  for (const name of ['say', 'rst', 'setprefix', 'dash', 'sweep']) {
    eq(can(staff, name), false, `staff cannot run ${name}`);
  }

  // Superuser: admin, superuser and owner gates all pass.
  for (const name of ['say', 'rst', 'setprefix', 'dash', 'sweep']) {
    eq(can(superuser, name), true, `a superuser can run ${name}`);
  }
  w.cleanup();
});

test('permissions: every owner gate reads the configured superuser list, not the built-in fallback', async () => {
  const w = await createWorld();
  // A third superuser added in config.json: only the app-aware call sees it.
  const customId = '300000000000005001';
  w.config.superusers = [customId];
  const custom = w.makeMember(customId, { name: 'custom', roleIds: [], perms: [] });
  const { isOwner, isStaffManager, canModerate, canManageRole } = require('../src/utils/permissions');
  const { hasAccess } = require('../src/commands');
  const registry = new Registry();

  eq(isOwner(custom, w.app), true, 'a configured superuser is the bot owner');
  eq(hasAccess(w.app, custom, registry.get('sweep')), true, 'the owner-only command opens for them');
  eq(isStaffManager(custom, w.app), true, 'the staff-manager gate passes the owner (isOwner gets app)');

  // The hierarchy gate: an owner may act on someone ranked above them.
  const higher = w.makeMember('300000000000005002', { name: 'higher', roleIds: ['700000000000000003'], perms: [] });
  eq(canModerate(custom, higher, null, w.app).ok, true, 'the owner may moderate a higher-ranked member');

  // Role management: an owner may touch a protected role.
  const adminRole = {
    id: w.config.roles.admin,
    name: 'Admin',
    position: 70,
    managed: false,
    guild: w.guild,
    permissions: { bitfield: 0n },
  };
  eq(canManageRole(w.app, custom, adminRole, w.guild).ok, true, 'the owner may manage a protected role');
  eq(canManageRole(w.app, higher, adminRole, w.guild).ok, false, 'a non-owner still cannot');
  w.cleanup();
});

run('permission tier tests');
