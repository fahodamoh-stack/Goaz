'use strict';

// Review of 3139777 — ticket side.
//
// Covers: partner invite validation (query strings, trailing text, discord.com
// /invite), whitespace-only server name, the rules-card panel restyle, the
// /staff refresh of a live saved panel, a partner ticket surviving a restart
// sweep, and a valid-but-wrong emoji id.

const fs = require('fs');
const os = require('os');
const path = require('path');

// Keep any accidental 777 database access inside a throwaway folder.
const tmp777 = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-tickets-review-777-'));
process.env.GLORY_777_DB_PATH = path.join(tmp777, '777.db');
process.env.GLORY_DISABLE_DATA_BACKUP = '1';
process.on('exit', () => {
  try {
    fs.rmSync(tmp777, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
});

const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const interactionCreate = require('../src/events/interactionCreate');
const messageCreate = require('../src/events/messageCreate');
const { Tickets } = require('../src/tickets/tickets');
const { parsePartnerInvite, REASONS } = require('../src/tickets/partnerLink');

const newWorld = async () => {
  const w = createWorld();
  await w.loadEmojis();
  return w;
};
const act = (w, i) => interactionCreate.execute(w.app, i);
const cmd = async (w, member, content, opts = {}) => {
  w.app.cooldowns.clear();
  const m = w.say(member, opts.channel || w.chat, content, opts.extra || {});
  await messageCreate.execute(w.app, m);
  return m;
};
const ticketSelect = async (w, member, type) => {
  const i = w.interaction('select', {
    customId: 'ticket:select',
    user: member.user,
    member,
    values: [type],
    channel: w.ch('ticketPanel'),
  });
  await act(w, i);
  return i;
};
const partnerModal = async (w, member, fields) => {
  const i = w.interaction('modal', {
    customId: 'ticket:partnermodal',
    user: member.user,
    member,
    channel: w.ch('ticketPanel'),
    fields,
  });
  await act(w, i);
  return i;
};
const slash = async (w, name, member, options) => {
  const i = w.interaction('chat', { commandName: name, member, user: member.user, options, channel: w.chat });
  await act(w, i);
  return i;
};

test('partner invite: query string and trailing text are accepted, host must be discord.gg', () => {
  const ok = [
    ['https://discord.gg/abc123', 'abc123'],
    ['https://discord.gg/abc123?event=1', 'abc123'],
    ['https://discord.gg/abc123/?event=1', 'abc123'],
    ['https://discord.gg/abc-123', 'abc-123'],
    ['https://discord.gg/abc123 دعوة سيرفرنا', 'abc123'],
    ['https://discord.gg/abc123/extra/path', 'abc123'],
    ['https://discord.gg/abc 123', 'abc'],
    ['  https://discord.gg/abc123  ', 'abc123'],
    ['https://www.discord.gg/abc123', 'abc123'],
    ['https://discord.gg/ab', 'ab'],
  ];
  for (const [input, code] of ok) {
    const r = parsePartnerInvite(input);
    assert(r.ok, `should accept ${input}: ${JSON.stringify(r)}`);
    eq(r.code, code, `code for ${input}`);
    eq(r.url, `https://discord.gg/${code}`, 'stored link is the normalized invite');
  }

  const bad = [
    ['', REASONS.empty],
    ['   ', REASONS.empty],
    ['abc123', REASONS.not_a_url],
    ['http://discord.gg/abc123', REASONS.insecure],
    ['https://discord.com/invite/abc123', REASONS.wrong_form],
    ['https://discordapp.com/invite/abc123', REASONS.wrong_form],
    ['https://evil.example/discord.gg/abc123', REASONS.wrong_host],
    ['https://discord.gg.evil.example/abc123', REASONS.wrong_host],
    ['https://notdiscord.gg/abc123', REASONS.wrong_host],
    ['https://discord.gg/', REASONS.bad_code],
    ['https://discord.gg/a', REASONS.bad_code], // one character is not a code
    ['https://discord.gg/abc_def', REASONS.bad_code], // not an invite-code character
  ];
  for (const [input, reason] of bad) {
    const r = parsePartnerInvite(input);
    assert(!r.ok, `should reject ${input}`);
    eq(r.reason, reason, `reason for ${input}`);
  }

  // discord.com/invite is rejected on purpose and says so.
  eq(parsePartnerInvite('https://discord.com/invite/abc123').reason, REASONS.wrong_form);
});

test('partner form: a whitespace-only server name never creates a channel', async () => {
  const w = await newWorld();
  const before = (w.created || []).length;
  const i = await partnerModal(w, w.user, {
    server_name: '   ',
    server_link: 'https://discord.gg/abc123',
    members: '10',
    active: 'yes',
  });
  assert(/server name is required/i.test(String(i.last().content || '')), `got: ${i.last().content}`);
  eq((w.created || []).length, before, 'no channel for an empty server name');
  eq(w.app.tickets.findOpenFor(w.guild, w.user.id), null);
  w.cleanup();
});

test('partner form: an invite with a query string opens the ticket and posts the clean link', async () => {
  const w = await newWorld();
  await ticketSelect(w, w.user, 'partner');
  const before = (w.created || []).length;
  await partnerModal(w, w.user, {
    server_name: 'Glory',
    server_link: 'https://discord.gg/abc123?event=1 دعوة',
    members: '10',
    active: 'yes',
  });
  eq((w.created || []).length, before + 1, 'channel created');
  const ch = (w.created || []).at(-1);
  assert(String(ch.createOpts.name).startsWith('partner-'));
  eq(w.app.tickets.get(ch.id).details.serverLink, 'https://discord.gg/abc123', 'query string dropped');
  const linkMessage = w.sentTo(ch.id).find((s) => s.payload.content === 'https://discord.gg/abc123');
  assert(linkMessage, 'the link is posted on its own');
  eq(linkMessage.payload.allowedMentions.parse, [], 'the link message pings nobody');

  // discord.com/invite is refused with the accepted shape spelled out.
  const beforeCom = (w.created || []).length;
  const com = await partnerModal(w, w.user2, {
    server_name: 'Glory',
    server_link: 'https://discord.com/invite/abc123',
    members: '10',
    active: 'yes',
  });
  assert(/discord\.com\/invite/.test(String(com.last().content || '')), `got: ${com.last().content}`);
  eq((w.created || []).length, beforeCom, 'no channel for a discord.com invite');
  w.cleanup();
});

test('partner ticket survives a restart sweep (no expiry/delete timer, record kept)', async () => {
  const w = await newWorld();
  // A real lifetime, so the support ticket below is the control that does expire.
  w.app.config.tickets.autoDeleteAfterHours = 4;
  await ticketSelect(w, w.user, 'partner');
  await partnerModal(w, w.user, {
    server_name: 'Glory',
    server_link: 'https://discord.gg/abc123',
    members: '10',
    active: 'yes',
  });
  const partnerCh = (w.created || []).at(-1);
  await ticketSelect(w, w.user2, 'support');
  const supportCh = (w.created || []).at(-1);
  assert(partnerCh.id !== supportCh.id);
  eq(w.app.tickets.expireTimers.has(partnerCh.id), false, 'no expiry timer at open');

  // Restart: a fresh Tickets instance over the same store, then the startup
  // sweeps ready() runs.
  const restarted = new Tickets(w.app);
  restarted.restoreExpiryTimers();
  restarted.restoreDeleteTimers();
  eq(restarted.expireTimers.has(partnerCh.id), false, 'partner gets no expiry timer after a restart');
  eq(restarted.deleteTimers.has(partnerCh.id), false, 'partner gets no delete timer after a restart');
  eq(restarted.reminderTimers.has(partnerCh.id), false, 'partner gets no inactivity reminder');
  eq(restarted.get(partnerCh.id)?.status, 'open', 'partner record survives the sweep');
  assert(restarted.expireTimers.has(supportCh.id), 'a support ticket in the same sweep still expires');
  eq(restarted.cleanup(w.guild), 0, 'cleanup keeps tickets whose channel still exists');
  assert(restarted.get(partnerCh.id), 'partner ticket still known after cleanup');
  restarted.clearTimers();
  w.cleanup();
});

const menuOf = (payload) => {
  let menu = null;
  const walk = (node) => {
    const j = node.toJSON ? node.toJSON() : node;
    if (j.type === 3) menu = j;
    (j.components || []).forEach(walk);
  };
  payload.components.forEach(walk);
  return menu;
};
const optionsOf = (payload) => (menuOf(payload)?.options || []);
const optionValues = (payload) => optionsOf(payload).map((o) => o.value);

test('/staff refreshes a live saved panel instead of waiting for the hourly pass', async () => {
  const w = await newWorld();
  const owner = w.makeMember(w.guild.ownerId, { name: 'Owner' });
  await cmd(w, w.admin, '.tct');
  const panel = w.lastSent(w.chat.id).message;
  eq(w.store.getPath('messages.ticketPanel'), panel.id);
  eq(panel.edits?.length || 0, 0);

  // The panel is one select of types now; the value is the type key.
  const valuesOf = async () => optionValues(await w.app.tickets.panelPayload());
  eq(await valuesOf(), ['support', 'female_verification', 'partner'], 'staff hidden while closed');

  const on = await slash(w, 'staff', owner, { sub: 'on' });
  assert(/OPEN/.test(on.last().content), on.last().content);
  eq(w.app.settings.staffApplicationsOpen, true);
  eq(panel.edits?.length, 1, 'the saved panel is edited in place');
  eq(await valuesOf(), ['support', 'staff', 'female_verification', 'partner'], 'staff option appears without a re-send');
  eq(w.sentTo(w.chat.id).length, 1, 'no second panel message is sent');

  const off = await slash(w, 'staff', owner, { sub: 'off' });
  assert(/CLOSED/.test(off.last().content), off.last().content);
  eq(panel.edits.length, 2, 'turning it off edits the same saved panel again');
  eq(await valuesOf(), ['support', 'female_verification', 'partner']);

  // A non-manager never reaches the refresh.
  const denied = await slash(w, 'staff', w.user, { sub: 'on' });
  eq(denied.last().content, "You don't have permission!");
  eq(panel.edits.length, 2);
  w.cleanup();
});

test('ticket panel: the select menu is the panel — four sections in order, emoji + description', async () => {
  const w = await newWorld();
  // The owner's four ids, exactly as he supplied them (support also backs
  // emojis.forumPostThanks; sharing an id between entries is intended).
  const ids = {
    support: '1579914677754929222',
    staff: '1579914612801937449',
    female_verification: '1579914521336610856',
    partner: '1579914656670162965',
  };
  eq(w.app.config.emojis.ticketSupport, ids.support);
  eq(w.app.config.emojis.ticketStaff, ids.staff);
  eq(w.app.config.emojis.ticketFemaleVerify, ids.female_verification);
  eq(w.app.config.emojis.ticketPartner, ids.partner);
  eq(w.app.config.emojis.forumPostThanks, ids.support, 'the support id is shared with another config entry');

  const shape = (payload) =>
    optionsOf(payload).map((o) => [o.label, o.value, o.emoji?.id || null]);

  // Staff applications closed: three options, order kept.
  let payload = await w.app.tickets.panelPayload();
  assert(JSON.stringify(payload.components.map((c) => c.toJSON())).includes('Tickets'), 'the panel names itself');
  eq(shape(payload), [
    ['Support', 'support', ids.support],
    ['Female Verification', 'female_verification', ids.female_verification],
    ['Partner', 'partner', ids.partner],
  ]);

  // Open: the four sections, in order, each option carrying its emoji and its
  // description underneath.
  w.app.store.setPath('settings.staffApplicationsOpen', true);
  payload = await w.app.tickets.panelPayload();
  eq(shape(payload), [
    ['Support', 'support', ids.support],
    ['Staff Application', 'staff', ids.staff],
    ['Female Verification', 'female_verification', ids.female_verification],
    ['Partner', 'partner', ids.partner],
  ]);
  for (const option of optionsOf(payload)) {
    assert(option.emoji?.id, `${option.value} keeps its emoji`);
  }

  // The panel is the banner, one title line and one select: no embeds, and the
  // only file is the banner.
  eq(payload.embeds, undefined, 'no classic embeds');
  eq((payload.files || []).map((f) => f.name), ['glory-banner.jpg'], 'the banner is the only file');
  eq(menuOf(payload).custom_id, 'ticket:select', 'one select, id ticket:select');
  w.cleanup();
});

test('a configured emoji id is used as given; only an id that does not resolve is dropped', async () => {
  const w = await newWorld();
  const typeOf = (payload, value) => optionsOf(payload).find((o) => o.value === value);

  // A valid id that another config entry uses is not "wrong" here: it renders.
  w.app.config.emojis.ticketPartner = w.app.config.emojis.forumPostThanks;
  let payload = await w.app.tickets.panelPayload();
  let partner = typeOf(payload, 'partner');
  eq(partner.emoji?.id, '1579914677754929222', 'a shared id is used, not filtered out');

  // An id nothing can resolve is omitted instead of being sent raw.
  w.app.config.emojis.ticketSupport = '999999999999999999';
  payload = await w.app.tickets.panelPayload();
  const support = typeOf(payload, 'support');
  // An id the bot's application emoji set does not hold is left off entirely:
  // no raw id and no Unicode stand-in.
  eq(support.emoji, undefined, 'an unknown emoji id is dropped, never sent raw');
  assert(!JSON.stringify(support).includes('999999999999999999'), 'no raw id in the option');
  assert(!JSON.stringify(support).includes('999999999999999999'));
  assert(support.label, 'the button still carries its label');
  w.cleanup();
});

test('autoDeleteAfterHours: 0 keeps tickets open (no expiry, no reminder)', async () => {
  const w = await newWorld();
  eq(w.app.config.tickets.autoDeleteAfterHours, 0, 'the shipped config keeps tickets open');
  eq(w.app.tickets.expireDelayMs(), null, '0 means off, not 4 hours');
  eq(w.app.tickets.reminderDelayMs(), null, 'no inactivity reminder while auto-delete is off');

  await ticketSelect(w, w.user, 'support');
  const ch = (w.created || []).at(-1);
  const record = w.app.tickets.get(ch.id);
  eq(record.status, 'open');
  eq(w.app.tickets.scheduleExpiry(record), null, 'no timer is armed');
  eq(w.app.tickets.expireTimers.has(ch.id), false);
  eq(w.app.tickets.reminderTimers.has(ch.id), false);

  // Even a very old, totally idle ticket is untouched by the startup sweep.
  record.createdAt = Date.now() - 72 * 3600 * 1000;
  record.lastActivityAt = record.createdAt;
  w.app.tickets.records.set(ch.id, record);
  const restarted = new Tickets(w.app);
  restarted.restoreExpiryTimers();
  restarted.restoreDeleteTimers();
  eq(restarted.expireTimers.has(ch.id), false, 'an aged ticket is not armed for expiry');
  eq(restarted.get(ch.id)?.status, 'open', 'and it stays open');
  eq(await w.app.tickets.expireTicket(ch.id), false, 'a stale timer firing does nothing');
  eq(w.app.tickets.get(ch.id)?.status, 'open');
  restarted.clearTimers();

  // Any non-positive value is off, including the string a dashboard field can
  // write and a negative someone typed by hand. None of them may expire a ticket.
  for (const value of ['0', -1, 0]) {
    w.app.config.tickets.autoDeleteAfterHours = value;
    eq(w.app.tickets.expireDelayMs(), null, `${JSON.stringify(value)} means off`);
    eq(w.app.tickets.reminderDelayMs(), null, `${JSON.stringify(value)} arms no reminder`);
    eq(await w.app.tickets.expireTicket(ch.id), false, `${JSON.stringify(value)} never expires a ticket`);
  }
  eq(w.app.tickets.get(ch.id)?.status, 'open', 'the ticket is still open after every attempt');
  w.cleanup();
});

test('autoDeleteAfterHours: a positive value still auto-deletes as before', async () => {
  const w = await newWorld();
  w.app.config.tickets.autoDeleteAfterHours = 0.0005; // 1.8s
  eq(w.app.tickets.expireDelayMs(), 1800, 'a positive value keeps its lifetime');
  eq(w.app.tickets.reminderDelayMs(), null, 'reminder 3h is longer than a 1.8s lifetime, so it is dropped');
  await ticketSelect(w, w.user, 'support');
  const ch = (w.created || []).at(-1);
  assert(w.app.tickets.expireTimers.has(ch.id), 'the expiry timer is armed');
  await w.sleep(2300);
  assert(w.channelsDeleted.includes(ch.id), 'the ticket is still auto-deleted');
  eq(w.app.tickets.get(ch.id), undefined);
  w.cleanup();
});

test('autoDeleteAfterHours: off means off - missing or negative never falls back to 4 hours', async () => {
  const w = await newWorld();
  delete w.app.config.tickets.autoDeleteAfterHours;
  eq(w.app.tickets.expireDelayMs(), null, 'a missing setting means tickets stay open');
  w.app.config.tickets.autoDeleteAfterHours = -2;
  eq(w.app.tickets.expireDelayMs(), null, 'a negative value means tickets stay open');
  w.app.config.tickets.autoDeleteAfterHours = 0;
  eq(w.app.tickets.expireDelayMs(), null, 'zero means tickets stay open');
  w.app.config.tickets.autoDeleteAfterHours = 6;
  eq(w.app.tickets.expireDelayMs(), 6 * 3600 * 1000, 'a positive value is still the window');
  w.cleanup();
});

run('tickets review tests');
