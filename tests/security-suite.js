'use strict';

// The security suite: shared trust list, verification gate, honeypot room,
// anti-raid (batch 1) plus anti-link, beast mode and AutoMod (batch 2). Everything runs against the in-memory Discord
// world in tests/helpers/mocks.js — no token, no network.
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');

const { securityCard } = require('../src/security/cards');
const trust = require('../src/security/trust');
const verification = require('../src/security/verification');
const honeypot = require('../src/security/honeypot');
const antiraid = require('../src/security/antiraid');
const antilink = require('../src/security/antilink');
const beast = require('../src/security/beast');
const automod = require('../src/security/automod');
const { routeFor } = require('../src/security/log');

const VERIFY_CHANNEL = '900000000000000101';
const TRAP_CHANNEL = '900000000000000102';
const VERIFIED_ROLE = '900000000000000201';
const UNVERIFIED_ROLE = '900000000000000202';
const TRUSTED_ROLE = '900000000000000203';

function addRole(world, id, name, position = 5) {
  world.guild.roles.cache.set(id, { id, name, position, managed: false, color: 0, permissions: { bitfield: 0n } });
  return world.guild.roles.cache.get(id);
}

function prepare(world) {
  resetModuleState();
  world.verifyChannel = world.makeChannel(VERIFY_CHANNEL, { name: 'verify' });
  world.trapChannel = world.makeChannel(TRAP_CHANNEL, { name: 'trap' });
  addRole(world, VERIFIED_ROLE, 'Verified', 6);
  addRole(world, UNVERIFIED_ROLE, 'Unverified', 5);
  addRole(world, TRUSTED_ROLE, 'Trusted', 7);
  return world;
}

function verifyConfig(world, patch) {
  return verification.setConfig(world.app, {
    enabled: true,
    mode: 'button',
    channelId: VERIFY_CHANNEL,
    verifiedRoleId: VERIFIED_ROLE,
    unverifiedRoleId: UNVERIFIED_ROLE,
    timeoutMinutes: 10,
    timeoutAction: 'kick',
    maxAttempts: 3,
    ...patch,
  });
}

const newMember = (world, id, extra = {}) => world.makeMember(id, { name: `new${String(id).slice(-4)}`, ...extra });

// The mock records the payload it was handed, so embeds are still builders here.
const hasLog = (world, channelId, needle) =>
  world.sentTo(channelId).some((s) => JSON.stringify(s.payload).includes(needle));

function resetModuleState() {
  verification._resetState();
  antiraid._resetState();
}

// ---------------------------------------------------------------------------
// house card
// ---------------------------------------------------------------------------
test('card: lowercase bold title, one quoted body, no footer', () => {
  const embed = securityCard({ title: 'Verification Started', lines: ['سطر أول', { name: 'عضو', value: '<@1>' }] });
  const data = embed.toJSON();
  eq(data.title, '**verification started**', 'title is lowercase and bold');
  eq(data.footer, undefined, 'no footer');
  eq(data.fields.length, 1, 'one body field');
  eq(data.fields[0].name, '\u200b', 'body field is the invisible-name field');
  const lines = data.fields[0].value.split('\n');
  assert(
    lines.every((l) => l === '>' || l.startsWith('> ')),
    'every body line is quoted',
  );
  assert(data.fields[0].value.includes('**عضو**'), 'labelled line keeps its bold heading');
});

// ---------------------------------------------------------------------------
// trust list
// ---------------------------------------------------------------------------
test('trust: protected owner and legacy badwords exemptions are trusted out of the box', async () => {
  const w = await createWorld();
  try {
    const legacy = String(w.config.badwordsExemptUsers[0]);
    assert(trust.isTrustedId(w.app, legacy), 'legacy exemption counts as trusted');
    assert(trust.isTrustedId(w.app, '1093503191951347783'), 'protected owner is trusted');
    assert(!trust.isTrustedId(w.app, w.user.id), 'a regular member is not trusted');
  } finally {
    w.cleanup();
  }
});

test('trust: add/remove a user and a role, and role trust reaches the member', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    const added = trust.addUser(w.app, w.user.id);
    assert(added.changed, 'user added');
    assert(trust.isTrusted(w.app, w.user), 'member is trusted through the user list');
    eq(trust.addUser(w.app, w.user.id).changed, false, 'adding twice reports no change');

    const withRole = w.makeMember('100000000000000090', { name: 'RoleGuy', roleIds: [TRUSTED_ROLE] });
    assert(!trust.isTrusted(w.app, withRole), 'role member not trusted yet');
    assert(trust.addRole(w.app, TRUSTED_ROLE).changed, 'role added');
    assert(trust.isTrusted(w.app, withRole), 'role membership now grants trust');

    assert(trust.removeRole(w.app, TRUSTED_ROLE).changed, 'role removed');
    assert(!trust.isTrusted(w.app, withRole), 'role trust withdrawn');
    assert(trust.removeUser(w.app, w.user.id).changed, 'user removed');
    assert(!trust.isTrusted(w.app, w.user), 'user trust withdrawn');
  } finally {
    w.cleanup();
  }
});

// ---------------------------------------------------------------------------
// verification
// ---------------------------------------------------------------------------
test('verification: disabled means a join is never gated', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    verification.setConfig(w.app, { enabled: false });
    const member = newMember(w, '100000000000000201');
    const res = await verification.onJoin(w.app, member);
    eq(res.gated, false, 'not gated');
    eq(verification.pendingCount(w.app), 0, 'nothing pending');
    assert(!member.roles.cache.has(VERIFIED_ROLE), 'no verified role granted');
  } finally {
    w.cleanup();
  }
});

test('verification: a join is held, told where to go, and passing grants the verified role', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    verifyConfig(w, {});
    const member = newMember(w, '100000000000000202');
    const res = await verification.onJoin(w.app, member);
    eq(res.gated, true, 'member gated');
    assert(member.roles.cache.has(UNVERIFIED_ROLE), 'unverified role applied');
    assert(!member.roles.cache.has(VERIFIED_ROLE), 'verified role not granted yet');
    eq(verification.pendingCount(w.app), 1, 'one pending record');

    const notice = w.sentTo(VERIFY_CHANNEL).pop();
    assert(notice, 'a notice was posted in the verify room');
    eq(notice.payload.components[0].components[0].data.custom_id, 'verify:confirm', 'confirm button on the notice');
    assert(
      w.sent.some((s) => s.channelId === `dm:${member.id}`),
      'the member also got the instructions by DM',
    );

    const interaction = w.interaction('button', { customId: 'verify:confirm', member });
    const handled = await w.app.security.handleInteraction(interaction);
    eq(handled, true, 'interaction handled by the security suite');
    assert(member.roles.cache.has(VERIFIED_ROLE), 'verified role granted on pass');
    assert(!member.roles.cache.has(UNVERIFIED_ROLE), 'unverified role removed');
    eq(verification.pendingCount(w.app), 0, 'pending cleared');
    assert(hasLog(w, w.config.channels.protectionLogs, 'verification passed'), 'pass event logged');
  } finally {
    w.cleanup();
  }
});

test('verification: allowlisted user and allowlisted role skip the gate', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    verifyConfig(w, { allowUsers: ['100000000000000203'], allowRoles: [TRUSTED_ROLE] });

    const byUser = newMember(w, '100000000000000203');
    eq((await verification.onJoin(w.app, byUser)).gated, false, 'allowlisted user not gated');
    assert(byUser.roles.cache.has(VERIFIED_ROLE), 'allowlisted user gets the verified role straight away');

    const byRole = newMember(w, '100000000000000204', { roleIds: [TRUSTED_ROLE] });
    eq((await verification.onJoin(w.app, byRole)).gated, false, 'allowlisted role not gated');
    assert(byRole.roles.cache.has(VERIFIED_ROLE), 'role allowlist grants the verified role');

    const gated = newMember(w, '100000000000000205');
    eq((await verification.onJoin(w.app, gated)).gated, true, 'everybody else is gated');
  } finally {
    w.cleanup();
  }
});

test('verification: captcha mode issues an image captcha, rejects a wrong code and accepts the right one', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    verifyConfig(w, { mode: 'captcha' });
    const member = newMember(w, '100000000000000206');
    await verification.onJoin(w.app, member);

    const panel = w.sentTo(VERIFY_CHANNEL).pop();
    eq(panel.payload.components[0].components[0].data.custom_id, 'verify:captcha', 'captcha button on the notice');

    const openCaptcha = w.interaction('button', { customId: 'verify:captcha', member });
    await w.app.security.handleInteraction(openCaptcha);
    const reply = openCaptcha.last();
    assert(Array.isArray(reply.files) && reply.files.length === 1, 'a captcha image is attached');
    eq(reply.files[0].name, 'captcha.png', 'image file name');

    const stored = verification._codes.get(`${w.guild.id}:${member.id}`);
    assert(stored && stored.code, 'the code was stored for this member');

    const wrong = w.interaction('modal', { customId: 'verify:modal', member, fields: { code: 'ZZZZZ' } });
    await w.app.security.handleInteraction(wrong);
    assert(!member.roles.cache.has(VERIFIED_ROLE), 'wrong captcha grants nothing');
    eq(verification.getPending(w.app, w.guild.id, member.id).attempts, 1, 'attempt counted');
    assert(String(wrong.last().embeds[0].data.title).includes('إجابة غلط'), 'wrong answer card');

    const right = w.interaction('modal', {
      customId: 'verify:modal',
      member,
      fields: { code: stored.code.toLowerCase() },
    });
    await w.app.security.handleInteraction(right);
    assert(member.roles.cache.has(VERIFIED_ROLE), 'correct captcha (any case) passes');
  } finally {
    w.cleanup();
  }
});

test('verification: passcode mode checks the configured passcode', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    verifyConfig(w, { mode: 'passcode', passcode: 'goaz-2026' });
    const member = newMember(w, '100000000000000207');
    await verification.onJoin(w.app, member);
    assert(
      w.sent.some((s) => s.channelId === `dm:${member.id}` && JSON.stringify(s.payload).includes('goaz-2026')),
      'the passcode is sent in the DM, never in the public room',
    );
    assert(
      !JSON.stringify(w.sentTo(VERIFY_CHANNEL).map((s) => s.payload)).includes('goaz-2026'),
      'the passcode never appears in the verify room',
    );

    const wrong = w.interaction('modal', { customId: 'verify:modal', member, fields: { code: 'nope' } });
    await w.app.security.handleInteraction(wrong);
    assert(!member.roles.cache.has(VERIFIED_ROLE), 'wrong passcode rejected');

    const right = w.interaction('modal', { customId: 'verify:modal', member, fields: { code: 'goaz-2026' } });
    await w.app.security.handleInteraction(right);
    assert(member.roles.cache.has(VERIFIED_ROLE), 'right passcode passes');
  } finally {
    w.cleanup();
  }
});

test('verification: running out of attempts kicks the member and logs it', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    verifyConfig(w, { mode: 'passcode', passcode: 'secret', maxAttempts: 2 });
    const member = newMember(w, '100000000000000208');
    await verification.onJoin(w.app, member);

    for (let i = 0; i < 2; i += 1) {
      const bad = w.interaction('modal', { customId: 'verify:modal', member, fields: { code: 'bad' } });
      await w.app.security.handleInteraction(bad);
    }
    assert(
      member.calls.some((c) => c[0] === 'kick'),
      'member was kicked after the last attempt',
    );
    eq(verification.pendingCount(w.app), 0, 'pending cleared');
  } finally {
    w.cleanup();
  }
});

test('verification: the timeout sweep kicks expired members and leaves them when configured to leave', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    verifyConfig(w, { timeoutMinutes: 10, timeoutAction: 'kick' });
    const kicked = newMember(w, '100000000000000209');
    await verification.onJoin(w.app, kicked);

    // not expired yet
    eq(await verification.sweep(w.app, Date.now()), 0, 'nothing expires before the deadline');
    eq(await verification.sweep(w.app, Date.now() + 11 * 60 * 1000), 1, 'one member acted on after the deadline');
    assert(
      kicked.calls.some((c) => c[0] === 'kick'),
      'expired member kicked',
    );
    eq(verification.pendingCount(w.app), 0, 'pending cleared after the kick');

    verifyConfig(w, { timeoutAction: 'leave' });
    const left = newMember(w, '100000000000000210');
    await verification.onJoin(w.app, left);
    eq(await verification.sweep(w.app, Date.now() + 11 * 60 * 1000), 1, 'sweep acted on the second member');
    assert(!left.calls.some((c) => c[0] === 'kick'), 'leave mode never kicks');
    assert(hasLog(w, w.config.channels.protectionLogs, 'verification timed out'), 'timeout event logged');
  } finally {
    w.cleanup();
  }
});

test('verification: unverified members cannot talk outside the verify room', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    verifyConfig(w, {});
    const member = newMember(w, '100000000000000211');
    await verification.onJoin(w.app, member);

    const blocked = w.say(member, w.chat, 'مرحبا');
    eq(await w.app.security.handleMessage(blocked), true, 'message outside the verify room is consumed');
    assert(blocked.deleted, 'message deleted');

    const allowed = w.say(member, w.verifyChannel, 'محتاج مساعدة');
    eq(await w.app.security.handleMessage(allowed), false, 'the verify room stays open');
    assert(!allowed.deleted, 'message in the verify room is kept');
  } finally {
    w.cleanup();
  }
});

// ---------------------------------------------------------------------------
// honeypot
// ---------------------------------------------------------------------------
test('honeypot: a normal member in the trap room is punished and the message deleted', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    honeypot.setConfig(w.app, { enabled: true, channelIds: [TRAP_CHANNEL], action: 'kick' });
    const msg = w.say(w.user, w.trapChannel, 'free nitro here');
    eq(await w.app.security.handleMessage(msg), true, 'message consumed');
    assert(msg.deleted, 'message deleted');
    assert(
      w.user.calls.some((c) => c[0] === 'kick'),
      'poster kicked',
    );
    assert(hasLog(w, w.config.channels.protectionLogs, 'honeypot triggered'), 'honeypot event logged');
  } finally {
    w.cleanup();
  }
});

test('honeypot: trusted members and bots are exempt, and ban mode bans', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    honeypot.setConfig(w.app, { enabled: true, channelIds: [TRAP_CHANNEL], action: 'ban' });
    trust.addUser(w.app, w.user.id);
    const trustedMsg = w.say(w.user, w.trapChannel, 'أنا موثوق');
    eq(await w.app.security.handleMessage(trustedMsg), false, 'trusted member is left alone');
    assert(!trustedMsg.deleted, 'trusted message kept');

    const bot = w.makeMember('100000000000000212', { name: 'Helper', bot: true });
    const botMsg = w.say(bot, w.trapChannel, 'integration notice');
    eq(await w.app.security.handleMessage(botMsg), false, 'bot message ignored');

    const offender = w.makeMember('100000000000000213', { name: 'Spammer' });
    const bad = w.say(offender, w.trapChannel, 'scam');
    eq(await w.app.security.handleMessage(bad), true, 'offender consumed');
    assert(w.bans && w.bans.has(offender.id), 'ban mode bans the poster');
  } finally {
    w.cleanup();
  }
});

test('honeypot: a message in another room is untouched', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    honeypot.setConfig(w.app, { enabled: true, channelIds: [TRAP_CHANNEL] });
    const msg = w.say(w.user, w.chat, 'كلام عادي');
    eq(await w.app.security.handleMessage(msg), false, 'not a trap room');
    assert(!msg.deleted, 'message kept');
    assert(!w.user.calls.some((c) => c[0] === 'kick'), 'nobody punished');
  } finally {
    w.cleanup();
  }
});

// ---------------------------------------------------------------------------
// anti-raid
// ---------------------------------------------------------------------------
function inviteList(world, codes) {
  const channel = world.chat;
  const deleted = [];
  world.guild.invites._list = codes.map((code) => ({
    code,
    channelId: channel.id,
    uses: 3,
    maxAge: 86400,
    maxUses: 0,
    temporary: false,
    async delete() {
      deleted.push(code);
    },
  }));
  return { invites: world.guild.invites._list, deleted };
}

test('antiraid: joins below the threshold do nothing', async () => {
  const w = await createWorld();
  try {
    resetModuleState();
    antiraid.setConfig(w.app, { enabled: true, joinThreshold: 4, windowSeconds: 60 });
    for (let i = 0; i < 3; i += 1) {
      const m = newMember(w, `1000000000000003${i}0`);
      const res = await w.app.security.onMemberJoin(m);
      eq(res.raid, false, `join ${i + 1} is not a raid`);
    }
    eq(antiraid.getState(w.app, w.guild.id), null, 'no raid state');
  } finally {
    w.cleanup();
  }
});

test('antiraid: a join surge pauses invites, locks rooms, punishes the burst, logs and alerts the owner', async () => {
  const w = await createWorld();
  try {
    resetModuleState();
    const invites = inviteList(w, ['alpha', 'beta']);
    antiraid.setConfig(w.app, {
      enabled: true,
      joinThreshold: 3,
      windowSeconds: 60,
      punishJoiners: 'kick',
      pauseInvites: true,
      lockChannels: true,
      alertOwner: true,
    });
    const joiners = [];
    let last = { raid: false };
    for (let i = 0; i < 3; i += 1) {
      const m = newMember(w, `1000000000000004${i}0`);
      joiners.push(m);
      last = await w.app.security.onMemberJoin(m);
    }
    eq(last.raid, true, 'the third join trips the threshold');
    const state = antiraid.getState(w.app, w.guild.id);
    assert(state && state.active, 'raid state is active');
    eq(state.joiners.length, 3, 'all three burst joiners recorded');
    eq(invites.deleted.sort(), ['alpha', 'beta'], 'cached invites deleted (the closest Discord gets to pausing them)');
    eq(state.savedInvites.length, 2, 'invites saved for restore');
    assert(state.lockedChannels.includes(w.chat.id), 'general room locked');
    assert(
      !state.lockedChannels.includes(w.config.channels.protectionLogs),
      'log rooms stay open so the report can land',
    );
    assert(
      joiners.every((m) => m.calls.some((c) => c[0] === 'kick')),
      'every burst account was kicked',
    );
    assert(hasLog(w, w.config.channels.protectionLogs, 'anti-raid triggered'), 'raid event logged');
    assert(
      w.sent.some((s) => s.channelId === `dm:${w.guild.ownerId}`),
      'the owner was alerted by DM',
    );
  } finally {
    w.cleanup();
  }
});

test('antiraid: trusted accounts and the owner are never punished in the burst', async () => {
  const w = await createWorld();
  try {
    resetModuleState();
    trust.addUser(w.app, '100000000000000510');
    antiraid.setConfig(w.app, { enabled: true, joinThreshold: 2, windowSeconds: 60, punishJoiners: 'ban' });
    const trusted = newMember(w, '100000000000000510');
    const normal = newMember(w, '100000000000000511');
    await w.app.security.onMemberJoin(trusted);
    await w.app.security.onMemberJoin(normal);
    assert(!w.bans || !w.bans.has(trusted.id), 'trusted account spared');
    assert(w.bans && w.bans.has(normal.id), 'normal account banned');
  } finally {
    w.cleanup();
  }
});

test('antiraid: release unlocks the rooms, restores the invites and clears the state', async () => {
  const w = await createWorld();
  try {
    resetModuleState();
    inviteList(w, ['gamma']);
    const created = [];
    w.chat.createInvite = async (opts) => {
      created.push(opts);
      return { code: `restored-${created.length}` };
    };
    antiraid.setConfig(w.app, { enabled: true, joinThreshold: 2, windowSeconds: 60, punishJoiners: 'none' });
    await w.app.security.onMemberJoin(newMember(w, '100000000000000520'));
    await w.app.security.onMemberJoin(newMember(w, '100000000000000521'));
    assert(antiraid.isActive(w.app, w.guild.id), 'raid active');

    const res = await antiraid.release(w.app, w.guild, 'test release');
    eq(res.released, true, 'released');
    assert(res.unlocked > 0, 'rooms unlocked');
    eq(created.length, 1, 'the saved invite was recreated');
    eq(antiraid.isActive(w.app, w.guild.id), false, 'state cleared');
    assert(
      w.chat.overwriteEdits.some((e) => e.perms.SendMessages === null),
      'SendMessages overwrite removed on unlock',
    );
  } finally {
    w.cleanup();
  }
});

test('antiraid: the sweep releases an expired raid, and a join during a raid is punished at once', async () => {
  const w = await createWorld();
  try {
    resetModuleState();
    antiraid.setConfig(w.app, {
      enabled: true,
      joinThreshold: 2,
      windowSeconds: 60,
      punishJoiners: 'kick',
      autoUnlockMinutes: 5,
    });
    await w.app.security.onMemberJoin(newMember(w, '100000000000000530'));
    await w.app.security.onMemberJoin(newMember(w, '100000000000000531'));
    const state = antiraid.getState(w.app, w.guild.id);
    assert(state.active, 'raid active');

    const late = newMember(w, '100000000000000532');
    await w.app.security.onMemberJoin(late);
    assert(
      late.calls.some((c) => c[0] === 'kick'),
      'a join during the raid is punished immediately',
    );

    eq(await antiraid.sweep(w.app, Date.now()), 0, 'not expired yet');
    eq(await antiraid.sweep(w.app, state.endsAt + 1000), 1, 'expired raid released');
    eq(antiraid.isActive(w.app, w.guild.id), false, 'state cleared');
  } finally {
    w.cleanup();
  }
});

// ---------------------------------------------------------------------------
// log routing + commands
// ---------------------------------------------------------------------------
test('log: security events use the security room when it exists and the protection room otherwise', async () => {
  const w = await createWorld();
  try {
    eq(routeFor(w.app), 'protectionLogs', 'falls back to the protection room');
    w.app.store.setPath('settings.logChannels.securityLogs', '900000000000000301');
    eq(routeFor(w.app), 'securityLogs', 'uses its own room once configured');
  } finally {
    w.cleanup();
  }
});

test('commands: .security, .trust, .honeypot and .antiraid answer with house cards', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    const { Registry } = require('../src/commands');
    const registry = new Registry();
    for (const name of ['security', 'trust', 'honeypot', 'antiraid', 'verify']) {
      assert(registry.get(name), `${name} command registered`);
    }

    const runCmd = async (name, args = []) => {
      const command = registry.get(name);
      const message = w.say(w.admin, w.chat, `.${name} ${args.join(' ')}`.trim());
      return command.run({ app: w.app, message, args, rest: args.join(' '), command, registry });
    };

    await runCmd('security');
    const status = w.sentTo(w.chat.id).pop();
    eq(status.payload.embeds[0].data.footer, undefined, 'status card has no footer');
    assert(JSON.stringify(status.payload).includes('حالة الحماية'), 'status card content');

    await runCmd('trust', ['add', `<@${w.user.id}>`]);
    assert(trust.isTrustedId(w.app, w.user.id), 'trust add works through the command');

    await runCmd('honeypot', ['add', `<#${TRAP_CHANNEL}>`]);
    assert(honeypot.cfg(w.app).channelIds.includes(TRAP_CHANNEL), 'honeypot add works');

    await runCmd('antiraid', ['threshold', '5', '30']);
    const raidCfg = antiraid.cfg(w.app);
    eq(raidCfg.joinThreshold, 5, 'threshold updated');
    eq(raidCfg.windowSeconds, 30, 'window updated');

    await runCmd('verify', ['mode', 'captcha']);
    eq(verification.cfg(w.app).mode, 'captcha', 'mode updated');

    await runCmd('verify', ['timeout', '7', 'leave']);
    eq(verification.cfg(w.app).timeoutAction, 'leave', 'timeout action updated');
  } finally {
    w.cleanup();
  }
});

test('events: the real GuildMemberAdd handler runs the gate for a joining member', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    verifyConfig(w, {});
    const { onMemberAdd } = require('../src/events/memberAndGuildEvents');
    const member = newMember(w, '100000000000000601');
    await onMemberAdd(w.app, member);
    eq(verification.pendingCount(w.app), 1, 'the join went through the verification gate');
    assert(member.roles.cache.has(UNVERIFIED_ROLE), 'unverified role applied from the event path');
  } finally {
    w.cleanup();
  }
});

// ---------------------------------------------------------------------------
// batch 2: anti-link
// ---------------------------------------------------------------------------
test('antilink: invite links, scam hosts and adult links are detected, allowlisted domains are not', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    const config = antilink.setConfig(w.app, { enabled: true, allowDomains: ['youtube.com'] });
    eq(antilink.scan('join https://discord.gg/abc123', config)[0].kind, 'invite', 'invite link');
    eq(antilink.scan('see discord.com/invite/xyz', config)[0].kind, 'invite', 'discord.com/invite form');
    eq(antilink.scan('free nitro at free-nitro-gift.com', config)[0].kind, 'scam', 'scam host');
    eq(antilink.scan('look dlscord.net', config)[0].kind, 'scam', 'look-alike discord host');
    eq(antilink.scan('https://www.pornhub.com/view', config)[0].kind, 'adult', 'adult host');
    eq(antilink.scan('https://youtube.com/watch?v=1', config).length, 0, 'allowlisted domain passes');
    eq(antilink.scan('https://example.com/page', config).length, 0, 'an ordinary link passes');
    eq(antilink.scan('no links here', config).length, 0, 'plain text passes');
  } finally {
    w.cleanup();
  }
});

test('antilink: a blocked link is deleted, logged, and trusted members are exempt', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    antilink.setConfig(w.app, { enabled: true, action: 'delete' });
    const msg = w.say(w.user, w.chat, 'خد https://discord.gg/free');
    eq(await w.app.security.handleMessage(msg), true, 'message consumed');
    assert(msg.deleted, 'message deleted');
    assert(hasLog(w, w.config.channels.protectionLogs, 'anti-link blocked'), 'anti-link event logged');

    trust.addUser(w.app, w.user2.id);
    const ok = w.say(w.user2, w.chat, 'https://discord.gg/ours');
    eq(await w.app.security.handleMessage(ok), false, 'trusted member not filtered');
    assert(!ok.deleted, 'trusted message kept');
  } finally {
    w.cleanup();
  }
});

test('antilink: timeout action times the poster out, and extra domains can be blocked', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    antilink.setConfig(w.app, { enabled: true, action: 'timeout', timeoutMinutes: 5, extraDomains: ['bad.example'] });
    const msg = w.say(w.user, w.chat, 'شوف https://bad.example/x');
    eq(await w.app.security.handleMessage(msg), true, 'custom domain blocked');
    assert(
      w.user.calls.some((c) => c[0] === 'timeout' && c[1] === 5 * 60 * 1000),
      'poster timed out for the configured minutes',
    );
  } finally {
    w.cleanup();
  }
});

// ---------------------------------------------------------------------------
// batch 2: beast mode
// ---------------------------------------------------------------------------
test('beast: off by default means risky messages are not punished by the mode', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    eq(beast.isActive(w.app), false, 'inactive by default');
    antilink.setConfig(w.app, { enabled: false });
    const msg = w.say(w.user, w.chat, 'https://discord.gg/raid');
    await w.app.security.handleMessage(msg);
    assert(!w.user.calls.some((c) => c[0] === 'timeout'), 'no punishment while the mode is off');
  } finally {
    w.cleanup();
  }
});

test('beast: once on, a risky link is punished on sight and the message removed', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    beast.setConfig(w.app, { enabled: true, action: 'timeout', timeoutMinutes: 30 });
    antilink.setConfig(w.app, { enabled: true });
    await beast.activate(w.app, { reason: 'test', by: w.admin.id, guild: w.guild });
    eq(beast.isActive(w.app), true, 'mode is on');

    const msg = w.say(w.user, w.chat, 'https://discord.gg/raid');
    eq(await w.app.security.handleMessage(msg), true, 'message consumed');
    assert(msg.deleted, 'message deleted');
    assert(
      w.user.calls.some((c) => c[0] === 'timeout' && c[1] === 30 * 60 * 1000),
      'punished on the first sight, no threshold',
    );
    assert(hasLog(w, w.config.channels.protectionLogs, 'beast mode punished'), 'punishment logged');

    const trusted = w.makeMember('100000000000000710', { name: 'Trusted' });
    trust.addUser(w.app, trusted.id);
    const safe = w.say(trusted, w.chat, 'https://discord.gg/ours');
    await w.app.security.handleMessage(safe);
    assert(!trusted.calls.some((c) => c[0] === 'timeout'), 'trusted member spared even in beast mode');
  } finally {
    w.cleanup();
  }
});

test('beast: turning it off restores the normal per-user limits', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    beast.setConfig(w.app, { enabled: true, action: 'kick' });
    await beast.activate(w.app, { reason: 'test', by: w.admin.id, guild: w.guild });
    const res = await beast.deactivate(w.app, { reason: 'by admin', by: w.admin.id });
    eq(res.wasActive, true, 'it was on');
    eq(beast.isActive(w.app), false, 'it is off');
    const msg = w.say(w.user, w.chat, 'https://discord.gg/raid');
    await w.app.security.handleMessage(msg);
    assert(!w.user.calls.some((c) => c[0] === 'kick'), 'no on-sight kick after turning it off');
  } finally {
    w.cleanup();
  }
});

test('beast: anti-raid turns it on automatically, and a duration expires it', async () => {
  const w = await createWorld();
  try {
    resetModuleState();
    beast.setConfig(w.app, { enabled: true, autoFromRaid: true, durationMinutes: 1, action: 'timeout' });
    antiraid.setConfig(w.app, { enabled: true, joinThreshold: 2, windowSeconds: 60, punishJoiners: 'none' });
    await w.app.security.onMemberJoin(newMember(w, '100000000000000720'));
    await w.app.security.onMemberJoin(newMember(w, '100000000000000721'));
    eq(beast.isActive(w.app), true, 'the raid turned beast mode on');
    const state = beast.getState(w.app);
    assert(state.endsAt > Date.now(), 'it carries an expiry');
    eq(beast.sweep(w.app, state.endsAt + 1000), true, 'expired by the sweep');
    eq(beast.isActive(w.app), false, 'off after expiry');
  } finally {
    w.cleanup();
  }
});

test('beast: an unauthorized admin grant punishes the executor while the mode is on', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    beast.setConfig(w.app, { enabled: true, action: 'kick', punishAdminAbuse: true });
    const executor = w.makeMember('100000000000000730', { name: 'Sneaky' });
    eq(await w.app.security.onAdminGrant(w.guild, executor.user), false, 'nothing happens while the mode is off');
    await beast.activate(w.app, { reason: 'test', by: w.admin.id, guild: w.guild });
    eq(await w.app.security.onAdminGrant(w.guild, executor.user), true, 'executor punished while the mode is on');
    assert(
      executor.calls.some((c) => c[0] === 'kick'),
      'executor kicked',
    );
  } finally {
    w.cleanup();
  }
});

// ---------------------------------------------------------------------------
// batch 2: AutoMod
// ---------------------------------------------------------------------------
test('automod: the plan maps the four toggles onto native triggers with block actions', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    trust.addRole(w.app, TRUSTED_ROLE);
    const config = automod.setConfig(w.app, { enabled: true, dryRun: true });
    eq(config.dryRun, true, 'dry run is the default');
    const specs = automod.plan(w.app);
    eq(specs.length, 4, 'four rules planned');
    const byKey = Object.fromEntries(specs.map((s) => [s.key, s.payload]));
    eq(byKey.keyword.triggerType, 1, 'keyword trigger');
    eq(byKey.mentions.triggerType, 5, 'mention spam trigger');
    eq(byKey.profanity.triggerType, 4, 'keyword preset trigger');
    eq(byKey.links.triggerType, 1, 'links ride on the keyword trigger (Discord has no native link rule)');
    assert(
      byKey.links.triggerMetadata.regexPatterns.some((r) => r.includes('https')),
      'link regex present',
    );
    eq(byKey.profanity.triggerMetadata.presets, [1], 'profanity preset');
    eq(byKey.mentions.triggerMetadata.mentionTotalLimit, 5, 'mention limit');
    assert(byKey.keyword.triggerMetadata.keywordFilter.length > 0, 'the existing bad-word list is reused');
    eq(byKey.keyword.actions[0].type, 1, 'block message action');
    assert(byKey.keyword.exemptRoles.includes(TRUSTED_ROLE), 'trusted roles are exempt');
    eq(byKey.keyword.eventType, 1, 'message send event');
  } finally {
    w.cleanup();
  }
});

test('automod: a dry run makes no API calls, a real apply creates then updates the rules', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    automod.setConfig(w.app, { enabled: true, dryRun: true });
    const dry = await automod.apply(w.app, w.guild);
    eq(dry.dryRun, true, 'dry run reported');
    eq(w.automodCreates, undefined, 'nothing was created');
    eq(dry.skipped.length, 4, 'all four listed as skipped');

    automod.setConfig(w.app, { dryRun: false });
    const first = await automod.apply(w.app, w.guild);
    eq(first.created.length, 4, 'four rules created');
    eq(w.automodCreates.length, 4, 'the manager really received them');

    const second = await automod.apply(w.app, w.guild);
    eq(second.created.length, 0, 'nothing created the second time');
    eq(second.updated.length, 4, 'all four edited instead');
    eq(w.guild.autoModerationRules._rules.length, 4, 'no duplicates');
  } finally {
    w.cleanup();
  }
});

test('automod: timeout action adds a timeout, toggles change the plan, clear removes only our rules', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    automod.setConfig(w.app, { enabled: true, dryRun: false, action: 'timeout', timeoutSeconds: 900 });
    const specs = automod.plan(w.app);
    const keyword = specs.find((s) => s.key === 'keyword').payload;
    assert(
      keyword.actions.some((a) => a.type === 3 && a.durationSeconds === 900),
      'timeout action with the configured duration',
    );

    automod.toggle(w.app, 'mentions');
    eq(
      automod.plan(w.app).some((s) => s.key === 'mentions'),
      false,
      'a disabled toggle drops its rule',
    );

    await automod.apply(w.app, w.guild);
    w.guild.autoModerationRules._rules.push({ id: '999', name: 'hand made rule', enabled: true });
    const cleared = await automod.clear(w.app, w.guild);
    eq(cleared.removed.length, 3, 'only the goaz rules were removed');
    eq(w.guild.autoModerationRules._rules.length, 1, 'the hand-made rule survived');
  } finally {
    w.cleanup();
  }
});

test('automod: the toggle page is admin-only and flipping a button updates the config', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    automod.setConfig(w.app, { enabled: true });
    const panel = automod.panelPayload(w.app);
    eq(panel.components[0].components.length, 4, 'four toggle buttons');
    eq(panel.components[1].components.length, 2, 'preview + apply');

    const beforeLinks = automod.cfg(w.app).links.enabled;
    const denied = w.interaction('button', { customId: 'secam:links', member: w.user });
    await w.app.security.handleInteraction(denied);
    eq(automod.cfg(w.app).links.enabled, beforeLinks, 'a normal member cannot toggle a rule');
    eq(denied.responses.length, 1, 'the member got a refusal');

    const before = automod.cfg(w.app).links.enabled;
    const allowed = w.interaction('button', { customId: 'secam:links', member: w.admin });
    await w.app.security.handleInteraction(allowed);
    eq(automod.cfg(w.app).links.enabled, !before, 'an admin toggles it');
  } finally {
    w.cleanup();
  }
});

test('commands: .antilink check, .beast on/off and .automod preview answer with house cards', async () => {
  const w = await createWorld();
  try {
    prepare(w);
    const { Registry } = require('../src/commands');
    const registry = new Registry();
    const runCmd = async (name, args = []) => {
      const command = registry.get(name);
      const message = w.say(w.admin, w.chat, `.${name} ${args.join(' ')}`.trim());
      return command.run({ app: w.app, message, args, rest: args.join(' '), command, registry });
    };

    await runCmd('antilink', ['check', 'https://discord.gg/x']);
    assert(JSON.stringify(w.sentTo(w.chat.id).pop().payload).includes('هيتمنع'), 'check reports a blocked link');

    await runCmd('beast', ['on']);
    eq(beast.isActive(w.app), true, 'beast on through the command');
    await runCmd('beast', ['off']);
    eq(beast.isActive(w.app), false, 'beast off through the command');

    await runCmd('automod', ['toggle', 'profanity']);
    eq(automod.cfg(w.app).profanity.enabled, false, 'toggle through the command');
    await runCmd('automod', ['preview']);
    const card = w.sentTo(w.chat.id).pop();
    eq(card.payload.embeds[0].data.footer, undefined, 'preview card has no footer');
  } finally {
    w.cleanup();
  }
});

run('security suite tests');
