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

run('permission tier tests');
