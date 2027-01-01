'use strict';

// Batch two: moderation actions on one path, the journal behind them, the
// per-moderator stats and the CSV export.
const fs = require('fs');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const journal = require('../src/logs/journal');
const stats = require('../src/logs/stats');
const exporter = require('../src/logs/export');
const toggles = require('../src/logs/toggles');
const dispatch = require('../src/logs/dispatch');
const { logModeration } = require('../src/moderation/moderation');
const { handlers } = require('../src/logs/events');

// A log card is a Components V2 row layout now: a row per fact, its label in
// the text and its value in the pill on the right. This reads either shape into
// { title, body } where the title is the action row's value.
const cardOf = (payload) => {
  if (payload.embeds) {
    const data = payload.embeds[0].data;
    return { title: data.title, body: (data.fields || []).map((f) => f.value).join('\n'), data };
  }
  const json = payload.components[0].toJSON();
  const labels = [];
  const pills = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.content === 'string') labels.push(node.content);
    if (typeof node.label === 'string') pills.push(node.label);
    (node.components || []).forEach(walk);
    if (node.accessory) walk(node.accessory);
  };
  walk(json);
  return { title: pills[0] || '', body: pills.join('\n'), labels, pills, data: { title: pills[0] || '', fields: [] } };
};

const fresh = () => {
  const w = createWorld();
  dispatch._resetDedupe();
  return w;
};

const act = (w, over = {}) =>
  logModeration(w.app, {
    guild: w.guild,
    moderator: w.mod.user,
    target: w.user.user,
    command: 'ban',
    reason: 'spam',
    channel: w.chat,
    ...over,
  });

test('mod actions: ban, kick, timeout, warn and their removals all land in the mod category', async () => {
  const w = fresh();
  const modRoom = toggles.categoryChannel(w.app, 'mod');
  await act(w, { command: 'ban' });
  await act(w, { command: 'kick', target: w.user2.user });
  await act(w, { command: 'time out', target: w.admin.user });
  await act(w, { command: 'warn', target: w.user2.user });
  await act(w, { command: 'unwarn', target: w.user2.user });
  await act(w, { command: 'untimeout', target: w.admin.user });
  await act(w, { command: 'unban', target: w.user.user });
  const titles = w.sentTo(modRoom).map((s) => cardOf(s.payload).title);
  for (const title of [
    'member banned',
    'member kicked',
    'member timed out',
    'member warned',
    'warning removed',
    'timeout removed',
    'member unbanned',
  ]) {
    assert(titles.includes(title), `${title} logged in the mod category`);
  }
  eq(titles.length, 7, 'one card per action');
  w.cleanup();
});

test('mod actions: the reason is on the card, and an action with no reason says so', async () => {
  const w = fresh();
  const modRoom = toggles.categoryChannel(w.app, 'mod');
  await act(w, { command: 'ban', reason: 'raiding' });
  await act(w, { command: 'kick', target: w.user2.user, reason: null });
  const cards = w.sentTo(modRoom).map((s) => cardOf(s.payload).body);
  assert(cards[0].includes('raiding'), 'the reason is in the body');
  assert(/no reason/i.test(cards[1]), 'a missing reason is stated, not left blank');
  w.cleanup();
});

test('mod actions: the action is recorded even when the mod category is switched off', async () => {
  const w = fresh();
  toggles.setCategoryEnabled(w.app, 'mod', false);
  await act(w, { command: 'ban', reason: 'still recorded' });
  eq(w.sentTo(toggles.categoryChannel(w.app, 'mod')).length, 0, 'no card while the category is off');
  const rows = journal.query(w.app, { category: 'mod' });
  eq(rows.length, 1, 'the action is still in the journal');
  eq(rows[0].event, 'ban');
  eq(rows[0].reason, 'still recorded');
  w.cleanup();
});

test('journal: every written line is recorded with who, where and when', async () => {
  const w = fresh();
  await handlers.messageDelete(w.app, w.say(w.user, w.chat, 'gone'));
  await handlers.guildMemberAdd(w.app, w.user2);
  const rows = journal.rows(w.app);
  eq(rows.length, 2);
  const [del, join] = rows;
  eq(del.category, 'messages');
  eq(del.event, 'messageDelete');
  eq(del.actorId, w.user.id);
  eq(del.channelId, w.chat.id);
  eq(join.event, 'memberJoin');
  assert(del.at > 0 && join.at > 0, 'timestamps recorded');
  w.cleanup();
});

test('journal: query filters by category and by date range', async () => {
  const w = fresh();
  const now = Date.now();
  journal.record(w.app, { at: now - 10 * 86400000, category: 'mod', event: 'ban', actorId: 'a' });
  journal.record(w.app, { at: now - 2 * 86400000, category: 'mod', event: 'kick', actorId: 'b' });
  journal.record(w.app, { at: now - 2 * 86400000, category: 'messages', event: 'messageDelete', actorId: 'c' });
  eq(journal.query(w.app, { category: 'mod' }).length, 2);
  eq(journal.query(w.app, { category: 'mod', from: now - 7 * 86400000 }).length, 1, '7-day window');
  eq(journal.query(w.app, { category: 'mod', from: now - 365 * 86400000 }).length, 2, '365-day window');
  eq(journal.query(w.app, { category: 'messages' }).length, 1);
  w.cleanup();
});

test('stats: per-moderator counts, the no-reason share, and who acted without a reason', async () => {
  const w = fresh();
  const now = Date.now();
  const rows = [
    {
      at: now - 3 * 86400000,
      category: 'mod',
      event: 'ban',
      actorId: '100000000000000003',
      targetId: '1',
      reason: 'spam',
    },
    {
      at: now - 2 * 86400000,
      category: 'mod',
      event: 'kick',
      actorId: '100000000000000003',
      targetId: '2',
      reason: null,
    },
    { at: now - 86400000, category: 'mod', event: 'warn', actorId: '100000000000000002', targetId: '3', reason: null },
    {
      at: now - 300 * 86400000,
      category: 'mod',
      event: 'ban',
      actorId: '100000000000000002',
      targetId: '4',
      reason: 'old',
    },
  ];
  for (const row of rows) journal.record(w.app, row);

  const week = stats.moderationStats(w.app, { days: 7, now });
  eq(week.total, 3, 'the 300-day-old action is outside a 7-day window');
  eq(week.moderators.length, 2);
  eq(week.moderators[0].id, '100000000000000003');
  eq(week.moderators[0].count, 2);
  eq(week.moderators[0].noReason, 1);
  eq(stats.percent(week.moderators[0].noReasonShare), '50%');
  eq(week.noReason.count, 2);
  eq(stats.percent(week.noReason.share), '67%');
  eq(week.withoutReason.length, 2);
  assert(
    week.withoutReason.every((r) => r.moderatorId && r.action),
    'who and what for each reasonless action',
  );

  const year = stats.moderationStats(w.app, { days: 365, now });
  eq(year.total, 4, 'the 365-day window includes the old action');
  w.cleanup();
});

test('stats: the window is clamped to 7..365 days and defaults to 30', () => {
  eq(stats.clampDays(1), 7);
  eq(stats.clampDays(7), 7);
  eq(stats.clampDays(30), 30);
  eq(stats.clampDays(365), 365);
  eq(stats.clampDays(9999), 365);
  eq(stats.clampDays('abc'), 30);
});

test('csv: one row per recorded line, header first, range respected, values escaped', () => {
  const w = fresh();
  const now = Date.now();
  journal.record(w.app, {
    at: now - 86400000,
    category: 'mod',
    event: 'ban',
    actorId: '100000000000000003',
    targetId: '100000000000000004',
    reason: 'spam, "raiding"',
    summary: 'ban',
  });
  journal.record(w.app, { at: now - 40 * 86400000, category: 'mod', event: 'kick', actorId: '100000000000000002' });
  const { csv, count } = exporter.buildCsv(w.app, { category: 'mod', from: now - 7 * 86400000, to: now });
  eq(count, 1, 'only the row inside the range');
  const lines = csv.trim().split('\r\n');
  eq(lines[0], exporter.HEADER.join(','), 'header first');
  assert(lines[1].includes('"spam, ""raiding"""'), 'commas and quotes escaped');
  assert(lines[1].includes('100000000000000003'), 'moderator recorded');
  w.cleanup();
});

test('csv: an unknown category is refused', () => {
  const w = fresh();
  let error = null;
  try {
    exporter.buildCsv(w.app, { category: 'nope' });
  } catch (err) {
    error = err;
  }
  assert(error && /unknown logging category/.test(error.message), 'unknown category throws');
  w.cleanup();
});

test('csv: the export is written to a real file the owner can download', () => {
  const w = fresh();
  journal.record(w.app, { at: Date.now(), category: 'members', event: 'memberJoin', actorId: '1' });
  const result = exporter.writeCsvExport(w.app, { category: 'members' });
  assert(fs.existsSync(result.path), 'the file exists');
  const text = fs.readFileSync(result.path, 'utf8');
  assert(text.startsWith(exporter.HEADER.join(',')), 'header written');
  assert(text.includes('memberJoin'), 'the row is in the file');
  eq(result.count, 1);
  assert(result.filename.endsWith('.csv'), 'csv extension');
  fs.rmSync(result.path, { force: true });
  w.cleanup();
});

test('commands: .modstats reports the window, the counts and the no-reason share', async () => {
  const w = fresh();
  const messageCreate = require('../src/events/messageCreate');
  const send = async (content) => {
    w.app.cooldowns.clear();
    const m = w.say(w.admin, w.chat, content);
    await messageCreate.execute(w.app, m);
    return w.lastSent(w.chat.id).payload;
  };
  await act(w, { command: 'ban', reason: 'spam' });
  await act(w, { command: 'kick', target: w.user2.user, reason: null });
  const payload = await send('.modstats 7');
  const data = payload.embeds?.[0]?.data || {};
  const body = data.description || (data.fields || []).map((f) => f.value).join('\n');
  assert(body.includes('7'), 'the window is shown');
  assert(body.includes('2'), 'the action count is shown');
  assert(/with no reason/.test(body), 'the no-reason share is shown');
  assert(body.includes(w.mod.id), 'the moderator is named');
  const year = await send('.modstats 365');
  const yearData = year.embeds?.[0]?.data || {};
  const yearBody = yearData.description || (yearData.fields || []).map((f) => f.value).join('\n');
  assert(yearBody.includes('365'), 'a 365-day window is accepted');
  w.cleanup();
});

test('commands: .logexport attaches the CSV file and refuses a bad range', async () => {
  const w = fresh();
  const messageCreate = require('../src/events/messageCreate');
  const send = async (content) => {
    w.app.cooldowns.clear();
    const m = w.say(w.admin, w.chat, content);
    await messageCreate.execute(w.app, m);
    return w.lastSent(w.chat.id).payload;
  };
  await act(w, { command: 'ban', reason: 'spam' });
  const payload = await send('.logexport mod 2020-01-01 2099-01-01');
  assert(payload.files && payload.files.length === 1, 'the file is attached');
  assert(payload.files[0].attachment.endsWith('.csv'), 'it is a csv');
  const text = fs.readFileSync(payload.files[0].attachment, 'utf8');
  assert(text.includes('ban'), 'the action is in the export');
  fs.rmSync(payload.files[0].attachment, { force: true });

  const bad = await send('.logexport mod 2099-01-01 2020-01-01');
  assert(/after the end date/.test(bad.content || ''), 'a reversed range is refused');
  const unknown = await send('.logexport nope 2020-01-01 2020-02-01');
  assert(/Unknown category/.test(unknown.content || ''), 'an unknown category is refused');
  w.cleanup();
});

// ----- the filter card the owner asked for --------------------------------

const view = require('../src/logs/statsView');

const seedStats = (w, now) => {
  const rows = [
    { at: now - 3 * 86400000, event: 'ban', actorId: '100000000000000003', targetId: '1', reason: 'spam' },
    { at: now - 2 * 86400000, event: 'ban', actorId: '100000000000000003', targetId: '2', reason: null },
    { at: now - 2 * 86400000, event: 'warn', actorId: '100000000000000002', targetId: '3', reason: 'rule' },
    { at: now - 86400000, event: 'warn', actorId: '100000000000000002', targetId: '4', reason: null },
    { at: now - 86400000, event: 'kick', actorId: '100000000000000002', targetId: '5', reason: null },
    { at: now - 86400000, event: 'timeout', actorId: '100000000000000003', targetId: '6', reason: 'cool down' },
    { at: now - 86400000, event: 'unban', actorId: '100000000000000003', targetId: '7', reason: 'appeal' },
    { at: now - 86400000, event: 'timeoutRemoved', actorId: '100000000000000003', targetId: '6', reason: null },
    { at: now - 86400000, event: 'warnRemoved', actorId: '100000000000000002', targetId: '3', reason: null },
    { at: now - 400 * 86400000, event: 'ban', actorId: '100000000000000002', targetId: '8', reason: 'old' },
  ];
  for (const row of rows) journal.record(w.app, { category: 'mod', ...row });
};

const buttonsOf = (card) => card.components.flatMap((row) => row.toJSON().components);
const buttonFor = (card, key, days) => buttonsOf(card).find((b) => b.custom_id === `logstats:${key}:${days}`);

test('stats card: every filter renders its own action type over the same window', () => {
  const w = fresh();
  const now = Date.now();
  seedStats(w, now);
  const expected = {
    all: 9,
    warn: 2,
    ban: 2,
    kick: 1,
    timeout: 1,
    unban: 1,
    timeoutRemoved: 1,
    warnRemoved: 1,
    needsReason: 5,
  };
  for (const [key, total] of Object.entries(expected)) {
    const card = view.buildStatsCard(w.app, { days: 7, filter: key, now });
    eq(card.filter, key);
    eq(card.days, 7, `${key} keeps the window`);
    eq(card.stats.total, total, `${key} counts only its own actions`);
    const title = card.embeds[0].data.title;
    assert(title.includes(view.filterFor(key).labelAr), `${key} names itself in the title`);
  }
  w.cleanup();
});

test('stats card: the pressed filter is the active button, the rest are not', () => {
  const w = fresh();
  const now = Date.now();
  seedStats(w, now);
  for (const def of view.FILTERS) {
    const card = view.buildStatsCard(w.app, { days: 30, filter: def.key, now });
    const buttons = buttonsOf(card);
    eq(buttons.length, view.FILTERS.length, 'one button per filter');
    const active = buttonFor(card, def.key, 30);
    eq(active.style, 1, `${def.key} is drawn as the primary button`);
    for (const other of view.FILTERS.filter((f) => f.key !== def.key)) {
      eq(buttonFor(card, other.key, 30).style, 2, `${other.key} stays secondary while ${def.key} is active`);
    }
  }
  w.cleanup();
});

test('stats card: the Needs a reason filter carries its own count and lists who acted without one', () => {
  const w = fresh();
  const now = Date.now();
  seedStats(w, now);
  const card = view.buildStatsCard(w.app, { days: 7, filter: 'all', now });
  const needs = buttonFor(card, 'needsReason', 7);
  eq(needs.label, 'Needs a reason 5', 'the count is on the filter itself');
  eq(view.needsReasonCount(w.app, { days: 7, now }), 5);

  const reasonCard = view.buildStatsCard(w.app, { days: 7, filter: 'needsReason', now });
  eq(reasonCard.stats.total, 5);
  const body = reasonCard.embeds[0].data.fields[0].value;
  assert(reasonCard.embeds[0].data.title.includes('Needs a reason'), 'the title names the filter');
  assert(/more|with no reason/.test(body), 'the body counts them');
  assert(body.includes('100000000000000002') && body.includes('100000000000000003'), 'every moderator who did it');
  w.cleanup();
});

test('stats card: the no-reason share follows the selected action type', () => {
  const w = fresh();
  const now = Date.now();
  seedStats(w, now);
  const bans = view.buildStatsCard(w.app, { days: 7, filter: 'ban', now });
  eq(bans.stats.noReason.count, 1, 'one of the two bans has no reason');
  eq(stats.percent(bans.stats.noReason.share), '50%');
  const warns = view.buildStatsCard(w.app, { days: 7, filter: 'warn', now });
  eq(stats.percent(warns.stats.noReason.share), '50%');
  w.cleanup();
});

test('stats card: pressing a filter re-renders the same card and keeps the window', async () => {
  const w = fresh();
  const now = Date.now();
  seedStats(w, now);
  const interactionCreate = require('../src/events/interactionCreate');
  const press = async (customId, member = w.admin) => {
    const i = w.interaction('button', { customId, member, user: member.user, channel: w.chat });
    await interactionCreate.execute(w.app, i);
    return i.last();
  };
  const kicks = await press('logstats:kick:365');
  eq(kicks.type, 'update', 'the card is edited in place, not reposted');
  assert(kicks.embeds[0].data.title.includes(view.filterFor('kick').labelAr), 'the pressed filter is rendered');
  const pressedButtons = kicks.components.flatMap((row) => row.toJSON().components);
  eq(pressedButtons.find((b) => b.custom_id === 'logstats:kick:365').style, 1, 'the pressed button is active');
  eq(pressedButtons.find((b) => b.custom_id === 'logstats:ban:365').style, 2, 'the others are not');
  const body = kicks.embeds[0].data.fields[0].value;
  assert(body.includes('365'), 'the 365-day window survives the press');
  w.cleanup();
});

test('stats card: a non-admin cannot drive the filters', async () => {
  const w = fresh();
  const interactionCreate = require('../src/events/interactionCreate');
  const i = w.interaction('button', {
    customId: 'logstats:ban:30',
    member: w.user,
    user: w.user.user,
    channel: w.chat,
  });
  await interactionCreate.execute(w.app, i);
  const last = i.last();
  assert(/permission/i.test(last.content || ''), 'refused with a clear message');
  w.cleanup();
});

test('stats card: the .modstats text command still renders the card with its filters', async () => {
  const w = fresh();
  const now = Date.now();
  seedStats(w, now);
  const messageCreate = require('../src/events/messageCreate');
  w.app.cooldowns.clear();
  const m = w.say(w.admin, w.chat, '.modstats 30 bans');
  await messageCreate.execute(w.app, m);
  const payload = w.lastSent(w.chat.id).payload;
  assert(payload.embeds[0].data.title.includes(view.filterFor('ban').label.toLowerCase()), 'the filter argument is honoured');
  const buttons = payload.components.flatMap((row) => row.toJSON().components);
  eq(buttons.length, view.FILTERS.length, 'the text command carries the same filters');
  eq(buttons.find((b) => b.custom_id === 'logstats:ban:30').style, 1, 'the requested filter is active');
  w.cleanup();
});

test("stats card: every filter carries a real emoji id from the bot's own maps", () => {
  const w = fresh();
  const now = Date.now();
  seedStats(w, now);
  const card = view.buildStatsCard(w.app, { days: 30, filter: 'all', now });
  const buttons = buttonsOf(card);
  eq(buttons.length, view.FILTERS.length);
  for (const def of view.FILTERS) {
    const button = buttonFor(card, def.key, 30);
    const id = view.emojiIdFor(w.app, def);
    assert(id, `${def.key} resolves an emoji id`);
    assert(button.emoji && button.emoji.id === String(id), `${def.key} shows its emoji on the button`);
  }
  // Every id must come from the maps the bot already ships, never invented.
  const { LOG_EMOJI_IDS } = require('../src/logs/logEmojis');
  const shipped = new Set([...Object.values(LOG_EMOJI_IDS), ...Object.values(w.config.emojis)].map(String));
  for (const def of view.FILTERS) assert(shipped.has(String(view.emojiIdFor(w.app, def))), `${def.key} id is shipped`);
  w.cleanup();
});

test('stats card: a filter with no id falls back to plain text, not a fake emoji', () => {
  const w = fresh();
  const def = { ...view.FILTERS[2], emoji: 'notARealEmoji' };
  eq(view.emojiIdFor(w.app, def), null, 'no id, no emoji');
  const card = view.buildStatsCard(w.app, { days: 30, filter: 'ban', now: Date.now() });
  assert(
    buttonsOf(card).every((b) => b.label),
    'labels always survive',
  );
  w.cleanup();
});

test('stats card: the body is a short summary - window and totals, compact pairs, no raw ids', () => {
  const w = fresh();
  const now = Date.now();
  seedStats(w, now);
  const card = view.buildStatsCard(w.app, { days: 30, filter: 'all', now });
  const body = card.embeds[0].data.fields[0].value;
  const lines = body.split('\n');
  assert(lines[0].includes('30 days') && lines[0].includes('actions'), 'the window and the total on one short line');
  assert(lines[1].includes('with no reason') && lines[1].includes('%'), 'the reason side on the next line');
  // Per-moderator lines are compact pairs, not the raw event names repeated.
  assert(!body.includes('timeoutRemoved'), 'no raw event names in the body');
  assert(!body.includes('warnRemoved'), 'no raw event names in the body');
  assert(/Ban \d/.test(body) || /Warn \d/.test(body), 'counts are compact pairs');
  const withoutMentions = body.replace(/<@!?\d+>/g, '').replace(/<t:\d+:R>/g, '');
  assert(!/\b\d{15,25}\b/.test(withoutMentions), 'no raw snowflake ids outside mentions');
  const reasonlessLines = lines.filter((l) => l.startsWith('<@'));
  assert(reasonlessLines.length <= 3 + 12, 'the reasonless list is shortened');
  assert(/and \d+ more/.test(body), 'the rest are counted, not listed');
  w.cleanup();
});

run('logging batch 2');
