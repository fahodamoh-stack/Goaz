'use strict';

// Integration flows over the in-memory Discord world: commands, moderation, tickets, panels, voice, slash, startup.
const fs = require('fs');
const os = require('os');
const path = require('path');
// Keep any accidental 777 database access inside a throwaway folder, never data/777.db.
const tmp777 = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-int-777-'));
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
const { logCardData } = require('./helpers/cards');
const { createWorld } = require('./helpers/mocks');
const messageCreate = require('../src/events/messageCreate');
const interactionCreate = require('../src/events/interactionCreate');
const ready = require('../src/events/ready');
const { helpPages } = require('../src/commands/general');
const { definitions } = require('../src/slash');
const { shutdown } = require('../index');
const { NOT_OWNER_TEXT } = require('../src/moderation/roleMenu');
const afk = require('../src/systems/afk');
const { GamesPanel } = require('../src/systems/gamesPanel');

const cmd = async (w, member, content, opts = {}) => {
  w.app.cooldowns.clear();
  const m = w.say(member, opts.channel || w.chat, content, opts.extra || {});
  await messageCreate.execute(w.app, m);
  return m;
};
// Text of the last bot reply: plain content, or the description of the result embed.
const lastText = (w, channel) => {
  const p = (w.lastSent((channel || w.chat).id) || { payload: {} }).payload;
  if (p.content) return p.content;
  return p.embeds?.[0]?.data?.description ?? '';
};
const act = (w, i) => interactionCreate.execute(w.app, i);
const hasEmoji = (value) => {
  const text = String(value);
  return (
    /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{24D8}]/u.test(text) ||
    text.includes('\uFE0F') ||
    /<a?:\w+:\d+>/.test(text)
  );
};
const newWorld = async (opts) => {
  const w = createWorld(opts);
  await w.loadEmojis();
  return w;
};

test('text command registry: every command, alias and access rule', async () => {
  const w = await newWorld();
  const r = w.app.registry;
  const names = [
    'help',
    'a',
    'ban',
    'unban',
    'كيك',
    'تايم',
    'انتايم',
    'وارن',
    'ورنات',
    'انوارن',
    'وارن كلو',
    'سوفت',
    'مسح',
    'ق',
    'ف',
    'سلو',
    'اخفي',
    'اظهر',
    'say',
    'embed',
    'رول',
    'شيل',
    'nick',
    'reopen',
    'tct',
    'tpriority',
    'tnote',
    'ttransfer',
    'tlock',
    'tunlock',
    'tcategory',
    'tblacklist',
    'tstats',
    'close',
    'claim',
    'add',
    'remove',
    'escalate',
    'rename',
    'transcript',
    'clr',
    'panels',
    'games',
    'p',
    'lvl',
    'rst',
    'wlc',
    'setprefix',
    'autorole',
    'welcome',
    'logs',
    'rc',
    'joinvc',
    'tst',
    'tstdel',
    'tvpanel',
    'tvsetup',
    'tvlog',
    'tvstats',
    'leavevc',
    'rules',
    'sweep',
    'logcat',
    'logevent',
    'logstatus',
    'modstats',
    'logexport',
    'bost',
    'top',
    'i',
    'verify',
    'honeypot',
    'antiraid',
    'trust',
    'security',
    'antilink',
    'beast',
    'automod',
    'info',
    'm',
    'dash',
    'level',
    'xp',
    'shop',
    'rr',
    'autoresponder',
    'emojiset',
  ];
  for (const n of names) assert(r.get(n), `command ${n}`);
  eq(r.list.length, names.length, 'no extra commands');
  const aliases = {
    say: ['say!'],
    رول: ['rol', 'r', 'role'],
    شيل: ['remove-role', 'roleremove'],
    nick: ['nickname', 'نك'],
    clr: ['color'],
    panels: ['allpanels'],
    p: ['picture'],
    lvl: ['lv2'],
    joinvc: ['join'],
    m: ['music', 'اغاني', 'موسيقى'],
    dash: ['dashboard', 'settings', 'لوحة'],
    rc: ['rec'],
    autoresponder: ['autorespond', 'autoresbond', 'ردود'],
  };
  for (const [name, list] of Object.entries(aliases)) {
    for (const a of list) eq(r.get(a).name, name);
    eq(r.get(name).aliases, list, `aliases of ${name} are exactly the known ones`);
  }
  assert(r.get('say').noPrefix === false, 'say needs a prefix');
  assert(!r.get('rank') && !r.get('رانك'), 'no rank text command');
  eq(r.get('a').cooldown, 'avatar');
  eq(w.config.cooldowns, { default: 3, avatar: 10, moderation: 2, setup: 3 });
  w.cleanup();
});

test('help split: .info for members, .help for staff, details by name', async () => {
  const w = await newWorld();
  const pages = helpPages(w.app, w.app.registry);
  eq(pages.length, 1, 'one staff guide page');
  // The staff guide is a command reference now; it names the prefix and the
  // staff commands rather than pointing at a separate member page.
  assert(
    pages[0].description.includes('`.') || pages[0].description.includes('البريفكس'),
    'staff guide names the prefix',
  );
  assert(pages[0].description.length > 20, 'staff guide has content');

  // Members get the public guide, with no staff command leaking into it.
  const m = await cmd(w, w.user, '.info');
  const sent = w.lastSent(w.chat.id).payload;
  assert(typeof sent.content === 'string' && sent.content.length > 20, 'the member guide is one text message');
  eq(sent.embeds, undefined, 'the member guide carries no embed');
  const body = sent.content;
  assert(body.includes('`.top`') && body.includes('`.bost`'), 'public commands listed');
  assert(/rank/i.test(body), 'the non-registry rank entry is listed');
  for (const name of ['`.ban`', '`.dash`', '`.logs`', '`.panels`', '`.tstats`', '`.help`']) {
    assert(!body.includes(name), `${name} stays out of the member guide`);
  }
  assert(!sent.components, 'single embed, no pagination buttons');
  eq(m.reactionsAdded.length, 1);
  assert(m.reactionsAdded[0].includes('1580923175489896448'), 'success emoji');

  // Staff get the admin guide, and only staff can open it.
  const staff = await cmd(w, w.admin, '.help');
  const staffPayload = w.lastSent(w.chat.id).payload;
  assert(
    typeof staffPayload.content === 'string' && staffPayload.content.length > 20,
    'the staff guide is one text message',
  );
  const staffBody = staffPayload.content;
  assert(staffBody.includes('`.ban`') && staffBody.includes('`.dash`'), 'staff commands listed');
  assert(!staffBody.includes('`.bost`'), 'member-only commands stay out of the staff guide');
  eq(staff.reactionsAdded.length, 1);

  const denied = await cmd(w, w.user, '.help');
  eq(lastText(w), "You don't have permission!");
  eq(denied.reactionsAdded.length, 0);

  // Details: each surface only answers for its own side.
  await cmd(w, w.admin, '.help ban');
  const detail = w.lastSent(w.chat.id).payload;
  assert(typeof detail.content === 'string', 'the help detail is a text message');
  assert(detail.content.includes('`.ban`'), 'the detail names the command');
  assert(detail.content.length > 20, 'detail description present');
  assert(!detail.embeds, 'the help detail carries no embed');

  await cmd(w, w.user, '.info a');
  const memberDetail = w.lastSent(w.chat.id).payload;
  assert(typeof memberDetail.content === 'string' && memberDetail.content.includes('`.a`'), memberDetail.content);
  assert(!memberDetail.embeds, 'the member detail carries no embed');
  await cmd(w, w.user, '.info ban');
  assert(/staff command/.test(lastText(w)), 'member guide refuses staff details');
  await cmd(w, w.admin, '.help top');
  assert(/\.info top/.test(lastText(w)), 'staff guide sends member details to .info');

  await cmd(w, w.user, '.help nosuchcmd');
  eq(lastText(w), "You don't have permission!");
  await cmd(w, w.user, '.info nosuchcmd');
  eq(lastText(w), 'Unknown command!');

  // Music help is its own surface.
  await cmd(w, w.user, '.m');
  const music = JSON.stringify(w.lastSent(w.chat.id).payload.embeds[0].toJSON());
  assert(music.includes('`.play <song or link>`'), 'text play documented');
  assert(music.includes('/playlist create'), 'slash playlists documented');
  assert(!music.includes('`.ban`'), 'no moderation content in music help');
  w.cleanup();
});

test('prefix, mention prefix, no-prefix, unknown command cleanup, user messages never deleted', async () => {
  const w = await newWorld();
  const a = await cmd(w, w.user, '.nonsense');
  eq(lastText(w), 'Unknown command!');
  const unknownMsg = w.lastSent(w.chat.id).message;
  const b = await cmd(w, w.user, '<@900000000000000001> info');
  assert(b.reactionsAdded.length === 1, 'mention prefix runs info');
  const c = await cmd(w, w.user, 'info');
  assert(c.reactionsAdded.length === 1, 'no-prefix runs known commands');
  const before = w.sent.length;
  const d = await cmd(w, w.user, 'hello everyone');
  eq(w.sent.length, before, 'normal chat is ignored');
  await w.sleep(120);
  assert(unknownMsg.deleted, 'unknown-command reply deleted after the short delay');
  assert(!a.deleted && !b.deleted && !c.deleted && !d.deleted, 'user messages are never deleted');
  w.cleanup();
});

test('say: admin only, needs prefix, no delete, no success reaction, copies attachments/stickers/reply', async () => {
  const w = await newWorld();
  const noPrefix = await cmd(w, w.admin, 'say hello');
  assert(!w.lastSent(w.chat.id), 'say without prefix is ignored');
  const m = await cmd(w, w.admin, '.say hello <@&1> @everyone');
  eq(lastText(w), 'hello <@&1> @everyone');
  eq(w.lastSent(w.chat.id).payload.allowedMentions, { parse: [] });
  assert(!m.deleted && m.reactionsAdded.length === 0);
  await cmd(w, w.admin, '`say backtick works');
  eq(lastText(w), 'backtick works');
  const target = w.say(w.user, w.chat, 'original');
  await cmd(w, w.admin, '.say replying', { extra: { reference: target } });
  eq(w.lastSent(w.chat.id).payload.reply.messageReference, target.id);
  await cmd(w, w.admin, '.say 749054660769218631');
  eq(w.lastSent(w.chat.id).payload.stickers, ['749054660769218631']);
  const atts = Array.from({ length: 12 }, (_, i) => ({ url: `https://cdn.test/${i}.png`, name: `${i}.png` }));
  await cmd(w, w.admin, '.say files', { extra: { attachments: atts, stickers: [{ id: '555555555555555555' }] } });
  const p = w.lastSent(w.chat.id).payload;
  eq([p.files.length, p.stickers], [10, ['555555555555555555']]);
  await cmd(w, w.admin, '.say three stickers', {
    extra: {
      stickers: [
        { id: '555555555555555555' },
        { id: '666666666666666666' },
        { id: '777777777777777777' },
        { id: '888888888888888888' },
      ],
    },
  });
  eq(
    w.lastSent(w.chat.id).payload.stickers,
    ['555555555555555555', '666666666666666666', '777777777777777777'],
    'up to three attached stickers are copied',
  );
  await cmd(w, w.admin, '.say 123456789012345678', {
    extra: { stickers: [{ id: '123456789012345678' }, { id: '666666666666666666' }] },
  });
  eq(
    w.lastSent(w.chat.id).payload.stickers,
    ['123456789012345678', '666666666666666666'],
    'explicit sticker id is kept and not duplicated',
  );
  await cmd(w, w.user, '.say nope');
  eq(lastText(w), "You don't have permission!");
  void noPrefix;
  w.cleanup();
});

test('permissions: members, bot permissions, hierarchy; failures never add a success reaction', async () => {
  const w = await newWorld();
  let m = await cmd(w, w.user, `.ban <@${w.user2.id}>`);
  eq(lastText(w), "You don't have permission!");
  assert(m.reactionsAdded.length === 0);
  m = await cmd(w, w.mod, `.ban <@${w.admin.id}>`);
  assert(/equal to or higher/.test(lastText(w)) && !w.bans?.has(w.admin.id) && m.reactionsAdded.length === 0);
  w.botPerms.delete('BanMembers');
  await cmd(w, w.mod, `.ban <@${w.user2.id}>`);
  eq(lastText(w), "You don't have permission!");
  w.botPerms.add('BanMembers');
  const guildBan = w.guild.members.ban;
  w.guild.members.ban = async () => {
    throw new Error('boom');
  };
  m = await cmd(w, w.mod, `.ban <@${w.user2.id}>`);
  assert(/failed/.test(lastText(w)) && m.reactionsAdded.length === 0, 'API failure -> no success reaction');
  w.guild.members.ban = guildBan;
  await cmd(w, w.mod, '.ban');
  assert(/Mention a member/.test(lastText(w)));
  const first = await cmd(w, w.mod, '.info');
  const again = w.say(w.mod, w.chat, '.info');
  await messageCreate.execute(w.app, again);
  assert(/Please wait/.test(lastText(w)) && again.reactionsAdded.length === 0, 'cooldown');
  void first;
  w.cleanup();
});

test('moderation commands: ban/unban/kick/timeout/untimeout/warn flow/softban + moderation logs', async () => {
  const w = await newWorld();
  const u = w.user2;
  const logs = () => w.sentTo(w.config.channels.moderationLogs).map((s) => logCardData(s.payload));
  let m = await cmd(w, w.mod, `.ban <@${u.id}> being rude`);
  assert(w.bans.has(u.id) && m.reactionsAdded.length === 1);
  const log = logs().at(-1);
  // House style: one quoted body holding every detail.
  const logBody = log.fields.map((f) => f.value).join('\n');
  eq(log.title, 'member banned', 'the mod category card');
  for (const f of ['by', 'member', 'reason', 'channel']) assert(logBody.includes(`**${f}**`), f);
  assert(/<t:\d{9,11}/.test(logBody), 'الوقت is a Discord timestamp');
  assert(logBody.includes('being rude'));
  await cmd(w, w.mod, `.unban ${u.id}`);
  assert(!w.bans.has(u.id));
  await cmd(w, w.mod, `.كيك <@${u.id}> bye`);
  assert(u.calls.some((c) => c[0] === 'kick'));
  await cmd(w, w.mod, `.تايم <@${u.id}> 2ساعة spam`);
  eq(u.calls.at(-1).slice(0, 2), ['timeout', 7200000]);
  await cmd(w, w.mod, `.تايم <@${u.id}> 30 sec`);
  eq(u.calls.at(-1)[1], 30000);
  await cmd(w, w.mod, `.تايم <@${u.id}>`);
  eq(u.calls.at(-1)[1], 600000, 'default 10 minutes');
  // Any normal duration: 10h / 10m / a bare number (= minutes) / composite.
  await cmd(w, w.mod, `.تايم <@${u.id}> 10h hours`);
  eq(u.calls.at(-1).slice(0, 2), ['timeout', 36000000], '10h works');
  await cmd(w, w.mod, `.تايم <@${u.id}> 10m mins`);
  eq(u.calls.at(-1)[1], 600000, '10m works');
  await cmd(w, w.mod, `.تايم <@${u.id}> 45 bare`);
  eq(u.calls.at(-1)[1], 2700000, 'a bare number means minutes');
  await cmd(w, w.mod, `.تايم <@${u.id}> 1h30m combo`);
  eq(u.calls.at(-1)[1], 5400000, 'composite 1h30m works');
  await cmd(w, w.mod, `.انتايم <@${u.id}>`);
  eq(u.calls.at(-1)[1], null);
  await cmd(w, w.mod, `.وارن <@${u.id}> first`);
  await cmd(w, w.mod, `.وارن <@${u.id}> second`);
  eq(w.store.getPath(`warnings.${w.guild.id}.${u.id}`).length, 2);
  // Owner spec: warn #1 only warns, warn #2 hands out a 1-minute timeout.
  const afterWarns = u.calls.filter((c) => c[0] === 'timeout');
  eq(afterWarns.length, 9, 'the .تايم calls (incl. untimeout) + the automatic 1m timeout on warn #2');
  eq(afterWarns.at(-1)[1], 60000, 'warning #2 times out for exactly one minute');
  // Every 3rd warning (3, 6, ...) auto-times-out for one hour — checked on a
  // separate member so the main warn flow below keeps its own counts.
  const thrice = w.makeMember('100000000000000061', { name: 'Thrice' });
  const timeouts = () => thrice.calls.filter((c) => c[0] === 'timeout').length;
  // Owner spec: warn #1 never times out, warn #2 gives a one-minute timeout and
  // warn #3+ only runs the destructive wipe (config.warnPunishment.wipeOnThird,
  // which is off by default), so nothing further is timed out by itself.
  await cmd(w, w.mod, `.وارن <@${thrice.id}> a`);
  eq(timeouts(), 0, 'the 1st warning does not time out');
  await cmd(w, w.mod, `.وارن <@${thrice.id}> b`);
  eq(timeouts(), 1, 'the 2nd warning times out');
  eq(thrice.calls.at(-1)[1], 60000, 'the auto timeout is exactly one minute');
  await cmd(w, w.mod, `.وارن <@${thrice.id}> c`);
  eq(timeouts(), 1, 'the 3rd warning adds no timeout (the wipe is off by default)');
  await cmd(w, w.mod, `.وارن <@${thrice.id}> d`);
  await cmd(w, w.mod, `.وارن <@${thrice.id}> e`);
  await cmd(w, w.mod, `.وارن <@${thrice.id}> f`);
  eq(timeouts(), 1, 'warnings 4-6 never add a timeout of their own');
  await cmd(w, w.mod, `.ورنات <@${u.id}>`);
  assert(JSON.stringify(w.lastSent(w.chat.id).payload.components.map((c) => (c.toJSON ? c.toJSON() : c))).includes('second'));
  await cmd(w, w.mod, `.انوارن <@${u.id}> 1`);
  eq(
    w.store.getPath(`warnings.${w.guild.id}.${u.id}`).map((x) => x.reason),
    ['second'],
  );
  await cmd(w, w.mod, `.وارن كلو <@${u.id}>`);
  eq(w.store.getPath(`warnings.${w.guild.id}.${u.id}`), []);
  await cmd(w, w.mod, `.سوفت <@${u.id}> test`);
  assert(w.unbans.some(([id]) => id === u.id) && !w.bans.has(u.id), 'softban = ban then unban');
  await cmd(w, w.mod, `.سوفت <@${u.id}> 1h temp`);
  assert(w.bans.has(u.id) && w.store.getPath('meta.tempBans').length === 1, 'softban with duration is a temporary ban');
  assert(logs().length >= 9, 'every action logged');
  w.cleanup();
});

test('target resolution through reply, ID and name in real commands', async () => {
  const w = await newWorld();
  const msg = w.say(w.user2, w.chat, 'hi');
  await cmd(w, w.mod, '.تايم', { extra: { reference: msg } });
  eq(w.user2.calls.at(-1)[1], 600000, 'reply + default 10 minutes');
  await cmd(w, w.mod, `.كيك ${w.user2.id}`);
  eq(w.user2.calls.at(-1)[0], 'kick');
  await cmd(w, w.mod, '.وارن otheruser reason words');
  eq(w.store.getPath(`warnings.${w.guild.id}.${w.user2.id}`)[0].reason, 'reason words');
  w.cleanup();
});

test('channel commands: مسح removes its own command message; ق ف سلو اخفي اظهر keep theirs', async () => {
  const w = await newWorld();
  for (let i = 0; i < 5; i += 1) w.say(w.user, w.chat, `m${i}`);
  const m = await cmd(w, w.mod, '.مسح 3');
  eq(w.deleted.length, 4); // 3 target messages + مسح's own command message
  assert(m.deleted, 'مسح deletes its own command message too');
  assert(m.reactionsAdded.length === 1, 'success reaction still lands before the delete');
  // The clear log room gets the summary embed plus a txt transcript with the deleted messages and count.
  const clearLog = w.sentTo(w.config.channels.bulkDeleteLogs).at(-1)?.payload;
  assert(clearLog?.files?.[0]?.name?.startsWith('bulk-delete-'), 'txt transcript attached');
  const transcript = String(clearLog.files[0].attachment);
  assert(
    transcript.includes('Messages: 3') &&
      transcript.includes('m2') &&
      transcript.includes('m3') &&
      transcript.includes('m4'),
    'deleted messages and count in txt',
  );
  assert(JSON.stringify(logCardData(clearLog).fields).includes('3'), 'count in the log card');
  // Every successful command result carries the `### <command>` heading above
  // the outcome text (owner request).
  eq(lastText(w), 'Deleted 3 message(s).');
  await cmd(w, w.mod, '.مسح 500');
  assert(/between 1 and 100/.test(lastText(w)));
  await cmd(w, w.mod, '.ق');
  eq(w.chat.overwriteEdits.at(-1), { id: w.guild.id, perms: { SendMessages: false } });
  await cmd(w, w.mod, '.ف');
  eq(w.chat.overwriteEdits.at(-1).perms, { SendMessages: null });
  await cmd(w, w.mod, '.سلو 7');
  eq(w.chat.rateLimit, 7);
  await cmd(w, w.mod, '.اخفي');
  eq(w.chat.overwriteEdits.at(-1).perms, { ViewChannel: false });
  await cmd(w, w.mod, '.اظهر');
  eq(w.chat.overwriteEdits.at(-1).perms, { ViewChannel: null });
  w.botPerms.delete('ManageChannels');
  await cmd(w, w.mod, '.ق');
  eq(lastText(w), "You don't have permission!");
  w.cleanup();
});

test('role commands: toggle, reasons, logging with dedupe, role-manager permission', async () => {
  const w = await newWorld();
  const role = '1566541164138594324';
  await cmd(w, w.user, `.رول <@${w.user2.id}> <@&${role}>`);
  eq(lastText(w), "You don't have permission!");
  const m = await cmd(w, w.admin, `.رول <@${w.user2.id}> <@&${role}>`);
  assert(w.user2.roles.cache.has(role) && m.reactionsAdded.length === 1);
  const log = logCardData(w.lastSent(w.config.channels.moderationLogs).payload);
  eq(log.title, 'Role Add');
  const before = w.sentTo(w.config.channels.moderationLogs).length;
  const oldRoles = new Map([...w.user2.roles.cache].filter(([id]) => id !== role));
  await require('../src/logs/events').handlers.guildMemberUpdate(
    w.app,
    { roles: { cache: oldRoles }, guild: w.guild },
    { roles: { cache: w.user2.roles.cache }, guild: w.guild, id: w.user2.id },
  );
  eq(w.sentTo(w.config.channels.moderationLogs).length, before, 'dedupe of the same change');
  await cmd(w, w.admin, `.رول <@${w.user2.id}> Shop 1`);
  assert(!w.user2.roles.cache.has(role), 'toggle removes');
  await cmd(w, w.admin, `.رول <@${w.user2.id}> <@&700000000000000001>`);
  assert(/managed/.test(lastText(w)));
  await cmd(w, w.admin, `.رول <@${w.user2.id}> <@&700000000000000002>`);
  assert(/higher than or equal to my highest role/.test(lastText(w)));
  w.botPerms.delete('ManageRoles');
  await cmd(w, w.admin, `.رول <@${w.user2.id}> <@&${role}>`);
  assert(/Manage Roles/.test(lastText(w)));
  w.botPerms.add('ManageRoles');
  const rm = w.makeMember('100000000000000020', { name: 'LvlMgr', roleIds: [w.config.roles.levelManager] });
  await cmd(w, rm, `.r <@${w.user2.id}> <@&${role}>`);
  assert(w.user2.roles.cache.has(role), 'config role manager allowed');
  await cmd(w, w.admin, `.شيل <@${w.user2.id}> <@&${role}>`);
  assert(!w.user2.roles.cache.has(role));
  // Hierarchy: a role manager may not touch someone at or above their own rank.
  const highTarget = w.makeMember('100000000000000023', { name: 'HighTarget', roleIds: [w.config.roles.admin] });
  const lowManager = w.makeMember('100000000000000024', { name: 'LowMgr', roleIds: [w.config.roles.levelManager] });
  await cmd(w, lowManager, `.رول <@${highTarget.id}> <@&${role}>`);
  assert(/equal to or higher than yours/.test(lastText(w)), 'hierarchy explained instead of a silent failure');
  assert(!highTarget.roles.cache.has(role), 'the higher member is untouched');
  w.cleanup();
});

test('role menu: single select, pagination wraps, requester-only, toggle then close and delete', async () => {
  const w = await newWorld();
  for (let i = 0; i < 30; i += 1)
    w.guild.roles.cache.set(`71000000000000${String(i).padStart(4, '0')}`, {
      id: `71000000000000${String(i).padStart(4, '0')}`,
      name: `Extra ${i}`,
      position: 1 + i / 100,
      managed: false,
      permissions: { bitfield: 0n },
    });
  await cmd(w, w.admin, `.رول <@${w.user2.id}>`);
  const sent = w.lastSent(w.chat.id);
  const [selectRow, buttonRow] = sent.payload.components.map((r) => r.toJSON());
  eq(selectRow.components.length, 1);
  eq(selectRow.components[0].options.length, 25);
  eq(selectRow.components[0].custom_id, `roleselect:rolepick:${w.user2.id}:${w.admin.id}:0`);
  const embedDesc = sent.payload.embeds[0].data.description;
  eq(embedDesc, `Pick a role\n<@${w.user2.id}>\nPage 1 of 3`);
  eq(
    buttonRow.components.map((b) => b.custom_id.split(':')[0]),
    ['rolepage', 'roleindicator', 'rolepage', 'roleclose'],
  );
  eq([buttonRow.components[1].label, buttonRow.components[1].disabled], ['1/3', true]);
  const positions = selectRow.components[0].options.map((o) => w.guild.roles.cache.get(o.value).position);
  eq(
    positions,
    [...positions].sort((a, b) => b - a),
    'sorted by position descending',
  );
  assert(
    !selectRow.components[0].options.some((o) =>
      ['700000000000000001', '700000000000000002', w.guild.id].includes(o.value),
    ),
    'managed / higher / everyone excluded',
  );

  const nav = async (dir, page, user = w.admin) => {
    const i = w.interaction('button', {
      customId: `rolepage:${dir}:rolepick:${w.user2.id}:${w.admin.id}:${page}`,
      user: user.user,
      member: user,
      message: sent.message,
    });
    await act(w, i);
    return i;
  };
  let i = await nav('next', 2);
  assert(i.last().components[0].toJSON().components[0].custom_id.endsWith(':0'), 'next wraps last -> first');
  i = await nav('prev', 0);
  assert(i.last().components[0].toJSON().components[0].custom_id.endsWith(':2'), 'prev wraps first -> last');
  i = await nav('next', 0, w.user);
  eq([i.last().content, i.last().flags], [NOT_OWNER_TEXT, 64]);

  const pick = (user, value) =>
    w.interaction('select', {
      customId: selectRow.components[0].custom_id,
      user: user.user,
      member: user,
      values: [value],
      message: sent.message,
    });
  const stranger = pick(w.user, '1566541164138594324');
  await act(w, stranger);
  eq(stranger.last().content, 'This menu is only for the member who opened it.');
  assert(!w.user2.roles.cache.has('1566541164138594324'));
  const ok = pick(w.admin, '1566541164138594324');
  await act(w, ok);
  assert(w.user2.roles.cache.has('1566541164138594324'));
  eq(ok.last().components, [], 'components removed after the choice');
  await w.sleep(60);
  assert(sent.message.deleted, 'message deleted shortly after the choice');

  await cmd(w, w.admin, `.شيل <@${w.user2.id}>`);
  const rem = w.lastSent(w.chat.id);
  const remRow = rem.payload.components[0].toJSON().components[0];
  eq(
    remRow.options.map((o) => o.value),
    ['1566541164138594324', '700000000000000004'],
  );
  eq(rem.payload.components.length, 2);
  eq(rem.payload.components[1].toJSON().components.length, 1, 'single page: close only');
  const rpick = w.interaction('select', {
    customId: remRow.custom_id,
    user: w.admin.user,
    member: w.admin,
    values: ['1566541164138594324'],
    message: rem.message,
  });
  await act(w, rpick);
  assert(!w.user2.roles.cache.has('1566541164138594324'), 'roleremove removes');
  const close = w.interaction('button', {
    customId: `roleclose:roleremove:${w.user2.id}:${w.admin.id}`,
    user: w.admin.user,
    member: w.admin,
    message: rem.message,
  });
  await act(w, close);
  await w.sleep(60);
  assert(rem.message.deleted);
  w.cleanup();
});

test('nick: change, reset, 32 character limit', async () => {
  const w = await newWorld();
  await cmd(w, w.mod, `.nick <@${w.user2.id}> Brand New`);
  eq(w.user2.nickname, 'Brand New');
  await cmd(w, w.mod, `.نك <@${w.user2.id}>`);
  eq(w.user2.nickname, null);
  await cmd(w, w.mod, `.nickname <@${w.user2.id}> ${'x'.repeat(33)}`);
  assert(/32/.test(lastText(w)) && w.user2.nickname === null);
  w.cleanup();
});

test('setup commands: setprefix, autorole, welcome, logs persist in the database', async () => {
  const w = await newWorld();
  // Default auto-role from the config is granted to every member who joins.
  eq(w.app.settings.autoroleId, '1579084157122781244');
  await cmd(w, w.admin, '.setprefix !');
  eq(w.store.getPath('settings.prefix'), '!');
  const m = await cmd(w, w.user, '!info');
  eq(m.reactionsAdded.length, 1);
  await cmd(w, w.admin, '!autorole <@&1566541164138594324>');
  eq(w.app.settings.autoroleId, '1566541164138594324');
  await cmd(w, w.admin, '!welcome off');
  eq(w.app.settings.welcomeEnabled, false);
  await cmd(w, w.admin, `!welcome gif <#${w.chat.id}>`);
  eq(w.app.settings.welcomeChannel('gifWelcome'), w.chat.id);
  await cmd(w, w.admin, `!logs serverLogs <#${w.chat.id}>`);
  eq(w.app.settings.logChannel('serverLogs'), w.chat.id);
  await cmd(w, w.admin, '!logs serverLogs reset');
  eq(w.app.settings.logChannel('serverLogs'), w.config.channels.serverLogs);
  await cmd(w, w.user, '!setprefix ?');
  eq(w.store.getPath('settings.prefix'), '!');
  w.cleanup();
});

test('welcome: chat room gets the Welcome @mention card; gif room gets the V2 card; join runs autorole + both', async () => {
  const w = await newWorld();
  const m = await cmd(w, w.admin, '.wlc');
  assert(m.reactionsAdded.length === 1);
  // gifWelcome room gets the V2 card.
  const gifRoom = w.sentTo(w.config.channels.gifWelcome);
  eq(gifRoom.length, 1, 'gif welcome room gets the card');
  const card = gifRoom[0].payload;
  assert(card.files.length === 1);
  assert(card.files[0].name === 'welcome.gif', 'the card carries the gif');
  assert(card.flags & 32768, 'the welcome is a Components V2 card');
  const cardJson = JSON.stringify(card.components[0].toJSON());
  assert(cardJson.includes('Welcome') && cardJson.includes(`<@${w.admin.id}>`), 'header greets the member');
  assert(cardJson.includes('GLORY'), 'the header says GLORY (never Alpha)');
  assert(cardJson.includes('attachment://welcome.gif'), 'the gif sits full width under the divider');
  // chat/firstWelcome room gets the `Welcome @mention` card with the three
  // welcome buttons (owner spec: the mention emoji is 1583899199588794388).
  const chatRoom = w.sentTo(w.config.channels.firstWelcome);
  eq(chatRoom.length, 1, 'one welcome message in the chat room');
  const chatMsg = chatRoom[0].payload;
  assert(chatMsg.flags & 32768, 'the chat welcome is a Components V2 card too');
  const chatJson = JSON.stringify(chatMsg.components.map((c) => c.toJSON()));
  assert(chatJson.includes(`<@${w.admin.id}>`), 'chat welcome mentions the member');
  assert(chatJson.includes('Welcome'), 'chat welcome greets in English');
  assert(chatJson.includes('1583899199588794388'), 'the configured welcome emoji');
  for (const label of ['Take your role', 'Read rules', 'Talk with ppl']) {
    assert(chatJson.includes(label), `welcome button: ${label}`);
  }
  w.register();
  w.app.store.setPath('settings.logChannels.memberLogs', w.chat.id);
  w.app.store.setPath('settings.autoroleId', '1566541164138594324');
  const joiner = w.makeMember('100000000000000030', { name: 'Newbie' });
  w.client.emit('guildMemberAdd', joiner);
  await w.sleep(1500);
  assert(joiner.roles.cache.has('1566541164138594324'), 'autorole');
  eq(w.sentTo(w.config.channels.gifWelcome).length, 2, 'a join adds one more card to the gif room too');
  eq(w.sentTo(w.config.channels.firstWelcome).length, 2, 'a join adds exactly one more message to the chat room');
  // Same member leaving/rejoining inside the minute: no second welcome.
  w.client.emit('guildMemberAdd', joiner);
  await w.sleep(400);
  eq(w.sentTo(w.config.channels.firstWelcome).length, 2, 'rejoin within a minute is not welcomed again');
  eq(w.sentTo(w.config.channels.gifWelcome).length, 2, 'rejoin does not repeat in the gif room either');
  assert(
    w.sentTo(w.chat.id).some((s) => logCardData(s.payload).title === 'member joined'),
    'join log',
  );
  w.cleanup();
});

test('invites: join credited to the inviter, .i rank-room only, /all hands out roles', async () => {
  const w = await newWorld();
  w.register();
  const { prime, countFor } = require('../src/systems/invites');
  const inviter = w.user2;
  // Snapshot an invite, then bump its uses as if someone joined through it.
  w.guild.invites._list = [{ code: 'abc123', uses: 0, inviter: { id: inviter.id } }];
  eq(await prime(w.guild), true);
  w.guild.invites._list[0].uses = 1;
  const joiner = w.makeMember('100000000000000050', { name: 'Invited' });
  w.client.emit('guildMemberAdd', joiner);
  await w.sleep(1500);
  eq(countFor(w.app, inviter.id), 1, 'the join is credited to the inviter');
  eq(countFor(w.app, w.user.id), 0, 'nobody else gets a count');
  const gif = w.sentTo(w.config.channels.gifWelcome);
  const inviteCard = gif[gif.length - 1].payload;
  const inviteJson = JSON.stringify(inviteCard.components[0].toJSON());
  assert(inviteJson.includes(`invite by <@${inviter.id}>`), 'welcome shows invite by with a real mention');
  assert(inviteCard.allowedMentions.users.includes(inviter.id), 'the inviter is pinged');
  const plainRoom = w.sentTo(w.config.channels.gifWelcome);
  eq(plainRoom.length, 1, 'the gif welcome room gets the same single card too');
  assert(
    !JSON.stringify(gif[gif.length - 1].payload.components[0].toJSON()).includes('undefined'),
    'the card never leaks undefined',
  );

  // .i works only inside the rank room.
  await cmd(w, w.user, '.i');
  assert(!w.lastSent(w.chat.id), '.i is ignored outside the rank room');
  const room = w.ch('rankRoom');
  await cmd(w, inviter, '.i', { channel: room });
  const out = w.lastSent(room.id).payload;
  eq(out.embeds[0].data.color, 0x2b2d31, 'neutral result card color');
  eq(out.embeds[0].data.title, 'i', 'command title');
  assert(out.embeds[0].data.description.includes('**1** member'), 'the count in the card');
  await cmd(w, w.user, '.i', { channel: room });
  assert(w.lastSent(room.id).payload.embeds[0].data.description.includes('No members have joined'), 'zero state');
  // Real lifetime total: invites used 7 times BEFORE the bot ever counted must
  // still show 7 (the stored since-bot count stays 0 — Discord is the truth).
  w.guild.invites._list.push(
    { code: 'pre1', uses: 5, inviter: { id: w.user.id } },
    { code: 'pre2', uses: 2, inviter: { id: w.user.id } },
  );
  eq(countFor(w.app, w.user.id), 0, 'store still knows nothing about the pre-bot joins');
  await cmd(w, w.user, '.i', { channel: room });
  assert(
    w.lastSent(room.id).payload.embeds[0].data.description.includes('**7** member'),
    'real lifetime invite total from Discord',
  );

  // /all: denied for a normal member, works for an admin.
  let i = w.interaction('chat', {
    commandName: 'all',
    member: w.user,
    user: w.user.user,
    options: {},
    channel: w.chat,
  });
  await act(w, i);
  eq(i.last().content, "You don't have permission!");
  const lateBot = w.makeMember('100000000000000051', { name: 'LateBot', bot: true });
  i = w.interaction('chat', { commandName: 'all', member: w.admin, user: w.admin.user, options: {}, channel: w.chat });
  await act(w, i);
  assert(w.user.roles.cache.has(w.config.allRoleId), 'human got the /all role');
  assert(w.user2.roles.cache.has(w.config.allRoleId));
  assert(w.admin.roles.cache.has(w.config.allRoleId), 'the invoker too');
  assert(lateBot.roles.cache.has(w.config.botAutoroleId), 'bots get the bot role from /all');
  assert(i.last().content.startsWith('Done:'), i.last().content);

  // A bot joining later receives its autorole automatically.
  const freshBot = w.makeMember('100000000000000052', { name: 'FreshBot', bot: true });
  w.client.emit('guildMemberAdd', freshBot);
  await w.sleep(600);
  assert(freshBot.roles.cache.has(w.config.botAutoroleId), 'bot autorole on join');
  assert(!freshBot.roles.cache.has(w.config.allRoleId), 'bots never get the human /all role');
  w.cleanup();
});

test('relay room: member messages are re-sent by the bot, commands do not run, no XP', async () => {
  const w = await newWorld();
  const relay = w.ch('relay');
  const m = await cmd(w, w.user, '.ban someone', { channel: relay });
  assert(m.deleted, 'original deleted by the relay');
  eq(lastText(w, relay), '.ban someone');
  assert(!w.sent.some((s) => s.payload.content === "You don't have permission!"), 'command not executed');
  eq(w.app.levels.user(w.guild.id, w.user.id).messages, 0, 'relay messages earn no XP');
  assert(
    !w.sent.some((s) => s.channelId === w.config.channels.deletedMessages),
    'relay deletions are not logged as deleted messages',
  );
  const botMsg = w.say(w.bot, relay, 'from bot');
  const count = w.sentTo(relay.id).length;
  await messageCreate.execute(w.app, botMsg);
  eq(w.sentTo(relay.id).length, count, 'loop guard');
  w.cleanup();
});

test('rank: only the word رانك, only in the rank room, no banner image, command kept', async () => {
  const w = await newWorld();
  const room = w.ch('rankRoom');
  const outside = await cmd(w, w.user, 'رانك');
  assert(!w.lastSent(w.chat.id), 'ignored outside the rank room (no Unknown command)');
  const m = await cmd(w, w.user, 'رانك', { channel: room });
  const out = w.lastSent(room.id).payload;
  assert(!out.files.some((f) => f.name === 'rank-banner.png'), 'no banner image in rank');
  assert(!out.embeds, 'the rank card carries no classic embed');
  const rankJson = JSON.stringify(out.components[0].toJSON());
  assert((out.files || []).length === 1, 'the rank card carries one picture');
  assert(rankJson.includes('XP'), 'the rank card carries the XP row');
  assert(!m.deleted && !outside.deleted);
  const before = w.sent.length;
  await cmd(w, w.user, '.رانك', { channel: room });
  assert(w.sent.length === before + 1 && w.lastSent(room.id).payload.content === 'Unknown command!', 'no rank alias');
  await cmd(w, w.user, 'rank', { channel: room });
  eq(w.sent.length, before + 1);
  w.cleanup();
});

test('message order: commands earn no XP, normal chat does, auto emoji reacts', async () => {
  const w = await newWorld();
  await cmd(w, w.user, '.help');
  eq(w.app.levels.user(w.guild.id, w.user.id).messages, 0);
  const autoEmoji = require('../src/systems/autoEmoji');
  autoEmoji.add(w.app, 'glory', 'emoji', '🔥');
  const m = await cmd(w, w.user, 'glory is great');
  eq(w.app.levels.user(w.guild.id, w.user.id).messages, 1);
  eq(m.reactionsAdded, ['🔥']);
  await cmd(w, w.user, 'second quickly');
  eq(w.app.levels.user(w.guild.id, w.user.id).messages, 1, 'XP cooldown');
  w.cleanup();
});

const ticketOpen = async (w, member, type) => {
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
const btn = (w, customId, member, channel) => {
  const i = w.interaction('button', {
    customId,
    user: member.user,
    member,
    channel,
    message: w.lastSent(channel.id)?.message,
  });
  return act(w, i).then(() => i);
};

test('tickets: Support flow create/claim/add/escalate/close/delete with ticketLogs', async () => {
  const w = await newWorld();
  const open = await ticketOpen(w, w.user, 'support');
  const ch = w.created[0];
  assert(open.responses.at(-1).content.includes(ch.id));
  eq(ch.createOpts.parent, w.config.channels.ticketCategory);
  assert(ch.createOpts.permissionOverwrites.some((o) => o.id === w.config.roles.support));
  // Inside the channel the card is one picture (the opener's banner with their
  // avatar) and a row per fact: who opened it, the type, who has it, when.
  const first = w.lastSent(ch.id).payload;
  eq(first.flags, 1 << 15, 'the ticket card is a V2 card');
  const cardJson = JSON.stringify(first.components.map((c) => c.toJSON()));
  const cardFiles = (first.files || []).map((f) => f.name);
  assert(cardFiles.length <= 1, `the card carries one picture at most: ${cardFiles.join(',') || 'none'}`);
  assert(!cardFiles.includes('glory-banner.jpg'), 'the ticket banner is not repeated under the rows');
  const actionRows = [];
  const walkCard = (node) => {
    const j = node.toJSON ? node.toJSON() : node;
    if (j.type === 1) actionRows.push(j);
    (j.components || []).forEach(walkCard);
  };
  first.components.forEach(walkCard);
  eq(actionRows.length, 1, 'the card carries one button row');
  eq(
    actionRows[0].components.map((c) => c.custom_id),
    ['ticket:claim', 'ticket:close', 'ticket:add', 'ticket:transcript'],
    'the four card buttons, in order',
  );
  assert(
    actionRows[0].components.every((c) => c.label && c.label.length > 0),
    'every card button carries its label',
  );
  assert(cardJson.includes('#0001'), `the card numbers the ticket: ${cardJson.slice(0, 300)}`);
  assert(cardJson.includes('Ticket #'), 'the card has its ticket row');
  assert(cardJson.includes(`<@${w.user.id}>`), 'the card names the requester');
  assert(cardJson.includes('دعم فني'), 'the card names the type');
  assert(cardJson.includes('Opened'), 'the card carries the opening time');
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'open');

  const again = await ticketOpen(w, w.user, 'buy_bot');
  assert(/already have an open ticket/i.test(again.last().content), 'one open ticket per user');
  eq(w.created.length, 1);

  // Claim: staff only, once.
  await cmd(w, w.user, 'claim', { channel: ch });
  assert(/support team/i.test(lastText(w, ch)), 'only support can claim');
  await cmd(w, w.admin, 'claim', { channel: ch });
  eq(w.store.getPath(`tickets.${ch.id}.claimedBy`), w.admin.id, 'claim records the staff member');
  await cmd(w, w.admin, 'claim', { channel: ch });
  assert(/already claimed/i.test(lastText(w, ch)), 'a second claim is refused');

  // Add a member, then remove them again.
  await cmd(w, w.admin, `add <@${w.user2.id}>`, { channel: ch });
  assert(
    ch.overwriteEdits.some((e) => e.id === w.user2.id && e.perms.ViewChannel),
    'member added',
  );
  eq(w.store.getPath(`tickets.${ch.id}.added`), [w.user2.id]);
  await cmd(w, w.admin, `remove <@${w.user2.id}>`, { channel: ch });
  eq(w.store.getPath(`tickets.${ch.id}.added`), [], 'member removed again');

  // Escalate.
  await cmd(w, w.admin, 'escalate', { channel: ch });
  assert(
    ch.overwriteEdits.some((e) => e.id === w.config.roles.escalation),
    'escalation role added',
  );
  eq(w.store.getPath(`tickets.${ch.id}.escalated`), true);

  // Close, straight from the command: the card has no confirmation button.
  await cmd(w, w.user, 'close', { channel: ch });
  assert(/closed by/i.test(lastText(w, ch)), `close reply: ${lastText(w, ch)}`);
  await w.sleep(120);
  assert(w.channelsDeleted.includes(ch.id), 'channel deleted after closing');
  eq(w.store.getPath(`tickets.${ch.id}`), undefined);
  const titles = w.sentTo(w.config.channels.ticketLogs).map((s) => s.payload.embeds[0].data.title);
  eq(titles, [
    'Ticket Opened',
    'Ticket Claimed',
    'Ticket Member Added',
    'Ticket Member Removed',
    'Ticket Escalated',
    'Ticket Closed',
    'Ticket Deleted',
  ]);
  const logBody = w
    .sentTo(w.config.channels.ticketLogs)[4]
    .payload.embeds[0].data.fields.map((f) => f.value)
    .join('\n');
  for (const f of ['Action', 'Ticket', 'Type', 'Owner', 'By', 'Claimed by', 'Opened', 'Time'])
    assert(logBody.includes(`**${f}**`), f);
  w.cleanup();
});

test('tickets: Partner type opens with the partner role, شراكة label and an owner notification', async () => {
  const w = await newWorld();
  const roleId = '1561044845269876736';
  eq(w.config.ticketOptions.partner.roleId, roleId, 'partner role comes from config');
  const ownerMember = w.makeMember(w.guild.ownerId, { name: 'ServerOwner' });
  const sel = await ticketOpen(w, w.user2, 'partner');
  eq(sel.last().type, 'modal', 'Partner first collects the server details');
  const modal = w.interaction('modal', {
    customId: 'ticket:partnermodal',
    user: w.user2.user,
    member: w.user2,
    channel: w.ch('ticketPanel'),
    fields: {
      server_name: 'Glory Server',
      server_link: 'https://discord.gg/glory',
      members: '500',
      active: 'daily',
    },
  });
  await act(w, modal);
  const ch = w.created.at(-1);
  assert(ch, 'partner ticket channel created');
  assert(ch.createOpts.name.startsWith('partner-'), `channel is named partner-*: ${ch.createOpts.name}`);
  assert(
    ch.createOpts.permissionOverwrites.some((o) => o.id === roleId),
    'partner role can see the ticket',
  );
  const messages = w.sentTo(ch.id).map((s) => s.payload);
  const first = messages[0];
  const cardText = JSON.stringify(first.components.map((c) => c.toJSON()));
  assert(cardText.includes('شراكة'), 'type label is شراكة');
  // The card inside the channel is the banner and one strip line: the partner
  // role is not on it (it rides on the channel permissions), and the R6 answers
  // stay out of it too.
  assert(!cardText.includes('اسم السيرفر'), 'no server-name field on the card');
  assert(!cardText.includes('رابط السيرفر'), 'no server-link field on the card');
  assert(!cardText.includes('عدد الأعضاء'), 'no member-count field on the card');

  // R6: (1) link-only message with no mentions, (2) embed with exactly two fields.
  const linkMsg = messages.find((p) => p.content === 'https://discord.gg/glory');
  assert(linkMsg, 'link message posted');
  eq(linkMsg.allowedMentions, { parse: [] }, 'link message must not ping anyone');
  const infoMsg = messages.find((p) => p.embeds?.[0]?.data?.fields?.some((f) => f.name === 'Server name'));
  assert(infoMsg, 'server info embed posted');
  eq(
    infoMsg.embeds[0].data.fields.map((f) => [f.name, f.value]),
    [
      ['Server name', 'Glory Server'],
      ['Member count', '500'],
    ],
  );

  const dm = w.sentTo(`dm:${ownerMember.id}`);
  eq(dm.length, 1, 'the owner got exactly one DM');
  assert(
    dm[0].payload.embeds[0].data.title === 'New partner ticket',
    'owner DM announces the partner ticket without emoji',
  );
  assert(!hasEmoji(JSON.stringify(dm[0].payload.embeds[0].data)), 'partner owner DM has no emojis');
  assert(dm[0].payload.embeds[0].data.description.includes(ch.id), 'owner DM links the ticket channel');
  eq(w.store.getPath(`tickets.${ch.id}.type`), 'partner');
  w.cleanup();
});

test('tickets: a deleted configured role never renders as @unknown-role', async () => {
  const w = await newWorld();
  // The role ids stay in config, but the roles themselves are gone from the guild.
  // Support display/ping now uses the configured support role (R7), not escalation.
  w.guild.roles.cache.delete(w.config.roles.support);
  for (const id of w.config.ticketOptions.support.roleIds || []) w.guild.roles.cache.delete(id);
  w.guild.roles.cache.delete(w.config.roles.escalation); // escalation button also missing
  await ticketOpen(w, w.user, 'support');
  const ch = w.created[w.created.length - 1];
  const first = w.lastSent(ch.id).payload;
  const cardJson = JSON.stringify(first.components.map((c) => c.toJSON()));
  assert(!/@unknown-role/.test(cardJson), 'a deleted role never renders as a broken mention');
  assert(!cardJson.includes('<@&'), 'no deleted role is mentioned on the card');
  // The opening pings ride inside the card, so the owner is allow-listed while
  // the deleted role is not.
  eq(first.allowedMentions.roles, [], 'the deleted role is not allow-listed');
  // Escalation is refused with a clear message instead of a dead overwrite.
  await cmd(w, w.admin, 'escalate', { channel: ch });
  eq(lastText(w, ch), 'No escalation role is configured.');
  eq(w.store.getPath(`tickets.${ch.id}.escalated`), false, 'escalation recorded nothing');
  w.cleanup();
});

test('tickets: remove user, rename, transcript and close-cancel controls', async () => {
  const w = await newWorld();
  await ticketOpen(w, w.user, 'support');
  const ch = w.created[w.created.length - 1];

  let i = await btn(w, 'ticket:add', w.admin, ch);
  eq(i.last().type, 'modal');
  const addModal = w.interaction('modal', {
    customId: 'ticket:addmodal',
    user: w.admin.user,
    member: w.admin,
    channel: ch,
    fields: { userId: `<@${w.user2.id}>` },
  });
  await act(w, addModal);
  eq(w.store.getPath(`tickets.${ch.id}.added`), [w.user2.id]);

  i = await btn(w, 'ticket:remove', w.admin, ch);
  eq(i.last().type, 'modal');
  const rmModal = w.interaction('modal', {
    customId: 'ticket:removemodal',
    user: w.admin.user,
    member: w.admin,
    channel: ch,
    fields: { userId: `<@${w.user2.id}>` },
  });
  await act(w, rmModal);
  assert(
    ch.overwriteEdits.some((e) => e.id === w.user2.id && e.perms.ViewChannel === null),
    'member access removed',
  );
  eq(w.store.getPath(`tickets.${ch.id}.added`), []);

  i = await btn(w, 'ticket:rename', w.user, ch);
  eq(i.last().type, 'modal');
  const rnModal = w.interaction('modal', {
    customId: 'ticket:renamemodal',
    user: w.user.user,
    member: w.user,
    channel: ch,
    fields: { name: 'My Ticket Name' },
  });
  await act(w, rnModal);
  eq(ch.name, 'my-ticket-name');
  eq(w.store.getPath(`tickets.${ch.id}.channelName`), 'my-ticket-name');

  i = await btn(w, 'ticket:transcript', w.admin, ch);
  assert(i.last().files?.[0]?.name?.startsWith('transcript-'), 'transcript file sent');

  i = await btn(w, 'ticket:close', w.user, ch);
  eq(i.last().embeds[0].data.title, 'Close Ticket?');
  await btn(w, 'ticket:closecancel', w.user, ch);
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'open', 'cancel keeps the ticket open');
  w.cleanup();
});

test('tickets: auto-delete after the configured lifetime; restart restore expires aged tickets', async () => {
  const w = await newWorld();
  w.app.config.tickets.autoDeleteAfterHours = 0.0005; // 1.8 seconds for the test
  await ticketOpen(w, w.user2, 'support');
  const ch = w.created[w.created.length - 1];
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'open');
  await w.sleep(2300);
  assert(w.channelsDeleted.includes(ch.id), 'expired ticket channel deleted');
  eq(w.store.getPath(`tickets.${ch.id}`), undefined, 'expired ticket record removed');
  const expiryNotices = w.sentTo(ch.id).filter((x) => /being deleted now/i.test(String(x.payload?.content || '')));
  eq(expiryNotices.length, 1, 'the expiry notice is sent once before the channel goes');

  // Startup restore: a ticket already older than the lifetime expires immediately.
  await ticketOpen(w, w.user, 'support');
  const ch2 = w.created[w.created.length - 1];
  const rec2 = w.app.tickets.get(ch2.id);
  rec2.createdAt = Date.now() - 5 * 3600 * 1000;
  // Expiry now counts from the last activity, so an old-but-active ticket must
  // stay open unless both timestamps are stale.
  rec2.lastActivityAt = rec2.createdAt;
  w.app.tickets.records.set(ch2.id, rec2);
  w.app.tickets.restoreExpiryTimers();
  await w.sleep(250);
  assert(w.channelsDeleted.includes(ch2.id), 'aged ticket expired on restore');

  const titles = w.sentTo(w.config.channels.ticketLogs).map((s) => s.payload.embeds[0].data.title);
  assert(titles.filter((t) => t === 'Ticket Closed').length >= 2, 'expiry closes are logged');
  assert(titles.filter((t) => t === 'Ticket Deleted').length >= 2, 'expiry deletions are logged');
  w.cleanup();
});

test('rules command: one card with the banner on top, repost replaces the old message', async () => {
  const w = await newWorld();
  await cmd(w, w.admin, '.rules');
  const first = w.lastSent(w.chat.id);
  const sent = first.payload;
  eq(sent.flags, 1 << 15, 'one Components V2 card');
  eq(sent.embeds, undefined, 'no classic embed alongside it');
  const card = sent.components[0].toJSON();
  eq(card.components[0].type, 12, 'the banner is the first thing in the card');
  eq(card.components[0].items[0].media.url, 'attachment://rules.gif', 'the gif is attached from the repo');
  eq(
    sent.files.map((f) => f.name),
    ['rules.gif'],
    'the banner ships with the card',
  );
  const texts = card.components.filter((c) => c.type === 10).map((c) => c.content);
  eq(texts[0], '**rules**', 'lowercase bold title');
  eq(texts[1].startsWith('Please follow these rules'), true, 'intro line');
  const body = texts.find((t) => t.includes('No harassment'));
  for (const [i, heading] of [
    'No harassment or toxic behavior',
    'No advertising',
    'No spam or flooding',
    'No bypassing moderation',
    'Keep content appropriate',
    'Respect staff decisions',
    'Do not abuse bot features',
    'Avoid unnecessary drama',
    'Use common sense',
  ].entries()) {
    assert(body.includes(`**${i + 1}. ${heading}**`), `rule heading: ${heading}`);
  }
  assert(
    body.includes(
      '**9. Use common sense**\n> Not every situation can be covered by a written rule. Use reasonable judgment when interacting here.',
    ),
    'last rule text matches the requested copy',
  );
  assert(!body.includes('@everyone'), 'no mass ping text');
  eq(w.store.getPath('messages.rules'), first.message.id);

  await cmd(w, w.admin, '.rules');
  assert(first.message.deleted, 'previous rules message deleted on repost');
  assert(w.store.getPath('messages.rules') !== first.message.id, 'store points at the new message');
  w.cleanup();
});

test('badwords: /badwords add/remove/list admin-only, matching messages deleted for everyone incl. staff/owner', async () => {
  const w = await newWorld();
  const slash = async (member, options) => {
    const i = w.interaction('chat', { commandName: 'badwords', member, user: member.user, options, channel: w.chat });
    await act(w, i);
    return i;
  };

  let i = await slash(w.user, { sub: 'add', word: 'كلمة سيئة' });
  eq(i.last().content, "You don't have permission!");

  i = await slash(w.admin, { sub: 'add', word: 'كلمة سيئة' });
  assert(i.last().content.includes('Added'));
  i = await slash(w.admin, { sub: 'add', word: 'badword' });
  assert(i.last().content.includes('Added'));
  i = await slash(w.admin, { sub: 'add', word: 'كلمة سيئة' });
  assert(i.last().content.includes('already filtered'));

  i = await slash(w.admin, { sub: 'list' });
  assert(i.last().content.includes('كلمة سيئة') && i.last().content.includes('badword'));

  // Many words in one go, separated by commas (English and Arabic).
  i = await slash(w.admin, { sub: 'add', word: 'sv1, sv2،badword2, sv1' });
  assert(i.last().content.includes('Added 3'), `bulk add reply: ${i.last().content}`);
  i = await slash(w.admin, { sub: 'list' });
  assert(i.last().content.includes('sv1') && i.last().content.includes('badword2'));
  assert(i.last().content.includes('كسمك'), 'configured default bad words are seeded');

  // Dot-separated paste (how a whole list is usually pasted) splits into individual words.
  i = await slash(w.admin, { sub: 'add', word: 'dotone.dottwo.dotthree' });
  assert(i.last().content.includes('Added 3'), `dot bulk add reply: ${i.last().content}`);

  const m = await cmd(w, w.user2, 'هذه كلمة سيئة هنا');
  assert(m.deleted, 'message containing a bad word is deleted');
  const warning = w
    .sentTo(w.chat.id)
    .find((s) => String(s.payload.embeds?.[0]?.data?.description || '').includes('Do not use inappropriate language'));
  assert(warning, 'warning embed posted');
  assert(
    String(warning.payload.embeds[0].data.description).startsWith('<:e45105:1579914731689345105> '),
    'warning embed starts with the configured caution emoji, not unicode',
  );
  assert(String(warning.payload.embeds[0].data.description).includes(w.user2.id), 'warning embed pings the author');
  await w.sleep(60);
  assert(!warning.message.deleted, 'bad word warning embed is not auto-deleted after the quick-reply delay');

  // Common Arabic article/clitic glued to the left still hits the stored word.
  const glued = await cmd(w, w.user2, 'يا ابن الbadword');
  assert(glued.deleted, 'prefixed bad word is still deleted');
  let logs = w.sentTo(w.config.channels.badwordLogs);
  assert(logs.length >= 2, 'deletions are logged to the badword log channel');
  let logEmbed = logs.at(-1).payload.embeds[0].data;
  assert(logEmbed.fields.some((f) => f.name === 'Bad Word' && f.value === 'badword'));
  assert(logEmbed.fields.some((f) => f.name === 'Deleted Message' && f.value.includes('يا ابن الbadword')));
  assert(logEmbed.fields.some((f) => f.name === 'Member' && f.value.includes(w.user2.id)));
  assert(logEmbed.fields.some((f) => f.name === 'Time' && f.value.startsWith('<t:')));
  const logJson = logs.at(-1).payload.embeds[0].toJSON();
  eq(logJson.fields.length, 1, 'bad word log serialized as one house-style body');
  assert(
    logJson.fields[0].value.startsWith('> ') && logJson.fields[0].value.includes('**Bad Word**'),
    'bad word log is a quoted body',
  );

  // Replying with a bad word logs who was replied to.
  const hello = await cmd(w, w.admin, 'hello there');
  const replyMsg = await cmd(w, w.user2, 'sv2 هنا', { extra: { reference: hello } });
  assert(replyMsg.deleted, 'reply containing a bad word is deleted');
  logs = w.sentTo(w.config.channels.badwordLogs);
  logEmbed = logs.at(-1).payload.embeds[0].data;
  assert(logEmbed.fields.some((f) => f.name === 'Bad Word' && f.value === 'sv2'));
  assert(
    logEmbed.fields.some((f) => f.name === 'Replied To' && f.value === `<@${w.admin.id}>`),
    'reply target logged',
  );

  const staffMsg = await cmd(w, w.admin, 'كلمة سيئة للاختبار');
  assert(staffMsg.deleted, 'even staff/owner messages are deleted');
  const ownerLike = w.makeMember(w.guild.ownerId, { name: 'Owner' });
  const ownerMsg = await cmd(w, ownerLike, 'badword من الاونر');
  assert(ownerMsg.deleted, 'server owner messages are deleted too');

  // ة/ه normalization: removing with the هـ form unregisters the ة word.
  await slash(w.admin, { sub: 'remove', word: 'كلمة سيئه' });
  const m2 = await cmd(w, w.user2, 'كلمة سيئة تاني');
  assert(!m2.deleted, 'removed word no longer filtered');

  // Bulk remove in one go.
  i = await slash(w.admin, { sub: 'remove', word: 'sv1, badword2' });
  assert(i.last().content.includes('Removed 2'), `bulk remove reply: ${i.last().content}`);
  const m3 = await cmd(w, w.user2, 'sv1 هنا');
  assert(!m3.deleted, 'bulk-removed word no longer filtered');

  // Exempt channels are never filtered (configured list).
  w.app.config.badwordsExemptChannels = [w.chat.id];
  const exemptMsg = await cmd(w, w.user2, 'badword هنا');
  assert(!exemptMsg.deleted, 'exempt channel is not filtered');

  // Exempt users are never filtered (configured list), while others still are.
  w.app.config.badwordsExemptChannels = [];
  w.app.config.badwordsExemptUsers = [w.user2.id];
  const exemptUserMsg = await cmd(w, w.user2, 'badword من مستخدم مستثنى');
  assert(!exemptUserMsg.deleted, 'exempt user is not filtered');
  assert(
    !w
      .sentTo(w.chat.id)
      .some(
        (s) =>
          String(s.payload.embeds?.[0]?.data?.description || '').includes('Do not use inappropriate language') &&
          s.payload.embeds[0].data.description.includes(w.user2.id) &&
          s.payload.embeds[0].data.description.includes('مستثنى'),
      ),
    'no warning for exempt user',
  );
  const otherMsg = await cmd(w, w.user, 'badword من مستخدم تاني');
  assert(otherMsg.deleted, 'other users are still filtered');
  w.cleanup();
});

test('badwords: normal words containing a short bad word are not flagged, warned or timed out', async () => {
  const w = await newWorld();
  const slash = async (member, options) => {
    const i = w.interaction('chat', { commandName: 'badwords', member, user: member.user, options, channel: w.chat });
    await act(w, i);
    return i;
  };
  await slash(w.admin, { sub: 'add', word: 'كس' });
  const before = w.sentTo(w.chat.id).length;
  // "كساولي" starts with "كس" but is a longer word; must not trigger a delete/warn/timeout.
  const normal = await cmd(w, w.user2, 'كساولي');
  assert(!normal.deleted, 'longer word is not deleted');
  eq(w.sentTo(w.chat.id).length, before, 'no warning posted for a normal word');
  assert(!w.user2.calls.some((c) => c[0] === 'timeout'), 'no timeout for a normal word');
  // Real standalone word (including a common attached و prefix) is still filtered.
  const real = await cmd(w, w.user2, 'يا كس');
  assert(real.deleted, 'standalone word is deleted');
  const prefixed = await cmd(w, w.user, 'وكس');
  assert(prefixed.deleted, 'prefixed standalone word is deleted');
  w.cleanup();
});

test('/off badwords pauses the whole filter, /on badwords brings it back (admin only)', async () => {
  const w = await newWorld();
  const slash = async (name, member, options = {}) => {
    const i = w.interaction('chat', { commandName: name, member, user: member.user, options, channel: w.chat });
    await act(w, i);
    return i;
  };
  await slash('badwords', w.admin, { sub: 'add', word: 'badword' });

  // Not an admin: denied and the filter stays on.
  let i = await slash('off', w.user, { sub: 'badwords' });
  eq(i.last().content, "You don't have permission!");
  assert(w.app.settings.badwordsEnabled !== false, 'denied attempt leaves the filter on');
  assert((await cmd(w, w.user, 'badword قبل الإطفاء')).deleted, 'filter deletes messages before /off');

  i = await slash('off', w.admin, { sub: 'badwords' });
  assert(i.last().content.includes('Bad words filter off'), `off reply: ${i.last().content}`);
  eq(w.app.settings.badwordsEnabled, false);
  assert(!(await cmd(w, w.user, 'badword بعد الإطفاء')).deleted, 'nothing is deleted while the filter is off');
  // Words are kept, not wiped.
  i = await slash('badwords', w.admin, { sub: 'list' });
  assert(i.last().content.includes('badword'), 'the word list survives /off');

  i = await slash('off', w.admin, { sub: 'badwords' });
  assert(i.last().content.includes('already off'), 'a second /off says it is already off');

  i = await slash('on', w.admin, { sub: 'badwords' });
  assert(i.last().content.includes('Bad words filter on'), `on reply: ${i.last().content}`);
  eq(w.app.settings.badwordsEnabled, true);
  assert((await cmd(w, w.user, 'badword رجع تاني')).deleted, 'filter deletes again after /on');
  w.cleanup();
});

test('bost command: only real boosters, grants the role with the x2 explanation, repeat says already owned', async () => {
  const w = await newWorld();
  // Discord marks real boosters with premiumSince — the claim requires it.
  const fan = w.makeMember('100000000000000071', { name: 'NoBoost' });
  await cmd(w, fan, '.bost');
  assert(!fan.roles.cache.has(w.config.forum.boosterRoleId), 'a non-booster never gets the role');
  assert(
    w.lastSent(w.chat.id).payload.content.includes('Only server boosters'),
    `reason: ${w.lastSent(w.chat.id).payload.content}`,
  );
  w.user.premiumSince = new Date();
  w.user2.premiumSince = new Date();
  await cmd(w, w.user, '.bost');
  assert(w.user.roles.cache.has(w.config.forum.boosterRoleId), 'booster role granted');
  let sent = w.lastSent(w.chat.id).payload;
  assert(sent.content.includes(w.user.id), 'member mentioned');
  assert(sent.embeds[0].data.description.includes(`Here you go <@&${w.config.forum.boosterRoleId}>`), 'role presented');
  assert(/level faster/i.test(sent.embeds[0].data.description), 'x2 explained');

  // Alias form; second time the role is already owned.
  await cmd(w, w.user, '.boost');
  sent = w.lastSent(w.chat.id).payload;
  assert(/already hold/i.test(sent.embeds[0].data.description), 'already-owned wording on repeat');

  // Managed roles (the official Discord Server Booster role) can never be granted by a bot.
  const boosterRole = w.guild.roles.cache.get(w.config.forum.boosterRoleId);
  boosterRole.managed = true;
  await cmd(w, w.user2, '.bost');
  assert(!w.user2.roles.cache.has(w.config.forum.boosterRoleId), 'managed role is not granted');
  assert(w.lastSent(w.chat.id).payload.content.includes('managed by Discord'), 'managed explanation shown');

  // Role above the bot: clear hierarchy explanation instead of a raw API error.
  boosterRole.managed = false;
  boosterRole.position = 999;
  await cmd(w, w.user2, '.bost');
  assert(w.lastSent(w.chat.id).payload.content.includes('above my highest role'), 'hierarchy explanation shown');

  // Arabic alias works once the role is assignable again.
  boosterRole.managed = false;
  boosterRole.position = 25;
  await cmd(w, w.user2, '.بوست');
  assert(w.user2.roles.cache.has(w.config.forum.boosterRoleId), 'Arabic alias grants the role');
  w.cleanup();
});

test('warnings panel: the record card with Add/Reverse/Remove buttons for the requester only', async () => {
  const w = await newWorld();
  await cmd(w, w.admin, `وارن <@${w.user2.id}> first reason`);
  await cmd(w, w.admin, `وارن <@${w.user2.id}> second reason`);
  await cmd(w, w.admin, `ورنات <@${w.user2.id}>`);
  const panel = w.lastSent(w.chat.id);
  const cardJson = JSON.stringify(panel.payload.components.map((c) => (c.toJSON ? c.toJSON() : c)));
  assert(cardJson.includes('Warnings'), 'the card is titled Warnings');
  assert(cardJson.includes('first reason') && cardJson.includes('second reason'), 'both cases are on the card');
  assert(cardJson.includes('2 of 3'), 'the count sits on the ladder');
  assert(!cardJson.includes(`User ID:`), 'no raw id line on the card');
  const labels = panel.payload.components.at(-1).toJSON().components.map((c) => c.label);
  eq(labels, ['Add Warning', 'Reverse Warning', 'Remove Warning']);

  // A stranger pressing the panel gets an ephemeral refusal and nothing changes.
  const stranger = w.interaction('button', {
    customId: `warnpanel:reverse:${w.user2.id}:${w.admin.id}`,
    user: w.user.user,
    member: w.user,
    message: panel.message,
  });
  await act(w, stranger);
  eq(stranger.last().content, 'This panel belongs to someone else.');
  eq(w.store.getPath(`warnings.${w.guild.id}.${w.user2.id}`).length, 2);

  // Reverse removes the most recent warning only.
  const rev = w.interaction('button', {
    customId: `warnpanel:reverse:${w.user2.id}:${w.admin.id}`,
    user: w.admin.user,
    member: w.admin,
    message: panel.message,
  });
  await act(w, rev);
  eq(
    w.store.getPath(`warnings.${w.guild.id}.${w.user2.id}`).map((x) => x.reason),
    ['first reason'],
  );
  assert(JSON.stringify(rev.last().components.map((c) => (c.toJSON ? c.toJSON() : c))).includes('1 of 3'), 'panel refreshed to one warning');

  // Remove clears everything.
  const rm = w.interaction('button', {
    customId: `warnpanel:remove:${w.user2.id}:${w.admin.id}`,
    user: w.admin.user,
    member: w.admin,
    message: panel.message,
  });
  await act(w, rm);
  eq(w.store.getPath(`warnings.${w.guild.id}.${w.user2.id}`), []);
  assert(JSON.stringify(rm.last().components.map((c) => (c.toJSON ? c.toJSON() : c))).includes('0 of 3'));
  assert(JSON.stringify(rm.last().components.map((c) => (c.toJSON ? c.toJSON() : c))).includes('No warnings on record.'));

  // Add opens a modal; submitting adds the warning and refreshes the panel.
  const addBtn = w.interaction('button', {
    customId: `warnpanel:add:${w.user2.id}:${w.admin.id}`,
    user: w.admin.user,
    member: w.admin,
    message: panel.message,
  });
  await act(w, addBtn);
  eq(addBtn.last().type, 'modal');
  const modal = w.interaction('modal', {
    customId: `warnpanel:addmodal:${w.user2.id}:${w.admin.id}`,
    user: w.admin.user,
    member: w.admin,
    channel: w.chat,
    fields: { reason: 'third reason' },
  });
  await act(w, modal);
  eq(
    w.store.getPath(`warnings.${w.guild.id}.${w.user2.id}`).map((x) => x.reason),
    ['third reason'],
  );
  assert(JSON.stringify(modal.last().components.map((c) => (c.toJSON ? c.toJSON() : c))).includes('third reason'), 'panel refreshed after modal add');
  w.cleanup();
});

test('top command: the XP leaderboard, highest first, with the requester line', async () => {
  const w = await newWorld();
  const setRec = (uid, xp) => {
    const r = w.app.levels.user(w.guild.id, uid);
    r.xp = xp;
    w.app.levels.save(w.guild.id, uid, r);
  };
  const others = [...Array(6)].map((_, i) => `20000000000000000${i}`);
  // The board skips members who are no longer in the server, so these have to
  // be real members to be listed.
  others.forEach((id, i) => {
    w.makeMember(id, { name: `member${i}` });
    setRec(id, 6000 - i * 500);
  });
  setRec(w.user.id, 500);

  // Rank-room only: ignored silently in a normal channel.
  await cmd(w, w.user, '.top');
  assert(!w.lastSent(w.chat.id), 'top ignored outside the rank room');

  await cmd(w, w.user, '.top', { channel: w.ch('rankRoom') });
  const topPayload = w.lastSent(w.config.channels.rankRoom).payload;
  const card = topPayload.embeds[0].toJSON();
  eq(card.title, 'top chat XP');
  // The house style folds the rows into one quoted block, so check the order of
  // the names inside it: the highest XP member comes first.
  const board = JSON.stringify(card);
  const i0 = board.indexOf('member0');
  const i1 = board.indexOf('member1');
  assert(i0 !== -1 && i1 !== -1 && i0 < i1, `the leader is first: ${board.slice(0, 300)}`);
  assert(board.includes('6,000'), 'the leader carries their XP');
  const requesterName = w.user.displayName || w.user.user?.username || w.user.id;
  assert(card.fields.some((f) => f.value.includes(requesterName)), 'the requester is listed even outside the top five');
  assert(card.fields.every((f) => /level/i.test(f.value)), 'each line carries the level');
  w.cleanup();
});

test('top command: the level shown is the XP level, not a count of messages', async () => {
  const w = await newWorld();
  const id = '200000000000000099';
  w.makeMember(id, { name: 'legacy' });
  const rec = w.app.levels.user(w.guild.id, id);
  // A legacy record: thousands of messages counted, but almost no XP.
  rec.messages = 5000;
  rec.xp = 10;
  rec.level = 0;
  w.app.levels.save(w.guild.id, id, rec);

  await cmd(w, w.user, '.top', { channel: w.ch('rankRoom') });
  const card = w.lastSent(w.config.channels.rankRoom).payload.embeds[0].toJSON();
  const line = card.fields.map((f) => f.value).find((v) => /level/i.test(v));
  assert(line, 'the leaderboard has a line with a level');
  assert(/level 0/i.test(line), `the level comes from XP (0), not from 5000 messages: ${line}`);
  w.cleanup();
});

test('command results go out as the big mission-completed embed', async () => {
  const w = await newWorld();
  w.say(w.user, w.chat, 'one to delete');
  await cmd(w, w.mod, '.مسح 1');
  const p = w.lastSent(w.chat.id).payload;
  assert(!p.content, 'plain text reply replaced by the embed');
  const e = p.embeds[0].data;
  eq(e.color, 0x2b2d31, 'neutral result card color');
  eq(e.title, 'مسح');
  eq(e.description, 'Deleted 1 message(s).');
  assert(e.footer.text.includes('Glory') && e.footer.text.includes(w.mod.user.username), `footer: ${e.footer.text}`);
  // Failures stay short plain text (auto-deleted), not the success card.
  await cmd(w, w.mod, '.مسح 999');
  assert(/between 1 and 100/.test(w.lastSent(w.chat.id).payload.content), 'errors stay plain text');
  w.cleanup();
});

test('dm embeds: warn/timeout/kick with reasons and counts, ticket open/close notifications', async () => {
  const w = await newWorld();
  const lastEmbed = (member) => w.sentTo(`dm:${member.id}`).at(-1).payload.embeds?.[0]?.data;
  const lastDmJson = (member) => {
    const payload = w.sentTo(`dm:${member.id}`).at(-1).payload;
    return JSON.stringify((payload.components || []).map((c) => (c.toJSON ? c.toJSON() : c)));
  };

  // The warning DM is the record card: the reason in the moderator's own words,
  // the count on the ladder and the next step, with no sentence glued together.
  await cmd(w, w.admin, `وارن <@${w.user2.id}> spamming`);
  const warnDm = lastDmJson(w.user2);
  assert(warnDm.includes('Warning'), 'the warn card is titled');
  assert(warnDm.includes('spamming'), `warn reason on the card: ${warnDm.slice(0, 200)}`);
  assert(warnDm.includes('1 of 3'), `warn count on the card: ${warnDm.slice(0, 200)}`);
  assert(warnDm.includes('Timeout at warning 2'), 'the next step is named');

  await cmd(w, w.admin, `وارن <@${w.user2.id}> again`);
  const dmCards = w.sentTo(`dm:${w.user2.id}`).map((s) => JSON.stringify((s.payload.components || []).map((c) => (c.toJSON ? c.toJSON() : c))));
  // The second warning also hands out the automatic one-minute timeout, so the
  // warning DM is no longer the last one in the DM.
  assert(
    dmCards.some((text) => text.includes('2 of 3')),
    `second warning DM shows the count: ${dmCards.join(' | ').slice(0, 300)}`,
  );
  const dmEmbeds = w
    .sentTo(`dm:${w.user2.id}`)
    .map((sent) => sent.payload.embeds?.[0]?.data)
    .filter(Boolean);
  const autoTimeout = dmEmbeds.find((d) => /timeout/i.test(d.title) && /2/.test(d.description));
  assert(autoTimeout, 'the automatic timeout DM lands after warning #2');
  assert(/\*\*Duration:\*\* /.test(autoTimeout.description), `auto timeout duration: ${autoTimeout.description}`);

  await cmd(w, w.admin, `تايم <@${w.user2.id}> 10m flooding`);
  let e = lastEmbed(w.user2);
  assert(/timeout/i.test(e.title), `timeout title: ${e.title}`);
  assert(e.description.includes('**Reason:** flooding'), `timeout reason: ${e.description}`);
  // The automatic 1-minute timeout from warning #2 already counted once.
  assert(e.description.includes('**Timeouts:** 2'), `timeout count: ${e.description}`);
  await cmd(w, w.admin, `تايم <@${w.user2.id}> 5m back again`);
  assert(lastEmbed(w.user2).description.includes('**Timeouts:** 3'));

  await cmd(w, w.admin, `كيك <@${w.user2.id}> bye now`);
  e = lastEmbed(w.user2);
  assert(/kick/i.test(e.title), `kick title: ${e.title}`);
  assert(/was kicked in \*\*.+\*\*/.test(e.description), `kick body: ${e.description}`);
  assert(e.description.includes('**Reason:** bye now'), `kick reason: ${e.description}`);

  await ticketOpen(w, w.user, 'support');
  const ch = w.created[w.created.length - 1];
  e = lastEmbed(w.user);
  eq(e.title, 'Ticket #0001 Opened', `ticket open title: ${e.title}`);
  assert(!/<:\w+:\d+>|\d{17,20}/.test(JSON.stringify(e).replace(/<#[0-9]+>/g, '')), 'no raw ids in the ticket DM');
  assert(e.fields.some((f) => f.name === 'Opened'), `ticket opened body: ${e.description}`);
  // The panel and the DMs name the type in English now.
  assert(
    e.fields.some((f) => f.name === 'Type' && f.value.length > 0),
    `the DM names the ticket type in Arabic: ${JSON.stringify(e.fields)}`,
  );
  // The card has no close button: the command closes it.
  await cmd(w, w.admin, 'close', { channel: ch });
  e = lastEmbed(w.user);
  eq(e.title, 'Ticket #0001 Closed', `ticket closed title: ${e.title}`);
  assert(!hasEmoji(JSON.stringify(e)), 'ticket closed DM has no emojis');
  assert(
    e.fields.some((f) => f.name === 'Closed by' && f.value === `<@${w.admin.id}>`),
    `closed-by field: ${JSON.stringify(e.fields)}`,
  );
  assert(
    e.fields.some((f) => f.name === 'Open for'),
    'open-for field',
  );
  eq(e.footer.text, 'Thanks for reaching out');
  w.cleanup();
});

test('afk: gold set card, mid-message trigger, combined notices, welcome back clears (message or voice)', async () => {
  const w = await newWorld();
  const lastEmbed = () => w.sentTo(w.chat.id).at(-1).payload.embeds[0].data;

  const setMsg = await cmd(w, w.user2, 'afk chilling');
  eq(w.app.store.getPath(`afk.${w.guild.id}.${w.user2.id}`).reason, 'chilling');
  eq(lastEmbed().color, 0x2b2d31, 'neutral afk set card color');
  eq(lastEmbed().title, 'Away', `set card title: ${lastEmbed().title}`);
  assert(
    /is away/i.test(lastEmbed().description) && lastEmbed().description.includes('chilling'),
    `set card: ${lastEmbed().description}`,
  );

  await cmd(w, w.admin, `hey <@${w.user2.id}>`);
  let e = lastEmbed();
  assert(/is away/i.test(e.title) && e.description.includes('chilling'));
  assert(/mentioned once/i.test(e.description), `first notice: ${e.description}`);
  assert(/away for/i.test(e.description), `notice counts the afk time: ${e.description}`);

  await cmd(w, w.admin, `again <@${w.user2.id}>`);
  assert(/mentioned twice/i.test(lastEmbed().description));

  await cmd(w, w.admin, 'replying to you', { extra: { reference: setMsg } });
  assert(/mentioned 3 times/i.test(lastEmbed().description), 'reply counts as a mention');

  // One AFK session per person: re-issuing afk updates the reason but keeps count/queue.
  await cmd(w, w.user2, 'afk busy');
  const recAfterReset = w.app.store.getPath(`afk.${w.guild.id}.${w.user2.id}`);
  eq(recAfterReset.reason, 'busy');
  eq(recAfterReset.mentions, 3, 'mention count survives re-setting afk');
  eq(recAfterReset.queue.length, 3, 'queued messages survive re-setting afk');

  await cmd(w, w.user2, 'i am back');
  // The welcome-back is a Components V2 card: title, duration, then the missed
  // messages with their jump button.
  const backMsg = w.sentTo(w.chat.id).at(-1).payload;
  const backJson = JSON.stringify((backMsg.components || []).map((c) => c.toJSON()));
  assert(backMsg.flags & 32768, 'the welcome back is a V2 card');
  assert(backJson.includes('Welcome back'), 'welcome back title');
  assert(/Away for/i.test(backJson), `welcome back: ${backJson.slice(0, 200)}`);
  assert(/Messages while away/i.test(backJson), `missed messages counted: ${backJson.slice(0, 400)}`);
  assert(backJson.includes(`<#${w.chat.id}>`), 'channel shown for missed messages');
  assert(backJson.includes('hey'), 'first missed message snippet shown');
  assert(!w.app.store.getPath(`afk.${w.guild.id}.${w.user2.id}`), 'afk record cleared');

  const before = w.sentTo(w.chat.id).length;
  await cmd(w, w.admin, `ping <@${w.user2.id}>`);
  eq(w.sentTo(w.chat.id).length, before, 'no AFK notice after the member is back');

  // The dotted form works too, and re-setting starts a fresh record.
  await cmd(w, w.user2, '.afk gone');
  eq(w.app.store.getPath(`afk.${w.guild.id}.${w.user2.id}`).reason, 'gone');

  // afk anywhere in a normal message also sets it (reason = the rest of the text).
  await cmd(w, w.user2, 'انا afk شوية');
  eq(w.app.store.getPath(`afk.${w.guild.id}.${w.user2.id}`).reason, 'انا شوية');

  // Command text never triggers the mid-message scan.
  await cmd(w, w.admin, '.zzz afk');
  assert(!w.app.store.getPath(`afk.${w.guild.id}.${w.admin.id}`), 'command text never sets afk');

  // Several AFK members mentioned at once → ONE combined notice.
  await cmd(w, w.admin, 'afk two');
  const beforeCombo = w.sentTo(w.chat.id).length;
  await cmd(w, w.user, `hi <@${w.user2.id}> <@${w.admin.id}>`);
  eq(w.sentTo(w.chat.id).length, beforeCombo + 1, 'one combined notice for every afk member mentioned');
  const combo = lastEmbed();
  assert(/2 members away/i.test(combo.title), `combined title: ${combo.title}`);
  assert(
    combo.description.includes('شوية') && combo.description.includes('two'),
    `combined body: ${combo.description}`,
  );

  // Voice activity ends the session and posts the welcome-back where it was set.
  await afk.handleVoiceState(w.app, { member: w.admin, guild: w.guild }, { member: w.admin, guild: w.guild });
  assert(!w.app.store.getPath(`afk.${w.guild.id}.${w.admin.id}`), 'voice activity clears afk');
  const voiceBack = JSON.stringify(
    (w.sentTo(w.chat.id).at(-1).payload.components || []).map((c) => c.toJSON()),
  );
  assert(voiceBack.includes('Welcome back'), `voice welcome back: ${voiceBack.slice(0, 200)}`);
  w.cleanup();
});

test('tickets: Buy Bot has Close/Claim only; closed tickets can be reopened when kept', async () => {
  const w = await newWorld();
  w.app.config.tickets.deleteOnClose = false;
  await ticketOpen(w, w.user, 'buy_bot');
  const ch = w.created[0];
  assert(ch.createOpts.permissionOverwrites.some((o) => o.id === w.config.buyBotId));
  // No card components at all: the actions are commands.
  const cardRows = [];
  const walkBuy = (node) => {
    const j = node.toJSON ? node.toJSON() : node;
    if (j.type === 1) cardRows.push(j);
    (j.components || []).forEach(walkBuy);
  };
  w.lastSent(ch.id).payload.components.forEach(walkBuy);
  assert(cardRows.length === 1, 'the buy bot card carries its button row');
  assert(
    cardRows[0].components.some((c) => c.custom_id === 'ticket:close'),
    'the buy bot card can be closed from the card',
  );
  await cmd(w, w.admin, 'escalate', { channel: ch });
  assert(/Escalation is only for support tickets/i.test(lastText(w, ch)), 'escalation is support only');
  await cmd(w, w.user, 'close', { channel: ch });
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'closed');
  eq(ch.overwriteEdits.at(-1).perms, { SendMessages: false });
  await cmd(w, w.user, '.reopen', { channel: ch });
  eq(lastText(w, ch), "You don't have permission!");
  const m = await cmd(w, w.admin, '.reopen', { channel: ch });
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'open');
  assert(m.reactionsAdded.length === 1);
  const after = await ticketOpen(w, w.user, 'support');
  assert(/already have an open ticket/i.test(after.last().content), 'a second ticket is refused');
  // ready cleanup of records whose channels were deleted
  w.store.setPath('tickets.999999999999999999', { userId: 'x', status: 'open' });
  eq(w.app.tickets.cleanup(w.guild), 1);
  w.cleanup();
});

test('panels: .tct and .clr send + save; startup refreshes only and never duplicates', async () => {
  const w = await newWorld();
  const chan2 = w.makeChannel('600000000000000002', { name: 'second' });
  eq(await w.app.tickets.refreshPanel(), 'none');
  eq(await w.app.reactionRoles.refreshPanel(), 'none');
  eq(w.sent.length, 0, 'startup never sends a panel when none is saved');
  await cmd(w, w.admin, '.tct');
  const panel = w.lastSent(w.chat.id);
  eq(w.store.getPath('messages.ticketPanel'), panel.message.id);
  eq(w.store.getPath('messages.ticketPanelChannel'), w.chat.id);
  await cmd(w, w.admin, '.tct', { channel: chan2 });
  assert(!panel.message.deleted, 'the panel in the other channel is left alone');
  eq(w.store.getPath('messages.ticketPanelChannel'), chan2.id, 'the saved pointer follows the new panel');
  // A second .tct in the same channel edits the panel it just sent, never stacks.
  const sentBefore = w.sent.length;
  await cmd(w, w.admin, '.tct', { channel: chan2 });
  eq(w.sent.length, sentBefore, 'a re-run sends nothing new');
  const editedPanel = w.sent.find((x) => x.message.id === w.store.getPath('messages.ticketPanel'));
  assert(editedPanel && editedPanel.message.edits && editedPanel.message.edits.length >= 1, 'the panel is edited in place');
  await cmd(w, w.admin, '.clr');
  const colors = w.sent.find((s) => s.message.id === w.store.getPath('colorsPanel.messageId'));
  assert(colors, '.clr also sent the games and picture panels after the colors');
  eq(w.store.getPath('gamesPanel.channelId'), w.chat.id, '.clr sent the games panel here too');
  eq(w.store.getPath('picturePanel.channelId'), w.chat.id, '.clr sent the picture panel here too');
  eq(w.store.getPath('colorsPanel.messageId'), colors.message.id);
  eq(colors.payload.components.length, 6, 'V2 color panel: header + five rows');
  assert(
    colors.payload.allowedMentions.roles === undefined && colors.payload.allowedMentions.parse.length === 0,
    'the color panel must not ping its roles',
  );
  await cmd(w, w.admin, '.color', { channel: chan2 });
  assert(colors.message.deleted, 'previous color panel removed');
  await cmd(w, w.user, '.tct');
  assert(/permission/.test(lastText(w)));

  const before = w.sent.length;
  eq(await w.app.tickets.refreshPanel(), 'unchanged');
  const saved = w.lastSent(chan2.id).message;
  const ticketPanel = w.sent.filter((s) => s.channelId === chan2.id)[0].message;
  ticketPanel.components = [];
  const editsBefore = (ticketPanel.edits || []).length;
  eq(await w.app.tickets.refreshPanel(), 'updated');
  eq(ticketPanel.edits.length, editsBefore + 1, 'the refresh edits the panel in place');
  eq(await w.app.reactionRoles.refreshPanel(), 'updated');
  eq(w.sent.length, before, 'no new panel on startup');
  ticketPanel.delete();
  eq(await w.app.tickets.refreshPanel(), 'missing');
  eq(w.sent.length, before);
  void saved;
  w.cleanup();
});

test('reaction roles: one color per member, independent role ops, ignores bots/other messages, works after channel move', async () => {
  const w = await newWorld();
  const chan2 = w.makeChannel('600000000000000002', { name: 'moved' });
  await cmd(w, w.admin, '.clr');
  await cmd(w, w.admin, '.clr', { channel: chan2 });
  const panel = w.sent.find((s) => s.message.id === w.store.getPath('colorsPanel.messageId'))?.message;
  assert(panel, 'color panel is the saved message in the new channel');
  const [r1, r2, r3, r4] = Object.keys(w.config.reactionRoles);
  const emoji = (role) => w.config.reactionRoles[role];
  const react = (role, user) => ({ emoji: { id: emoji(role) }, message: panel, partial: false, user });
  w.user2.roles.cache.set(r1, w.guild.roles.cache.get(r1));
  w.user2.roles.cache.set(r2, w.guild.roles.cache.get(r2));
  w.roleFail.add(`remove:${r1}`);
  const res = await w.app.reactionRoles.onAdd(react(r3, w.user2.user), w.user2.user);
  assert(res.granted && w.user2.roles.cache.has(r3), 'chosen role granted first');
  assert(res.removed.includes(r2) && !res.removed.includes(r1), 'a failing removal does not stop the others');
  assert(w.user2.roles.cache.has(r1) && !w.user2.roles.cache.has(r2));
  assert(
    !panel.removedReactions || panel.removedReactions.some(([e]) => e === emoji(r1)),
    'other reactions cleaned when present',
  );
  eq(await w.app.reactionRoles.onAdd(react(r4, { id: 'b', bot: true }), { id: 'b', bot: true }), null);
  const other = w.say(w.user, chan2, 'not the panel');
  eq(await w.app.reactionRoles.onAdd({ emoji: { id: emoji(r4) }, message: other, partial: false }, w.user2.user), null);
  w.roleFail.clear();
  w.roleFail.add(r4);
  const failed = await w.app.reactionRoles.onAdd(react(r4, w.user2.user), w.user2.user);
  eq(failed.granted, false);
  assert(failed.removed.includes(r3) === true, 'removal still attempted after a failed grant');
  w.roleFail.clear();
  const rm = await w.app.reactionRoles.onRemove(react(r1, w.user2.user), w.user2.user);
  eq(rm, null, 'member does not hold that role');
  w.user2.roles.cache.set(r2, w.guild.roles.cache.get(r2));
  const rm2 = await w.app.reactionRoles.onRemove(react(r2, w.user2.user), w.user2.user);
  eq(rm2.removed, true);
  w.cleanup();
});

test('games panel: publish, list/add/remove/emoji edits, pill buttons toggle roles', async () => {
  const w = await newWorld();
  // Publishing is admin-only.
  await cmd(w, w.user, '.games');
  assert(/permission/.test(lastText(w)), 'non-admins cannot publish');
  await cmd(w, w.admin, '.games');
  const panel = w.lastSent(w.chat.id);
  eq(w.store.getPath('gamesPanel.messageId'), panel.message.id);
  eq(w.store.getPath('gamesPanel.channelId'), w.chat.id);
  const uniqueRoleIds = new Set(w.app.gamesPanel.entries.map((e) => e.roleId));
  eq(panel.payload.components.length, 1 + uniqueRoleIds.size, 'header + one row per game role (like colors)');
  const gameJson = panel.payload.components[0].toJSON();
  assert(String(gameJson.components?.[0]?.content || '').includes('Games'), 'games panel header present');
  const gameRows = panel.payload.components.slice(1).map((c) => c.toJSON());
  eq(gameRows.length, uniqueRoleIds.size, 'one row per unique role');
  const panelJsonStr = JSON.stringify(panel.payload.components.map((c) => c.toJSON()));
  const pillIds = [...panelJsonStr.matchAll(/"custom_id":"(games:toggle:[^"]+)"/g)].map((m) => m[1]);
  eq(pillIds.length, uniqueRoleIds.size, 'one count pill per unique role');
  eq(new Set(pillIds).size, pillIds.length, 'no duplicated button custom ids');
  // Owner request: no role pings from the games panel either.
  eq(panel.payload.allowedMentions, { parse: [] }, 'the games panel must not ping its roles');
  eq(w.app.gamesPanel.entries.length, 10, 'seeded from config once');

  // list / add / remove / emoji edits (all admin-only).
  await cmd(w, w.admin, '.games list');
  assert(lastText(w).includes('1563602392958898236'), `list: ${lastText(w)}`);
  await cmd(w, w.admin, `.games add <@&700000000000000004> ${w.config.emojis.check}`);
  eq(w.app.gamesPanel.entries.length, 11, 'the seeded ten plus the added one');
  assert(lastText(w).includes('Added'), `add: ${lastText(w)}`);
  eq(panel.message.edits.length, 1, 'the live panel re-rendered after the edit');
  await cmd(w, w.admin, `.games add <@&700000000000000004> ${w.config.emojis.check}`);
  assert(/already/.test(lastText(w)), 'duplicate add refused');
  await cmd(w, w.admin, '.games remove <@&700000000000000004>');
  eq(w.app.gamesPanel.entries.length, 10, 'back to the seeded ten');
  assert(lastText(w).includes('Removed'), `remove: ${lastText(w)}`);
  await cmd(w, w.admin, `.games emoji <@&1563602392958898236> ${w.config.emojis.marker}`);
  eq(w.app.gamesPanel.entries[0].emojiId, w.config.emojis.marker);
  assert(lastText(w).includes('updated'), `emoji: ${lastText(w)}`);
  await cmd(w, w.user, '.games list');
  assert(/permission/.test(lastText(w)), 'edits are admin-only too');

  // The pill button toggles the role and bumps its count.
  const gameRole = w.app.gamesPanel.entries[0].roleId;
  let i = w.interaction('button', {
    customId: `games:toggle:${gameRole}`,
    user: w.user.user,
    member: w.user,
    channel: w.chat,
  });
  await act(w, i);
  assert(w.user.roles.cache.has(gameRole), 'button grants the game role');
  eq(i.responses[0].type, 'deferUpdate', 'acknowledged first (the 3-second window)');
  eq(i.responses[1].type, 'edit', 'panel re-rendered in place');
  const refreshedJson = JSON.stringify(i.responses[1].components.map((c) => c.toJSON()));
  const refreshedMatch =
    refreshedJson.match(new RegExp(`"custom_id":"games:toggle:${gameRole}"[\\s\\S]*?"label":"(\\d+)"`)) ||
    refreshedJson.match(new RegExp(`"label":"(\\d+)"[\\s\\S]*?"custom_id":"games:toggle:${gameRole}"`));
  eq(refreshedMatch ? refreshedMatch[1] : null, '1', 'count pill bumped to 1');
  assert(
    i.responses.some((r) => r.type === 'followUp' && r.content.includes('Added')),
    'ephemeral confirmation',
  );
  // Game roles are independent — a second one does not drop the first.
  const gameRole2 = w.app.gamesPanel.entries[1].roleId;
  i = w.interaction('button', {
    customId: `games:toggle:${gameRole2}`,
    user: w.user.user,
    member: w.user,
    channel: w.chat,
  });
  await act(w, i);
  assert(w.user.roles.cache.has(gameRole) && w.user.roles.cache.has(gameRole2), 'game roles stack');
  // Press again -> removed.
  i = w.interaction('button', {
    customId: `games:toggle:${gameRole}`,
    user: w.user.user,
    member: w.user,
    channel: w.chat,
  });
  await act(w, i);
  assert(!w.user.roles.cache.has(gameRole), 'second press removes it');

  // Color pills keep the one-color-at-a-time rule.
  await cmd(w, w.admin, '.clr');
  const [c1, c2] = Object.keys(w.config.reactionRoles);
  i = w.interaction('button', { customId: `color:toggle:${c1}`, user: w.user2.user, member: w.user2, channel: w.chat });
  await act(w, i);
  assert(w.user2.roles.cache.has(c1), 'color pill grants');
  i = w.interaction('button', { customId: `color:toggle:${c2}`, user: w.user2.user, member: w.user2, channel: w.chat });
  await act(w, i);
  assert(w.user2.roles.cache.has(c2) && !w.user2.roles.cache.has(c1), 'the previous color was swapped out');

  // A deleted panel message (10008) must not swallow the confirmation: the
  // role still toggles, the user still gets told, and a fresh panel is posted.
  const stale = w.lastSent(w.chat.id).message;
  const j = w.interaction('button', {
    customId: `color:toggle:${c1}`,
    user: w.user2.user,
    member: w.user2,
    channel: w.chat,
    message: stale,
  });
  j.editReply = async () => {
    const e = new Error('Unknown Message');
    e.code = 10008;
    throw e;
  };
  await act(w, j);
  assert(w.user2.roles.cache.has(c1), 'stale panel: the role still toggles');
  assert(
    j.responses.some((r) => r.type === 'followUp' && String(r.content).includes('Added')),
    'stale panel: the confirmation still reaches the user',
  );
  eq(
    w.store.getPath('colorsPanel.messageId'),
    w.lastSent(w.chat.id).message.id,
    'stale panel: a fresh panel was reposted and remembered',
  );

  // Re-publishing moves the panel and deletes the old one.
  const chan2 = w.makeChannel('600000000000000003', { name: 'games2' });
  await cmd(w, w.admin, '.games', { channel: chan2 });
  assert(panel.message.deleted, 'previous games panel removed');
  eq(w.store.getPath('gamesPanel.channelId'), chan2.id);
  w.cleanup();
});

test('games panel: fresh seed only; config changes and legacy stores never overwrite runtime/user edits', async () => {
  const w = await newWorld();
  const bdir = path.join(w.dir, 'backups');
  const backups = () =>
    fs.existsSync(bdir) ? fs.readdirSync(bdir).filter((f) => f.includes('pre-games-seed-sync')) : [];
  eq(w.app.gamesPanel.entries.length, 10, 'fresh store seeds the ten configured pairs');
  assert(w.store.getPath('gamesPanel.seededFrom'), 'seed fingerprint recorded');
  eq(w.app.gamesPanel.migration.changed, false, 'no migration on a fresh seed');
  eq(backups().length, 0, 'no backup on a fresh seed');

  // A legacy store (old entries, no fingerprint) is preserved as user data.
  const legacyEntries = [
    { roleId: '1563602392958898236', emojiId: '1580708558012420176' },
    { roleId: '1580706760900091984', emojiId: '1580708959223025796' },
    { roleId: '1580706703614279901', emojiId: '1580708365829410927' },
  ];
  w.store.setPath('gamesPanel.entries', legacyEntries);
  w.store.setPath('gamesPanel.seededFrom', null);
  w.store.flush();
  const migrated = new GamesPanel(w.app);
  eq(migrated.migration.changed, false, 'legacy entries are not overwritten');
  eq(migrated.migration.preserved, true, 'legacy entries preserved');
  eq(migrated.entries.length, 3, 'legacy/runtime entries kept');
  eq(migrated.entries[0].emojiId, '1580708558012420176', 'stored entry kept');
  assert(w.store.getPath('gamesPanel.seededFrom'), 'fingerprint recorded after preserving legacy entries');
  eq(backups().length, 0, 'no destructive backup because nothing was overwritten');
  const again = new GamesPanel(w.app);
  eq(again.migration.changed, false, 'second run is a no-op');
  eq(again.migration.preserved, false);

  // Runtime .games edits survive a restart while the config is unchanged.
  await cmd(w, w.admin, `.games emoji <@&1563602392958898236> ${w.config.emojis.marker}`);
  new GamesPanel(w.app);
  eq(w.store.getPath('gamesPanel.entries')[0].emojiId, w.config.emojis.marker, 'runtime edit kept across restart');

  // Editing config.json's games list must NOT overwrite stored/runtime edits.
  w.config.games.roles = [{ roleId: '111111111111111111', emojiId: '222222222222222222' }];
  const resynced = new GamesPanel(w.app);
  eq(resynced.migration.changed, false, 'config change does not overwrite stored entries');
  eq(resynced.migration.preserved, true, 'stored entries preserved on config change');
  eq(resynced.entries.length, 3, 'stored entries kept after config change');
  eq(resynced.entries[0].emojiId, w.config.emojis.marker, 'runtime edit still present after config change');
  assert(w.store.getPath('gamesPanel.seededFrom'), 'new config fingerprint recorded');
  w.cleanup();
});

test('tempVoice: clearTimers cancels every scheduled expiry timer', async () => {
  const w = await newWorld();
  const tv = w.app.tempVoice;
  tv.scheduleExpiry({
    channelId: '900000000000000010',
    guildId: w.guild.id,
    ownerId: w.user.id,
    expiresAt: Date.now() + 60000,
  });
  tv.scheduleExpiry({
    channelId: '900000000000000011',
    guildId: w.guild.id,
    ownerId: w.user.id,
    expiresAt: Date.now() + 60000,
  });
  eq(tv.timers.size, 2);
  tv.clearTimers();
  eq(tv.timers.size, 0, 'all expiry timers cleared');
  w.cleanup();
});

test('color panel: .color sweeps the duplicate panels the old repost bug left behind', async () => {
  const w = await newWorld();
  w.register();
  await cmd(w, w.admin, '.color', { channel: w.chat }); // .color posts color + games + picture
  // Two stray color copies posted by the old toggle-error path, plus a panel
  // kind .color does not re-publish (tickets) that must never be touched.
  const strays = [];
  for (let n = 0; n < 2; n += 1) {
    strays.push(
      await w.chat.send({
        components: [
          { type: 1, components: [{ type: 2, label: 'PILL', style: 1, customId: 'color:toggle:1563110033372356754' }] },
        ],
      }),
    );
  }
  const otherPanel = await w.chat.send({
    components: [{ type: 1, components: [{ type: 2, label: 'T', style: 1, customId: 'ticket:select' }] }],
  });
  await cmd(w, w.admin, '.color', { channel: w.chat });
  assert(
    strays.every((m) => m.deleted),
    'both stray color panels were swept',
  );
  assert(!otherPanel.deleted, 'other panel kinds are never touched');
  const remaining = [...w.chat.messageStore.values()].filter(
    (m) => !m.deleted && JSON.stringify(m.components || '').includes('color:toggle:'),
  );
  eq(remaining.length, 1, 'exactly one color panel remains in the channel');
  w.cleanup();
});

test('daily partner: opening once a day, links queue with positions, same link deduped; member leave logged by name', async () => {
  const w = await newWorld();
  w.register();
  const room = w.ch('dailyPartner');
  assert(room, 'daily partner room exists in config');
  const sentRoom = () => w.sentTo(room.id).map((s) => s.payload);
  const { dayKey } = require('../src/systems/dailyPartner');

  await cmd(w, w.user2, 'يلا https://discord.gg/abc123', { channel: room });
  assert(
    sentRoom().some((p) => String(p.content || '').includes('A new day opens')),
    'daily opening posted',
  );
  assert(
    sentRoom().some(
      (p) => String(p.content || '').includes('Today partner queue') && p.content.includes('discord.gg/abc123'),
    ),
    'queue post with the first link',
  );
  assert(
    sentRoom().some((p) => String(p.content || '').includes('you are number **1**')),
    'first link gets position 1',
  );
  eq(
    w.sentTo(room.id).filter((s) => String(s.payload.content || '').includes('A new day opens')).length,
    1,
    'opening posted exactly once',
  );

  await cmd(w, w.user, 'discord.com/invite/xyz789', { channel: room });
  const rec = w.store.getPath(`dailyPartner.${dayKey()}`);
  eq(rec.entries.length, 2, 'second link queued');
  eq(rec.entries[0].userId, w.user2.id, 'the first link of the day is partner #1');
  assert(
    sentRoom().some((p) => String(p.content || '').includes('you are number **2**')),
    'second link gets position 2',
  );

  await cmd(w, w.admin, 'https://discord.gg/ABC123', { channel: room });
  eq(w.store.getPath(`dailyPartner.${dayKey()}`).entries.length, 2, 'the same link (any case) is deduped same day');
  assert(
    sentRoom().some((p) => String(p.content || '').includes('already in today queue')),
    'duplicate link is answered',
  );

  await cmd(w, w.user, 'https://discord.gg/nope99');
  eq(w.store.getPath(`dailyPartner.${dayKey()}`).entries.length, 2, 'links outside the partner room are ignored');

  // Any member leaving the server gets their name posted in the leave room.
  const leaver = w.makeMember('100000000000000099', { name: 'LeavingLarry' });
  const logRoom = w.ch('leaveLog');
  assert(logRoom, 'leave log room exists in config');
  w.client.emit('guildMemberRemove', leaver);
  await w.sleep(150);
  assert(
    w.sentTo(logRoom.id).some((s) => String(s.payload.content || '').includes('LeavingLarry')),
    'leaver name posted in the leave room',
  );
  w.cleanup();
});

test('voice-only worker mode: registers only ready+voiceStateUpdate, joins target channel, no panels/slash/commands', async () => {
  const w = await newWorld();
  w.app.config.voice.retryMs = 20;
  w.app.voiceOnly = true;
  w.app.voiceOnlyChannelId = w.config.channels.voice247;
  eq(w.register(), 2, 'voice-only registers ready + voiceStateUpdate only');
  assert(await ready.execute(w.app));
  eq(await ready.execute(w.app), false, 'duplicate ready ignored');
  eq(w.voiceLib.joinCalls.length, 1, 'joins the target voice channel');
  eq(w.voiceLib.joinCalls[0].channelId, w.config.channels.voice247);
  eq(w.sent.length, 0, 'no panels/messages in voice-only mode');
  eq(w.slashDefs, undefined, 'no slash registration in voice-only mode');
  // self-kick triggers rejoin hook
  w.voiceLib.getVoiceConnection(w.guild.id).destroy();
  w.client.emit(
    'voiceStateUpdate',
    { channelId: w.config.channels.voice247, id: w.client.user.id },
    { channelId: null, id: w.client.user.id },
  );
  await w.sleep(120);
  assert(w.voiceLib.joinCalls.length >= 2, 'self-kick rejoin scheduled');
  w.cleanup();
});

test('voice 24/7: default join, selfMute/selfDeaf, unlock, watchdog, destroyed retry, final failure, leavevc', async () => {
  const w = await newWorld();
  w.app.config.voice.retryMs = 20;
  const lib = w.voiceLib;
  const vc = w.voiceChannel;
  vc.permissionOverwrites.cache.set(w.guild.id, { id: w.guild.id, deny: { has: (p) => p === 'Connect' } });
  w.app.voice.seedDefault();
  eq(w.app.settings.voiceChannel, w.config.channels.voice247);
  eq(await w.app.voice.join(w.app.settings.voiceChannel), true);
  eq(
    [lib.joinCalls[0].selfMute, lib.joinCalls[0].selfDeaf, lib.joinCalls[0].channelId],
    [true, true, w.config.channels.voice247],
  );
  assert(!vc.overwriteEdits.some((e) => e.id === w.guild.id), 'the bot never edits the @everyone overwrite (M6)');
  eq(await w.app.voice.join(w.config.channels.voice247), true);
  eq(lib.joinCalls.length, 1, 'already connected: no reconnect');
  lib.getVoiceConnection(w.guild.id).state = { status: 'disconnected' };
  await w.app.voice.tick();
  eq(lib.joinCalls.length, 2, 'watchdog rejoins');
  lib.getVoiceConnection(w.guild.id).destroy();
  await w.sleep(90);
  assert(lib.joinCalls.length >= 3, 'retry after Destroyed');
  assert(w.app.voice.startWatchdog() === true && w.app.voice.startWatchdog() === false, 'single watchdog');
  const calls = lib.joinCalls.length;
  await cmd(w, w.admin, '.leavevc');
  eq(w.app.settings.voiceChannel, null);
  await w.sleep(90);
  eq(lib.joinCalls.length, calls, 'no retry after leavevc');
  assert(!lib.getVoiceConnection(w.guild.id));
  await cmd(w, w.admin, `.joinvc <#${vc.id}>`);
  eq(w.app.settings.voiceChannel, vc.id);
  lib.failEnter = true;
  lib.getVoiceConnection(w.guild.id).destroy();
  w.app.voice.stop();
  eq(await w.app.voice.join(vc.id), false);
  eq(w.app.settings.voiceChannel, vc.id, 'a transient failure keeps the saved channel so the watchdog can retry (M5)');
  eq(await w.app.voice.join('1599999999999999999'), false, 'a channel that does not exist fails');
  eq(w.app.settings.voiceChannel, null, 'only a channel that is really gone clears the setting');
  w.cleanup();
});

test('.tst creates tst1..tst20 voice test channels, skips existing ones, admin only', async () => {
  const w = await newWorld();
  const tstVoice = () =>
    [...w.guild.channels.cache.values()].filter(
      (ch) => /^tst\d+$/.test(ch.name) && (ch.type === 2 || ch.isVoiceBased?.() || ch.createOpts?.type === 2),
    );
  w.makeChannel('160000000000000001', { name: 'tst1', voice: true }); // already there
  await cmd(w, w.user, '.tst');
  eq(lastText(w), "You don't have permission!");
  eq(tstVoice().length, 1, 'non-admins cannot create test channels');
  const voiceCat = w.makeChannel('1600000000000000099', { name: 'voice-cat' });
  voiceCat.type = 4;
  w.config.channels.tempVoicePanel = voiceCat.id;
  await cmd(w, w.admin, '.tst');
  eq(tstVoice().length, 20, 'tst1..tst20 all exist after one run');
  eq(
    (w.created || []).filter((ch) => ch.createOpts?.type === 2).length,
    19,
    'only the 19 missing voice channels were created',
  );
  assert(
    (w.created || []).filter((ch) => ch.createOpts?.type === 2).every((ch) => ch.createOpts.parent === voiceCat.id),
    'test rooms are created inside the panel category',
  );
  assert(lastText(w).includes('created 19'), 'reply reports how many were created');
  await cmd(w, w.admin, '.tst');
  eq(tstVoice().length, 20, 'a second run creates no duplicates');
  await cmd(w, w.admin, '.tst 99');
  assert(/between 1 and 50/.test(lastText(w)), 'count is capped');
  w.cleanup();
});

test('.tstdel deletes the tst voice channels, admin only, and never touches other rooms', async () => {
  const w = await newWorld();
  const tstVoice = () =>
    [...w.guild.channels.cache.values()].filter(
      (ch) => /^tst\d+$/.test(ch.name) && (ch.type === 2 || ch.isVoiceBased?.() || ch.createOpts?.type === 2),
    );
  const voiceCat = w.makeChannel('1600000000000000097', { name: 'voice-cat' });
  voiceCat.type = 4;
  w.config.channels.tempVoicePanel = voiceCat.id;
  await cmd(w, w.admin, '.tst 5');
  eq(tstVoice().length, 5, 'five test rooms created');
  // Rooms that only look similar are left alone: wrong separator and a
  // text room that happens to be called tst1.
  const decoy = w.makeChannel('1600000000000000096', { name: 'tst-party', voice: true });
  const textOne = w.makeChannel('1600000000000000095', { name: 'tst1' });

  await cmd(w, w.user, '.tstdel');
  eq(lastText(w), "You don't have permission!");
  eq(tstVoice().length, 5, 'non-admins cannot delete test channels');

  await cmd(w, w.admin, '.tstdel');
  eq(tstVoice().length, 0, 'every test voice room is gone');
  assert(!(w.channelsDeleted || []).includes(decoy.id), 'a room merely named tst-party survives');
  assert((w.channelsDeleted || []).length === 5, 'exactly the five tst rooms were deleted');
  assert(lastText(w).includes('Deleted **5**'), 'reply reports how many were removed');
  eq(w.lastSent(w.chat.id).payload.embeds[0].data.color, 0x2b2d31, 'a successful delete gets the neutral embed');
  eq(w.lastSent(w.chat.id).payload.embeds[0].data.title, 'tstdel', 'neutral command title');
  assert(w.guild.channels.cache.has(textOne.id), 'the text room called tst1 is never deleted');

  await cmd(w, w.admin, '.tstdel');
  assert(/No test voice channels/.test(lastText(w)), 'running it again is a friendly no-op');
  w.cleanup();
});

test('slash: coins, staff, level add, emoji, shop, vc with permissions', async () => {
  const w = await newWorld();
  const defs = definitions();
  // /warn, /gif, /pic and /games were added on owner request.
  eq(
    defs.map((d) => d.name),
    [
      'vc',
      'add',
      'avatar',
      'username',
      'nickname',
      'ser',
      'level',
      'emoji',
      'shop',
      'badwords',
      'warn',
      'bost',
      'off',
      'on',
      'all',
      'xp',
      'lvl',
      'logs',
      'rec',
      'rc',
      'rst',
      'protection',
      'gif',
      'pic',
      'games',
      'coins',
      'staff',
      'currency-merge',
      'verify',
      'honeypot',
      'antiraid',
      'beast',
      'automod',
      'antilink',
      'trust',
      'security',
      'license',
      'brand',
      'reactionroles',
      'customize',
      'commands',
      'autoresponder',
    ],
  );
  const byName = (name) => defs.find((d) => d.name === name);
  eq(
    byName('xp').options.map((o) => o.name),
    ['speed', 'text_xp', 'voice_xp', 'cooldown'],
    '/xp options',
  );
  eq(
    byName('lvl').options.map((o) => o.name),
    ['add', 'edit', 'remove', 'list'],
    '/lvl subcommands',
  );
  eq(
    byName('add').options.map((o) => o.name),
    ['coins', 'staff'],
    '/add subcommands',
  );
  eq(
    byName('emoji').options.map((o) => o.name),
    ['add', 'remove', 'reset', 'list'],
    '/emoji subcommands',
  );
  eq(
    byName('shop').options.map((o) => o.name),
    ['browse', 'inventory', 'open', 'list', 'add', 'edit', 'restock', 'remove', 'price', 'change', 'refund', 'restore'],
    '/shop subcommands, including the catalogue and refund/restore paths',
  );
  const slash = async (name, member, options) => {
    const i = w.interaction('chat', { commandName: name, member, user: member.user, options, channel: w.chat });
    await act(w, i);
    return i;
  };
  const g = w.guild.id;
  let i = await slash('add', w.user, { sub: 'coins', user: w.user2.user, amount: 10, action: 'add' });
  eq(i.last().content, "You don't have permission!");
  await slash('add', w.admin, { sub: 'coins', user: w.user2.user, amount: 50, action: 'add' });
  eq(w.app.coins.balance(g, w.user2.id), 50);
  await slash('add', w.admin, { sub: 'coins', user: w.user2.user, amount: 80, action: 'remove' });
  eq(w.app.coins.balance(g, w.user2.id), 0);
  const lm = w.makeMember('100000000000000040', { name: 'Lm', roleIds: [w.config.roles.levelManager] });
  await slash('add', lm, { sub: 'coins', user: w.user2.user, amount: 5, action: 'add' });
  eq(w.app.coins.balance(g, w.user2.id), 5);

  i = await slash('add', w.admin, { sub: 'staff', role: { id: '700000000000000004' } });
  eq(i.last().content, "You don't have permission!");
  await slash('add', lm, { sub: 'staff', role: { id: '700000000000000004' } });
  eq(w.app.settings.roleManagers, ['700000000000000004']);
  const ownerLike = w.makeMember(w.guild.ownerId, { name: 'Owner' });
  await slash('add', ownerLike, { sub: 'staff', role: { id: '700000000000000003' } });
  eq(w.app.settings.roleManagers.length, 2);

  await slash('level', w.admin, { sub: 'add', user: w.user2.user, amount: 5 });
  const rec = w.app.levels.user(g, w.user2.id);
  eq([rec.level, rec.xp], [5, w.app.levels.math.xpForLevel(5)]);
  assert(w.user2.roles.cache.has(w.config.levelSystem.levelRoles['1']));
  eq(w.app.coins.balance(g, w.user2.id), 5 + 500);
  await slash('level', w.user, { sub: 'add', user: w.user2.user, amount: 5 });
  eq(w.app.levels.user(g, w.user2.id).level, 5);

  w.stickerIds = new Set(['777777777777777777']);
  await slash('emoji', w.admin, { sub: 'add', word: 'gm', emoji: '🔥' });
  await slash('emoji', w.admin, { sub: 'add', word: 'gm', emoji: '<:abc:123456789012345678>' });
  await slash('emoji', w.admin, { sub: 'add', word: 'st', emoji: '777777777777777777' });
  eq(w.store.getPath('autoEmoji').length, 3);
  i = await slash('emoji', w.admin, { sub: 'list' });
  assert(i.last().embeds[0].data.description.includes('gm'));
  await slash('emoji', w.admin, { sub: 'remove', word: 'gm', emoji: '🔥' });
  eq(w.store.getPath('autoEmoji').length, 2);
  await slash('emoji', w.admin, { sub: 'reset' });
  eq(w.store.getPath('autoEmoji'), []);
  i = await slash('emoji', w.user, { sub: 'list' });
  eq(i.last().content, "You don't have permission!");

  await slash('shop', w.admin, { sub: 'add', role: { id: '900000000000000088' }, price: 100 });
  assert(w.app.shop.find('900000000000000088'));
  // A gif attachment is remembered as a link only (never downloaded).
  await slash('shop', w.admin, {
    sub: 'add',
    role: { id: '900000000000000099' },
    price: 10,
    image: { url: 'https://cdn.example.com/x.gif', name: 'x.gif', contentType: 'image/gif' },
  });
  eq(w.app.shop.find('900000000000000099').media, { kind: 'url', url: 'https://cdn.example.com/x.gif' });
  await slash('shop', w.admin, { sub: 'remove', role: { id: '900000000000000099' } });
  await slash('shop', w.admin, { sub: 'price', role: { id: '900000000000000088' }, price: 150 });
  eq(w.app.shop.find('900000000000000088').price, 150);
  // /shop change updates price and image/gif together without removing the item.
  await slash('shop', w.admin, {
    sub: 'change',
    role: { id: '900000000000000088' },
    price: 175,
    image: { url: 'https://cdn.example.com/new.gif', name: 'new.gif', contentType: 'image/gif' },
  });
  eq(w.app.shop.find('900000000000000088').price, 175);
  eq(w.app.shop.find('900000000000000088').media, { kind: 'url', url: 'https://cdn.example.com/new.gif' });
  i = await slash('shop', w.admin, { sub: 'change', role: { id: '900000000000000088' } });
  assert(/Give a new price/.test(i.last().content), 'change with nothing to change is rejected');
  await slash('shop', w.admin, { sub: 'remove', role: { id: '900000000000000088' } });
  assert(!w.app.shop.find('900000000000000088'));
  await slash('shop', w.admin, { sub: 'open' });
  const panel = w.lastSent(w.chat.id);
  eq(w.store.getPath('messages.shopPanel'), panel.message.id);
  i = await slash('shop', w.user, { sub: 'open' });
  eq(i.last().content, "You don't have permission!");
  i = await slash('shop', w.user, { sub: 'list' });
  assert(i.last().content.includes('1. **Shop 1** — **5000**'), i.last().content);
  assert(i.last().content.includes('`1566541164138594324`'), 'the list names the role id');

  const open = w.interaction('button', {
    customId: 'shop:open',
    user: w.user.user,
    member: w.user,
    message: panel.message,
  });
  await act(w, open);
  eq(open.last().flags, 64);
  // The panel opens the first section as text: one line per item with its price,
  // then the item picker into the per-item page.
  const sectionJson = JSON.stringify(open.last().components[0].toJSON());
  assert(/## .*roles/.test(sectionJson), 'the panel opens the first section');
  assert(
    sectionJson.includes('**Shop 1**') && sectionJson.includes('5,000 coins'),
    'the section lists the cheapest item with its price',
  );
  assert(!open.last().files || !open.last().files.length, 'the section card carries no image');
  const picker = open
    .last()
    .components[0].toJSON()
    .components.find((c) => c.type === 1);
  const pickMenu = (picker.components || []).find((c) => c.custom_id === 'shop:pick');
  eq(pickMenu && pickMenu.custom_id, 'shop:pick', 'the section carries the item picker');
  const pick = w.interaction('select', {
    customId: 'shop:pick',
    user: w.user.user,
    member: w.user,
    values: ['1566541164138594324'],
    message: panel.message,
  });
  await act(w, pick);
  const itemIds = [];
  const collectIds = (node) => {
    if (node.custom_id) itemIds.push(node.custom_id);
    (node.components || []).forEach(collectIds);
  };
  pick
    .last()
    .components.map((c) => c.toJSON())
    .forEach(collectIds);
  assert(itemIds.includes('shop:buy:1566541164138594324'), 'the item page carries its buy button');
  assert(itemIds.includes('shop:back:roles'), 'the item page goes back to its section');
  const buyBtn = { custom_id: 'shop:buy:1566541164138594324' };
  w.app.coins.add(g, w.user.id, 5000);
  const buy = w.interaction('button', {
    customId: buyBtn.custom_id,
    user: w.user.user,
    member: w.user,
    message: panel.message,
  });
  await act(w, buy);
  const boughtJson = JSON.stringify(
    buy.last().embeds ? buy.last().embeds[0].toJSON() : buy.last().components.map((c) => c.toJSON()),
  );
  assert(/purchased|اتشري|تم الشراء/.test(boughtJson), `the purchase confirms in a card: ${boughtJson.slice(0, 200)}`);
  assert(boughtJson.includes('Shop 1'), boughtJson.slice(0, 200));
  assert(w.user.roles.cache.has('1566541164138594324'), 'the role was granted');
  const buy2 = w.interaction('button', {
    customId: buyBtn.custom_id,
    user: w.user.user,
    member: w.user,
    message: panel.message,
  });
  await act(w, buy2);
  assert(
    /already own/.test(JSON.stringify(buy2.last().embeds[0].toJSON())),
    'a second buy of the same role is refused',
  );

  w.user2.premiumSince = new Date(); // real booster
  i = await slash('bost', w.user2, {});
  assert(i.last().embeds[0].data.description.includes('Here is'), 'slash /bost presents the role');
  assert(w.user2.roles.cache.has(w.config.forum.boosterRoleId), 'slash /bost grants the role');

  await slash('vc', w.admin, { channel: w.voiceChannel });
  eq(w.app.settings.voiceChannel, w.voiceChannel.id);
  w.cleanup();
});

test('/xp controls XP+level speed, /lvl manages role images (level managers only), raw IDs get mention replies', async () => {
  const w = await newWorld();
  const slash = async (name, member, options) => {
    const i = w.interaction('chat', { commandName: name, member, user: member.user, options, channel: w.chat });
    await act(w, i);
    return i;
  };
  const lm = w.makeMember('100000000000000041', { name: 'LvlMgr', roleIds: [w.config.roles.levelManager] });
  // /xp: regular members are denied; level managers (1561045275643215992) set values.
  let i = await slash('xp', w.user, { speed: 2 });
  eq(i.last().content, "You don't have permission!");
  eq(w.store.getPath('settings.levelSystem.xpSpeed'), undefined, 'denied /xp changes nothing');
  i = await slash('xp', lm, {});
  assert(i.last().content.includes('XP speed: **1x**'), 'no options shows current values');
  i = await slash('xp', lm, { speed: 2, text_xp: 5 });
  assert(i.last().content.includes('speed **2x**'), 'update is confirmed');
  assert(i.last().content.includes('XP speed: **2x**'), 'update reply shows the new speed');
  assert(i.last().content.includes('Text XP per message: **5**'), 'update reply shows the new text XP');
  eq(w.store.getPath('settings.levelSystem.xpSpeed'), 2);
  eq(w.store.getPath('settings.levelSystem.textXpPerMessage'), 5);
  eq(w.app.levels.math.xpForLevel(1), 25, 'the rebuilt curve applies the new speed immediately');
  eq(w.app.levels.math.requiredMessages(1), 5, 'messages needed follow the new rate and speed');

  // /lvl: add with the default image, edit with an upload, remove, list.
  const plain = w.guild.roles.cache.get('700000000000000004');
  i = await slash('lvl', w.user, { sub: 'add', role: plain });
  eq(i.last().content, "You don't have permission!");
  i = await slash('lvl', lm, { sub: 'add', role: plain });
  assert(i.last().content.includes('fahd.png'), 'new role gets the default image');
  eq(w.store.getPath(`roleImages.${plain.id}.file`), 'fahd.png', 'the record persists in the roleImages DB collection');
  eq(w.store.getPath(`roleImages.${plain.id}.path`), 'assets/fahd.png', 'the record stores the image path too');
  // Spec section 5: /lvl edit may ONLY change the manager role's own image
  // (1561045275643215992); editing any other role is blocked.
  i = await slash('lvl', lm, {
    sub: 'edit',
    role: plain,
    image: { url: 'https://cdn.test/pic.png', name: 'pic.png', contentType: 'image/png' },
  });
  assert(i.last().content.includes('Only the'), 'edit on a non-manager role is blocked');
  eq(w.store.getPath(`roleImages.${plain.id}.path`), 'assets/fahd.png', 'blocked edit leaves the record untouched');
  const managerRole = w.guild.roles.cache.get(w.config.roles.levelManager);
  const uploaded = `assets/role-images/${managerRole.id}.png`;
  try {
    i = await slash('lvl', lm, {
      sub: 'edit',
      role: managerRole,
      image: { url: 'https://cdn.test/pic.png', name: 'pic.png', contentType: 'image/png' },
    });
    assert(
      i.last().content.includes(`role-images/${managerRole.id}.png`),
      'edit on the manager role saves and links the upload',
    );
    assert(fs.existsSync(uploaded), 'uploaded image file was written to assets/role-images');
    eq(
      w.store.getPath(`roleImages.${managerRole.id}.path`),
      `assets/role-images/${managerRole.id}.png`,
      'edit updated the manager role record',
    );
  } finally {
    fs.rmSync(uploaded, { force: true });
    try {
      fs.rmdirSync('assets/role-images');
    } catch (_) {
      /* not empty or already gone */
    }
  }
  await slash('lvl', lm, { sub: 'remove', role: plain });
  eq(w.store.getPath(`roleImages.${plain.id}`), undefined, 'remove deletes the DB record');
  i = await slash('lvl', lm, { sub: 'list' });
  assert(i.last().embeds[0].data.description.includes('admins.png'), 'list shows the configured role images');

  // Raw IDs in chat: the bot replies with real mentions for role/room/category.
  w.makeChannel('1581564564628185159', { name: 'logs-category' });
  const rawRoom = w.ch('tempVoiceCreator').id;
  const m = await cmd(
    w,
    w.user,
    `الروم دي ${rawRoom} والرول دي 1566541164138594324 والكاتيجوري دي 1581564564628185159`,
  );
  const sent = w.lastSent(w.chat.id);
  assert(sent.payload.content.includes('<@&1566541164138594324>'), 'raw role ID becomes a role mention');
  assert(sent.payload.content.includes(`<#${rawRoom}>`), 'raw room ID becomes a channel mention');
  assert(sent.payload.content.includes('<#1581564564628185159>'), 'raw category ID becomes a channel mention');
  eq(sent.payload.reply.messageReference, m.id, 'the bot reply quotes the original message');
  eq(sent.payload.allowedMentions.roles, undefined, 'role mention never pings (parse stays empty)');
  // Command messages and already-mentioned IDs do not trigger another reply.
  const before = w.sentTo(w.chat.id).length;
  await cmd(w, w.mod, `.رول <@${w.user2.id}> 1566541164138594324`);
  eq(w.sentTo(w.chat.id).length, before + 1, 'only the command result embed was sent, no ID reply');
  w.cleanup();
});

test('/logs creates split log rooms in the category (log-manager role only); voice + Administrator protection logs route there', async () => {
  const w = await newWorld();
  w.register();
  const { handlers } = require('../src/logs/events');
  const { LOG_CHANNELS } = require('../src/logs/logChannels');
  const category = w.makeChannel('1581564564628185159', { name: 'logs-category' });
  category.type = 4; // GuildCategory (the mock helper only makes text/voice)

  const slash = async (name, member, options) => {
    const i = w.interaction('chat', { commandName: name, member, user: member.user, options, channel: w.chat });
    await act(w, i);
    return i;
  };
  const roomsInCategory = () => [...w.guild.channels.cache.values()].filter((ch) => ch.parentId === category.id);
  let i = await slash('logs', w.user, { category });
  assert(
    i.last().content.startsWith("You don't have permission!"),
    `a plain member is refused: ${i.last().content}`,
  );
  assert(
    i.last().content.includes('server owner') && i.last().content.includes('Administrator'),
    'the refusal names the checks that failed',
  );
  eq(roomsInCategory().length, 0, 'only an owner, an Administrator or the log-manager may set up logs');

  // The rooms the bot made before the rebuild, still sitting in the category,
  // plus a room that is not a log room (it must survive the cleanup).
  const legacyRoom = w.makeChannel('1581564564628185161', { name: 'message-delete-log', parentId: category.id });
  const legacyVoice = w.makeChannel('1581564564628185162', { name: 'voice-log', parentId: category.id });
  const keepRoom = w.makeChannel('1581564564628185163', { name: 'general-chat', parentId: category.id });

  const logMgr = w.makeMember('100000000000000070', {
    name: 'LogMgr',
    roleIds: [w.config.permissions.staffManagerRole],
  });
  i = await slash('logs', logMgr, { category, cleanup: true });
  assert(i.last().content.includes('Created'), 'setup reports the created rooms');
  eq(
    roomsInCategory().length,
    LOG_CHANNELS.length + 1,
    'one room per category, the unrelated room kept, old log rooms gone',
  );
  assert(!w.guild.channels.cache.get(legacyRoom.id), 'the old message-delete-log room was deleted');
  assert(!w.guild.channels.cache.get(legacyVoice.id), 'the old voice-log room was deleted');
  assert(w.guild.channels.cache.get(keepRoom.id), 'a room that is not a log room is never deleted');
  assert(w.guild.channels.cache.get(category.id), 'the category itself is never deleted');
  for (const def of LOG_CHANNELS) {
    const room = roomsInCategory().find((ch) => ch.name === def.name);
    assert(room, `room ${def.name} created`);
    for (const route of def.routes || [def.key]) {
      eq(w.app.settings.logChannel(route), room.id, `${route} route points at its room`);
    }
  }
  const voiceRoom = roomsInCategory().find((ch) => ch.name === 'logs-voice');
  const protectionRoom = w.ch('protectionLogs');
  const deletedRoom = roomsInCategory().find((ch) => ch.name === 'logs-messages');

  i = await slash('logs', logMgr, { category, cleanup: true });
  assert(i.last().content.includes('Already there'), 'second run reuses the rooms');
  eq(roomsInCategory().length, LOG_CHANNELS.length + 1, 'no duplicated rooms, cleanup is idempotent');

  // Logs now land in the split rooms.
  const secret = w.say(w.user, w.chat, 'secret text');
  await handlers.messageDelete(w.app, secret);
  eq(logCardData(w.lastSent(deletedRoom.id).payload).title, 'message deleted');
  await handlers.voiceStateUpdate(
    w.app,
    { guild: w.guild, member: w.user, channelId: w.chat.id },
    { guild: w.guild, member: w.user, channelId: w.voiceChannel.id },
  );
  eq(logCardData(w.lastSent(voiceRoom.id).payload).title, 'voice moved');

  // Administrator protection: granting the bit is logged + reverted.
  let revertedTo = null;
  const oldRole = { id: '700000000000000004', name: 'Plain', color: 0, permissions: { bitfield: 0n }, guild: w.guild };
  const newRole = {
    ...oldRole,
    permissions: { bitfield: 8n },
    setPermissions: async (bits) => {
      revertedTo = bits;
    },
  };
  await handlers.roleUpdate(w.app, oldRole, newRole);
  assert(revertedTo === 0n, 'the unauthorized Administrator grant was reverted to the old permissions');
  const protectionRoomId = w.app.settings.logChannel('protectionLogs') || protectionRoom.id;
  const protection = w.lastSent(protectionRoomId).payload.embeds[0].data;
  eq(protection.title, 'Administrator Protection');
  assert(
    protection.fields.some((f) => String(f.value).includes('Administrator granted')),
    'violation type recorded',
  );
  assert(
    protection.fields.some((f) => String(f.value).includes('permissions were put back')),
    'action taken recorded',
  );
  w.cleanup();
});

test('temp voice: creator room + panel + record; owner controls; waiting room; panel sweep; owner leaving deletes the suite', async () => {
  const w = await newWorld();
  w.register();
  const creator = w.ch('tempVoiceCreator');
  assert(creator, 'creator channel exists in config');
  const owner = w.makeMember('100000000000000080', { name: 'RoomOwner' });
  let movedTo = null;
  owner.voice.setChannel = async (ch) => {
    movedTo = ch;
    owner.voice.channelId = ch.id;
  };
  // Joining the trigger no longer creates anything: CREATE VOICE does. The
  // first press builds the room, the second press (once they are in the trigger)
  // moves them in.
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: owner, channelId: null },
    { guild: w.guild, member: owner, channelId: creator.id },
  );
  eq((w.created || []).filter((ch) => ch.createOpts?.type === 2).length, 0, 'joining the trigger creates nothing');
  await w.app.tempVoice.ensurePanelChannel();
  const panelChannel = w.ch('tempVoicePanel');
  let pressCreate = w.interaction('button', { customId: 'tvcreate', user: owner.user, member: owner, channel: panelChannel });
  await act(w, pressCreate);
  const created = (w.created || []).find((ch) => ch.createOpts?.type === 2);
  assert(created, 'CREATE VOICE built the room');
  // The second press only moves them once they are standing in the trigger.
  owner.voice.channelId = creator.id;
  pressCreate = w.interaction('button', { customId: 'tvcreate', user: owner.user, member: owner, channel: panelChannel });
  await act(w, pressCreate);
  eq(movedTo?.id, created.id, 'the second press moves the member into their room');
  const rec = w.app.tempVoice.getRecord(created.id);
  eq(rec.ownerId, owner.id, 'record persisted in the tempVoice DB collection');
  // The room carries two V2 messages: the TempVoice control panel and the
  // music panel the owner asked for in every temp room. Target the control one.
  const roomMsgs = w.sent.filter((s) => s.channelId === created.id);
  assert(
    roomMsgs.some((s) => s.payload.files?.length),
    'the music panel is posted in the room too',
  );
  const panel =
    roomMsgs.find((s) => JSON.stringify(s.payload.components || []).includes(`tv:delete:${created.id}`)) ||
    roomMsgs.at(-1);
  assert(panel, 'the control panel is in the room');
  assert(panel.payload.flags & 32768, 'panel is a Components V2 card');
  const panelJson = JSON.stringify(panel.payload.components[0].toJSON());
  // The room card is rows plus a member menu and one Close/Delete row.
  for (const row of ['Owner', 'Admin', 'Members', 'Access', 'Limit']) {
    assert(panelJson.includes(row), `the card carries the ${row} row`);
  }
  // The member menu is built from the people in the room, so check the builder
  // directly: it must always carry the room id in its custom id.
  const menuRow = w.app.tempVoice.memberMenuRow(created.id, [owner]);
  assert(
    JSON.stringify(menuRow.toJSON()).includes(`tvm:${created.id}`),
    'the member menu targets this room',
  );
  assert(panelJson.includes(`tv:close:${created.id}`), 'CLOSE button present');
  assert(panelJson.includes(`tv:delete:${created.id}`), 'DELETE button present');

  const press = async (action, member) => {
    const i = w.interaction('button', {
      customId: `tv:${action}:${created.id}`,
      user: member.user,
      member,
      channel: created,
    });
    await act(w, i);
    return i;
  };
  const stranger = w.makeMember('100000000000000081', { name: 'Stranger' });
  let i = await press('privacy', stranger);
  assert(/Only the room owner/i.test(i.last().content), `strangers cannot control the room: ${i.last().content}`);
  eq(w.app.tempVoice.getRecord(created.id).locked, false);
  i = await press('privacy', owner);
  assert(i.last().content.includes('private'), 'owner locks the room');
  eq(w.app.tempVoice.getRecord(created.id).locked, true);

  i = await press('limit', owner);
  eq(i.last().type, 'modal', 'LIMIT opens a modal');
  const submit = async (action, member, fields) => {
    const m = w.interaction('modal', {
      customId: `tvmodal:${action}:${created.id}`,
      user: member.user,
      member,
      channel: created,
      fields,
    });
    await act(w, m);
    return m;
  };
  await submit('limit', owner, { value: '5' });
  eq(created.userLimit, 5, 'limit modal applied the user limit');
  await submit('block', owner, { value: stranger.id });
  assert(w.app.tempVoice.getRecord(created.id).blocked.includes(stranger.id), 'blocked member recorded');

  // Waiting room: switch it on, then an untrusted member gets parked there.
  i = await press('waiting', owner);
  assert(i.last().content.includes('Waiting room is **on**'), 'waiting room created from the panel');
  const waitingId = w.app.tempVoice.getRecord(created.id).waitingRoomId;
  assert(waitingId, 'waiting room id recorded');
  const guest = w.makeMember('100000000000000082', { name: 'Guest' });
  guest.voice.setChannel = async (ch) => {
    guest.voice.channelId = ch.id;
  };
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: guest, channelId: null },
    { guild: w.guild, member: guest, channelId: created.id },
  );
  eq(guest.voice.channelId, waitingId, 'an untrusted member is parked in the waiting room');

  // The room keeps exactly its control panel; any other bot card is swept.
  const stray = await created.send({
    components: [{ type: 1, components: [{ type: 2, label: 'STRAY', style: 1, customId: 'stray' }] }],
  });
  await w.app.tempVoice.enforceRoomPanels(created);
  assert(stray.deleted, 'a stray component message is swept out of the room');
  assert(!panel.message.deleted, 'the control panel survives the sweep');

  // Owner leaves -> the whole suite goes (room + waiting room + record).
  owner.voice.channelId = null;
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: owner, channelId: created.id },
    { guild: w.guild, member: owner, channelId: null },
  );
  await new Promise((resolve) => setTimeout(resolve, 40));
  eq(w.app.tempVoice.getRecord(created.id), null, 'record deleted when the owner left');
  assert(w.channelsDeleted.includes(created.id), 'the room was deleted with its owner');
  assert(w.channelsDeleted.includes(waitingId), 'the waiting room went with it');

  // A stale press on the dead panel answers politely.
  i = await press('name', owner);
  assert(i.last().content.includes('no longer exists'), 'stale panel press explains the room is gone');
  w.cleanup();
});

test('temp voice: claim requires claimant in room and owner truly absent; concurrent claims and stale transfers are serialized', async () => {
  const w = await newWorld();
  w.register();
  const creator = w.ch('tempVoiceCreator');
  const owner = w.makeMember('100000000000000090', { name: 'TVOwner' });
  owner.voice.setChannel = async (ch) => {
    owner.voice.channelId = ch.id;
  };
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: owner, channelId: null },
    { guild: w.guild, member: owner, channelId: creator.id },
  );
  // Joining the trigger opens nothing; CREATE VOICE builds the room.
  await w.app.tempVoice.ensurePanelChannel();
  await act(
    w,
    w.interaction('button', {
      customId: 'tvcreate',
      user: owner.user,
      member: owner,
      channel: w.ch('tempVoicePanel'),
    }),
  );
  const room = (w.created || []).find((ch) => ch.createOpts?.type === 2);
  assert(room, 'temp room created');
  const roomId = room.id;
  const tv = w.app.tempVoice;
  const claimer = w.makeMember('100000000000000091', { name: 'TVClaimer' });
  const claimer2 = w.makeMember('100000000000000092', { name: 'TVClaimer2' });
  const press = (action, member) =>
    w.interaction('button', { customId: `tv:${action}:${roomId}`, user: member.user, member, channel: room });
  const submit = (action, member, fields) =>
    w.interaction('modal', {
      customId: `tvmodal:${action}:${roomId}`,
      user: member.user,
      member,
      channel: room,
      fields,
    });

  // 1. A member who is not inside the room cannot claim it.
  claimer.voice.channelId = null;
  owner.voice.channelId = roomId;
  let i = press('claim', claimer);
  await act(w, i);
  assert(i.last().content.includes('must be in this voice channel'), `outside claimant refused: ${i.last().content}`);
  eq(tv.getRecord(roomId).ownerId, owner.id, 'record untouched by outside claimant');

  // 2. Owner still in the room (live voice state) blocks the claim — even when the
  //    channel member list is empty or stale (mocks never set channel.members).
  claimer.voice.channelId = roomId;
  room.members = new Map();
  i = press('claim', claimer);
  await act(w, i);
  assert(i.last().content.includes('owner is still here'), `present owner blocks claim: ${i.last().content}`);
  eq(tv.getRecord(roomId).ownerId, owner.id, 'present owner keeps the room');

  // 2b. Conservative fallback: when the owner's voice state is missing but the
  //     channel member list still contains them, the claim is refused too.
  owner.voice.channelId = null;
  room.members = new Map([[owner.id, owner]]);
  i = press('claim', claimer);
  await act(w, i);
  assert(i.last().content.includes('owner is still here'), 'stale member list still protects the owner');
  eq(tv.getRecord(roomId).ownerId, owner.id);

  // 3. Owner truly absent + claimant in the room -> claim succeeds; the old owner
  //    becomes trusted and the new owner is removed from trusted.
  room.members = undefined;
  owner.voice.channelId = null;
  let rec = tv.getRecord(roomId);
  rec.trusted = [claimer2.id];
  tv.saveRecord(rec);
  i = press('claim', claimer);
  await act(w, i);
  assert(i.last().content.includes('You are now the owner'), `claim succeeds: ${i.last().content}`);
  rec = tv.getRecord(roomId);
  eq(rec.ownerId, claimer.id, 'claimer becomes owner');
  assert(rec.trusted.includes(owner.id), 'previous owner kept as trusted');
  assert(!rec.trusted.includes(claimer.id), 'new owner is not duplicated in trusted');

  // 4. Two simultaneous claims: the lock guarantees exactly one winner. Without
  //    serialization both would read the old owner and both would "win".
  rec.ownerId = owner.id;
  rec.trusted = [];
  tv.saveRecord(rec);
  owner.voice.channelId = null;
  claimer.voice.channelId = roomId;
  claimer2.voice.channelId = roomId;
  const a = press('claim', claimer);
  const b = press('claim', claimer2);
  await Promise.all([act(w, a), act(w, b)]);
  const texts = [a.last().content, b.last().content];
  const wins = texts.filter((t) => t.includes('You are now the owner'));
  eq(wins.length, 1, `exactly one concurrent claim wins: ${texts.join(' | ')}`);
  assert(
    texts.some((t) => t.includes('owner is still here')),
    'the loser sees the new owner present in the room',
  );
  const winner = a.last().content.includes('You are now the owner') ? claimer : claimer2;
  eq(tv.getRecord(roomId).ownerId, winner.id, 'record owner matches the single winner');

  // 5. Transfer: non-owner denied, target outside the room denied, success, and a
  //    stale second transfer from the old owner is rejected inside the lock.
  rec = tv.getRecord(roomId);
  rec.ownerId = owner.id;
  rec.trusted = [];
  tv.saveRecord(rec);
  owner.voice.channelId = roomId;
  claimer.voice.channelId = roomId;
  claimer2.voice.channelId = roomId;
  const target = w.makeMember('100000000000000093', { name: 'TVTarget' });
  let m = submit('transfer', claimer, { value: target.id });
  await act(w, m);
  assert(/Only the room owner/i.test(m.last().content), `non-owner transfer refused: ${m.last().content}`);
  target.voice.channelId = null;
  m = submit('transfer', owner, { value: target.id });
  await act(w, m);
  assert(m.last().content.includes('must be in this channel'), `outside target refused: ${m.last().content}`);
  eq(tv.getRecord(roomId).ownerId, owner.id, 'failed transfers leave the owner unchanged');
  target.voice.channelId = roomId;
  m = submit('transfer', owner, { value: target.id });
  await act(w, m);
  assert(/is now the room owner/i.test(m.last().content), `transfer succeeds: ${m.last().content}`);
  rec = tv.getRecord(roomId);
  eq(rec.ownerId, target.id, 'target becomes owner');
  assert(rec.trusted.includes(owner.id), 'old owner kept as trusted after transfer');
  const third = w.makeMember('100000000000000094', { name: 'TVThird' });
  third.voice.channelId = roomId;
  m = submit('transfer', owner, { value: third.id });
  await act(w, m);
  assert(/Only the room owner/i.test(m.last().content), `stale transfer from the old owner is refused: ${m.last().content}`);
  eq(tv.getRecord(roomId).ownerId, target.id, 'stale transfer does not overwrite the new owner');
  w.cleanup();
});

test('.panels sends ticket + color + games + picture panels in one go', async () => {
  const w = await newWorld();
  await cmd(w, w.user, '.panels');
  eq(lastText(w), "You don't have permission!");
  await cmd(w, w.admin, '.panels');
  eq(w.store.getPath('messages.ticketPanelChannel'), w.chat.id, 'ticket panel sent here');
  eq(w.store.getPath('colorsPanel.channelId'), w.chat.id, 'color panel sent here');
  eq(w.store.getPath('gamesPanel.channelId'), w.chat.id, 'games panel sent here');
  eq(w.store.getPath('picturePanel.channelId'), w.chat.id, 'picture panel sent here');
  const inChat = w.sentTo(w.chat.id).map((s) => s.payload);
  assert(
    inChat.some((p) => JSON.stringify(p).includes('ticket:select')),
    'ticket panel payload present',
  );
  assert(
    inChat.some((p) => (p.components || []).length === 6),
    'color panel (header + 5 rows) present',
  );
  assert(
    inChat.some((p) => JSON.stringify(p).includes('games:toggle:')),
    'games panel present',
  );
  assert(
    inChat.some((p) => JSON.stringify(p).includes('picture:toggle:')),
    'picture panel present',
  );
  const dividers1 = w
    .sentTo(w.chat.id)
    .filter((s) => s.payload.components?.length === 1 && s.payload.components[0].toJSON?.().type === 14);
  eq(dividers1.length, 3, 'a separator divider sits between ticket/color/games/picture');
  await cmd(w, w.admin, '.panels');
  assert(
    dividers1.every((s) => s.message.deleted),
    're-running .panels deletes the old dividers instead of stacking duplicates',
  );
  w.cleanup();
});

test('.p picture panel: mentions the role, pill counts its members, click toggles the role', async () => {
  const w = await newWorld();
  const roleId = w.config.pictureRoleId;
  eq(roleId, '1563058044856696932');
  await cmd(w, w.user, '.p');
  eq(lastText(w), "You don't have permission!");
  await cmd(w, w.admin, '.p');
  const panel = w.lastSent(w.chat.id);
  assert(panel.payload.flags & 32768, 'picture panel is a Components V2 card');
  // Owner request: no role pings, so the picture panel carries no role allow-list.
  eq(panel.payload.allowedMentions, { parse: [] }, 'the picture panel must not ping its role');
  const json = JSON.stringify(panel.payload.components.map((c) => c.toJSON()));
  assert(!json.includes(`<@&${roleId}>`), 'the row renders the role, never a mention (owner: no pings)');
  assert(json.includes('**Permanent**'), 'the row shows the picture role by name');
  assert(json.includes('Picture'), 'header says Picture');
  assert(json.includes(`picture:toggle:${roleId}`), 'pill button targets the role');
  assert(json.includes('"label":"0"'), 'pill shows the current member count');

  // One member wears the role -> refresh updates the pill count to 1.
  w.user2.roles.cache.set(roleId, w.guild.roles.cache.get(roleId));
  eq(await w.app.picturePanel.refreshPanel(), 'updated');
  const refreshed = JSON.stringify(panel.message.components.map((c) => c.toJSON()));
  assert(refreshed.includes('"label":"1"'), 'pill count follows the role members');

  const click = async (member) => {
    const i = w.interaction('button', {
      customId: `picture:toggle:${roleId}`,
      user: member.user,
      member,
      channel: w.chat,
      message: panel.message,
    });
    await act(w, i);
    return i;
  };
  let i = await click(w.user2);
  assert(!w.user2.roles.cache.has(roleId), 'clicking with the role removes it');
  assert(i.last().content.includes('Removed'), 'removal is confirmed');
  i = await click(w.user2);
  assert(w.user2.roles.cache.has(roleId), 'clicking without the role grants it');
  assert(i.last().content.includes('Added'), 'grant is confirmed');
  w.cleanup();
});

test('temp voice lobby panel: posted once in the panel channel, CREATE VOICE spins up a room, duplicates blocked', async () => {
  const w = await newWorld();
  w.register();
  const panelCh = w.ch('tempVoicePanel');
  assert(panelCh, 'panel channel exists in config');
  let panelPosition = null;
  panelCh.setPosition = async (pos) => {
    panelPosition = pos;
  };
  const first = await w.app.tempVoice.ensurePanelChannel();
  eq(panelPosition, 0, 'panel room is moved to the top of its category');
  eq(w.app.tempVoice.panelHidden(), false, 'panel room starts visible (config)');
  assert(
    panelCh.overwriteEdits.some(
      (e) => e.id === w.guild.id && e.perms.ViewChannel === true && e.perms.SendMessages === false,
    ),
    'panel room is visible but read-only for @everyone',
  );
  eq(first.created, true, 'first ensure posts the panel');
  const panel = w.lastSent(panelCh.id);
  assert(panel.payload.flags & 32768, 'lobby panel is a Components V2 card');
  eq((panel.payload.files || []).map((f) => f.name), ['glory-banner.jpg'], 'lobby panel carries the banner');
  const json = JSON.stringify(panel.payload.components[0].toJSON());
  assert(json.includes('"custom_id":"tvcreate"') && json.includes('Create Room'), 'the Create Room button is present');
  assert(
    !json.includes('"custom_id":"tv:name"') && !json.includes('"custom_id":"tv:privacy"'),
    'the panel shows no control buttons that would dead-end there',
  );
  assert(json.includes('Temp Voice System'), 'the panel carries its title');
  assert(json.includes('Join your own voice channel'), 'the panel invites the member into their own room');
  assert(
    json.includes(`<#${w.ch('tempVoiceCreator').id}>`),
    'the grey line names the trigger channel as a real mention',
  );
  eq((json.match(/"custom_id":"tvp:/g) || []).length, 4, 'the panel carries its four group menus');
  for (const label of ['Access & privacy', 'Channel settings', 'People & access', 'Moderation & ownership']) {
    assert(json.includes(label), `the panel carries the ${label} menu`);
  }
  assert(json.includes(w.config.emojis.voice), 'the title and the create button use the voice emoji');
  const again = await w.app.tempVoice.ensurePanelChannel();
  eq(again.created, false, 'second ensure refreshes the same message');
  eq(w.sentTo(panelCh.id).length, 1, 'no duplicate panel messages');

  const click = async (member) => {
    const i = w.interaction('button', { customId: 'tvcreate', user: member.user, member, channel: panelCh });
    await act(w, i);
    return i;
  };
  const stranger = w.makeMember('100000000000000082', { name: 'NoVoice' });
  let i = await click(stranger);
  // No voice needed any more: the first press builds the room and asks for the
  // trigger channel plus a second press.
  assert(
    /Your room is ready: <#\d+>/.test(i.last().content) && i.last().content.includes('could not move you in'),
    `create without voice: ${i.last().content}`,
  );

  const owner = w.makeMember('100000000000000083', { name: 'Creator2' });
  owner.voice.channelId = w.voiceChannel.id;
  owner.voice.setChannel = async (ch) => {
    owner.voice.channelId = ch.id;
  };
  const createdBefore = (w.created || []).length;
  i = await click(owner);
  assert(i.last().content.includes('is ready'), 'click creates the room');
  eq((w.created || []).length, createdBefore + 1, 'exactly one room was created');
  i = await click(owner);
  assert(/already in your room/i.test(i.last().content), `second click is refused with the existing room: ${i.last().content}`);
  eq((w.created || []).length, createdBefore + 1, 'no duplicate room');

  await cmd(w, w.user, '.tvpanel');
  eq(lastText(w), "You don't have permission!");
  await cmd(w, w.admin, '.tvpanel');
  eq(w.sentTo(panelCh.id).length, 1, '.tvpanel refreshes instead of reposting');
  // Room-control buttons clicked in the lobby point back at CREATE VOICE.
  const lobbyClick = w.interaction('button', {
    customId: 'tv:privacy',
    user: owner.user,
    member: owner,
    channel: panelCh,
  });
  await act(w, lobbyClick);
  assert(lobbyClick.last().content.includes('CREATE VOICE'), 'lobby control buttons explain themselves');
  // .tvpanel show/hide toggles member visibility (persisted in the DB).
  await cmd(w, w.admin, '.tvpanel show');
  eq(w.store.getPath('settings.tempVoicePanelHidden'), false);
  eq(
    panelCh.overwriteEdits.filter((e) => e.id === w.guild.id).at(-1).perms.ViewChannel,
    true,
    'show keeps the panel room visible',
  );
  eq(
    panelCh.overwriteEdits.filter((e) => e.id === w.guild.id).at(-1).perms.SendMessages,
    false,
    'show keeps the panel room read-only',
  );
  await cmd(w, w.admin, '.tvpanel hide');
  eq(w.store.getPath('settings.tempVoicePanelHidden'), true);
  eq(
    panelCh.overwriteEdits.filter((e) => e.id === w.guild.id).at(-1).perms.ViewChannel,
    false,
    'hide still hides the panel room on explicit request',
  );

  // Category ID configured instead of a text room: the panel goes into a
  // temp-voice-panel text room created inside that category.
  const cat = w.makeChannel('160000000000000009', { name: 'tv-category' });
  cat.type = 4;
  cat.children = {
    create: async (opts) => w.makeChannel('160000000000000010', { name: opts.name, parentId: cat.id }),
  };
  w.config.channels.tempVoicePanel = cat.id;
  const inCategory = await w.app.tempVoice.ensurePanelChannel();
  assert(inCategory, 'panel resolves through the category');
  eq(inCategory.channel.name, 'temp-voice-panel', 'a text room was created inside the category');
  eq(inCategory.channel.parentId, cat.id);
  eq(w.sentTo(inCategory.channel.id).length, 1, 'panel posted in the category room');
  // New temp voice rooms are created inside that category.
  const joiner = w.makeMember('100000000000000084', { name: 'Joiner' });
  joiner.voice.setChannel = async (ch) => {
    joiner.voice.channelId = ch.id;
  };
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: joiner, channelId: null },
    { guild: w.guild, member: joiner, channelId: w.ch('tempVoiceCreator').id },
  );
  // A join opens nothing; the CREATE VOICE press does, and it lands in the
  // panel category.
  await act(
    w,
    w.interaction('button', {
      customId: 'tvcreate',
      user: joiner.user,
      member: joiner,
      channel: w.ch('tempVoicePanel'),
    }),
  );
  assert(
    (w.created || []).some((ch) => ch.createOpts?.type === 2 && ch.createOpts?.parent === cat.id),
    'temp rooms are created inside the panel category',
  );
  w.cleanup();
});

test('temp voice: manual room deletion prunes the record, CREATE VOICE self-heals stale records, trust clears block', async () => {
  const w = await newWorld();
  w.register();
  const creator = w.ch('tempVoiceCreator');
  const panelCh = w.ch('tempVoicePanel');
  const owner = w.makeMember('100000000000000095', { name: 'TVStaleOwner' });
  owner.voice.setChannel = async (ch) => {
    owner.voice.channelId = ch.id;
  };
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: owner, channelId: null },
    { guild: w.guild, member: owner, channelId: creator.id },
  );
  // Joining the trigger opens nothing; CREATE VOICE builds the room.
  await w.app.tempVoice.ensurePanelChannel();
  await act(
    w,
    w.interaction('button', {
      customId: 'tvcreate',
      user: owner.user,
      member: owner,
      channel: w.ch('tempVoicePanel'),
    }),
  );
  const room = (w.created || []).find((ch) => ch.createOpts?.type === 2);
  assert(room, 'temp room created');
  const roomId = room.id;
  const stranger = w.makeMember('100000000000000096', { name: 'TVTrustTarget' });
  let disconnected = 0;
  stranger.voice.disconnect = async () => {
    disconnected += 1;
    stranger.voice.channelId = null;
  };
  const submit = async (action, fields) => {
    const m = w.interaction('modal', {
      customId: `tvmodal:${action}:${roomId}`,
      user: owner.user,
      member: owner,
      channel: room,
      fields,
    });
    await act(w, m);
    return m;
  };
  await submit('block', { value: stranger.id });
  assert(w.app.tempVoice.getRecord(roomId).blocked.includes(stranger.id), 'member blocked first');
  await submit('trusted', { value: stranger.id });
  const afterTrust = w.app.tempVoice.getRecord(roomId);
  assert(afterTrust.trusted.includes(stranger.id), 'member is trusted');
  assert(!afterTrust.blocked.includes(stranger.id), 'trusting removes the old block');
  const lastOverwrite = room.overwriteEdits.filter((e) => e.id === stranger.id).at(-1);
  assert(lastOverwrite?.perms.Connect === true, 'trust restores Connect overwrite after block');
  stranger.voice.channelId = null;
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: stranger, channelId: null },
    { guild: w.guild, member: stranger, channelId: roomId },
  );
  eq(disconnected, 0, 'trusted member is not disconnected when joining');

  // Manual channel deletion: Discord emits ChannelDelete after removing the channel.
  w.guild.channels.cache.delete(roomId);
  w.client.channels.cache.delete(roomId);
  w.client.emit('channelDelete', room);
  await new Promise((resolve) => setTimeout(resolve, 20));
  eq(w.app.tempVoice.getRecord(roomId), null, 'channel deletion prunes the tempVoice record');

  const clickCreate = async (member) => {
    const i = w.interaction('button', { customId: 'tvcreate', user: member.user, member, channel: panelCh });
    await act(w, i);
    return i;
  };
  owner.voice.channelId = w.voiceChannel.id;
  const before = (w.created || []).length;
  let i = await clickCreate(owner);
  assert(i.last().content.includes('is ready'), `owner can create a new room after manual delete: ${i.last().content}`);
  eq((w.created || []).length, before + 1, 'a fresh room was created');

  // Orphaned record (channel disappeared while the bot was offline): CREATE VOICE self-heals.
  const owner2 = w.makeMember('100000000000000097', { name: 'TVOrphanOwner' });
  owner2.voice.channelId = w.voiceChannel.id;
  owner2.voice.setChannel = async (ch) => {
    owner2.voice.channelId = ch.id;
  };
  w.app.tempVoice.saveRecord({
    channelId: '169999999999999999',
    guildId: w.guild.id,
    ownerId: owner2.id,
    createdAt: Date.now(),
    locked: false,
    chatLocked: false,
    waiting: false,
    waitingRoomId: null,
    trusted: [],
    blocked: [],
    expiresAt: null,
    panelMessageId: null,
  });
  const before2 = (w.created || []).length;
  i = await clickCreate(owner2);
  assert(i.last().content.includes('is ready'), `orphaned record is replaced: ${i.last().content}`);
  eq((w.created || []).length, before2 + 1, 'fresh room created for orphaned output');
  eq(w.app.tempVoice.getRecord('169999999999999999'), null, 'orphaned record removed');
  w.cleanup();
});

test('/rc and /rec save a roles+channels+members snapshot; only admins can restore', async () => {
  const w = await newWorld();
  const slash = async (name, member, options) => {
    const i = w.interaction('chat', { commandName: name, member, user: member.user, options, channel: w.chat });
    await act(w, i);
    return i;
  };
  let i = await slash('rec', w.user, { sub: 'save' });
  eq(i.last().content, "You don't have permission!");
  eq(w.store.getPath(`backups.${w.guild.id}`), undefined, 'denied /rec saves nothing');
  i = await slash('rc', w.user, { sub: 'save' });
  eq(i.last().content, "You don't have permission!");
  eq(w.store.getPath(`backups.${w.guild.id}`), undefined, 'denied /rc saves nothing');
  // The old log-manager role alone is not enough any more: recovery is admin-only.
  const logMgr = w.makeMember('100000000000000071', {
    name: 'RecMgr',
    roleIds: [w.config.permissions.staffManagerRole],
  });
  i = await slash('rc', logMgr, { sub: 'save' });
  eq(i.last().content, "You don't have permission!");
  i = await slash('rc', w.admin, { sub: 'save' });
  assert(i.last().content.includes('Snapshot saved'), 'save is confirmed');
  const current = w.store.getPath(`backups.${w.guild.id}.current`);
  eq(current.roles.length, w.guild.roles.cache.size, 'every role was recorded');
  eq(current.channels.length, w.guild.channels.cache.size, 'every room was recorded');
  assert(!Array.isArray(current.members), 'the store keeps a light copy (no member list)');
  eq(
    w.store.getPath(`backups.${w.guild.id}.history`)[0].members > 0,
    true,
    'the history records how many members the snapshot holds',
  );
  assert(JSON.stringify(current), 'the stored snapshot is JSON-safe');
  // History: one entry, and /rc list shows it.
  const history = w.store.getPath(`backups.${w.guild.id}.history`);
  eq(history.length, 1, 'the snapshot is in the rolling history');
  i = await slash('rc', w.admin, { sub: 'list' });
  assert(/Snapshots/.test(i.last().embeds[0].data.title), 'list shows the snapshots');
  // Preview shows the diff without touching anything.
  i = await slash('rc', w.admin, { sub: 'preview' });
  eq(i.last().embeds[0].data.title, 'Restore preview');
  eq(w.store.getPath(`backups.${w.guild.id}.beforeRestore`), undefined, 'preview changes nothing');
  // Restore asks for confirmation first.
  i = await slash('rc', w.admin, { sub: 'restore', exact: false });
  eq(i.last().embeds[0].data.title, 'Confirm restore');
  const token = i.last().components[0].components[0].data.custom_id.split(':')[4];
  assert(token && token.length === 12, 'the confirmation carries a single-use token');
  // Another member cannot press the confirmation buttons.
  const other = w.interaction('button', {
    customId: `confirm:rc-restore:yes:${w.admin.id}:${token}`,
    user: w.user.user,
    member: w.user,
    channel: w.chat,
  });
  await act(w, other);
  assert(/Only the member who ran the command/.test(other.last().content));
  const cancel = w.interaction('button', {
    customId: `confirm:rc-restore:no:${w.admin.id}:${token}`,
    user: w.admin.user,
    member: w.admin,
    channel: w.chat,
  });
  await act(w, cancel);
  eq(cancel.last().content, 'Cancelled.');
  // The cancelled token is spent: pressing yes with it does nothing destructive.
  const stale = w.interaction('button', {
    customId: `confirm:rc-restore:yes:${w.admin.id}:${token}`,
    user: w.admin.user,
    member: w.admin,
    channel: w.chat,
  });
  await act(w, stale);
  assert(/expired/i.test(stale.last().content), 'a spent confirmation token is refused');
  eq(w.store.getPath(`backups.${w.guild.id}.beforeRestore`), undefined, 'nothing ran before a real confirmation');
  // A real confirmation restores.
  i = await slash('rc', w.admin, { sub: 'restore', exact: false });
  const token2 = i.last().components[0].components[0].data.custom_id.split(':')[4];
  const confirm = w.interaction('button', {
    customId: `confirm:rc-restore:yes:${w.admin.id}:${token2}`,
    user: w.admin.user,
    member: w.admin,
    channel: w.chat,
  });
  await act(w, confirm);
  assert(confirm.last().content.includes('Snapshot restored'), 'restore runs against the just-saved snapshot');
  assert(confirm.last().content.includes('admin roles skipped'), 'admin roles are reported as skipped, never touched');
  assert(w.store.getPath(`backups.${w.guild.id}.beforeRestore`), 'a pre-restore structure snapshot is saved');
  assert(
    fs.readdirSync(path.join(w.dir, 'backups')).some((f) => f.startsWith('milan-db.json.pre-rec-')),
    'a pre-restore data file backup is saved',
  );
  // The restore is written to the protection log with who ran it.
  const logChannel = w.channels?.protectionLogs || w.app.settings.logChannel('protectionLogs');
  const logSent = logChannel ? w.sentTo(logChannel) : [];
  assert(
    logSent.some((m) => (m.payload.embeds || []).some((e) => e.data?.title === 'Restore executed')),
    'the restore is logged with the actor',
  );
  w.cleanup();
});

test('/rec restore still works through the legacy button (no token)', async () => {
  const w = await newWorld();
  const i = w.interaction('chat', {
    commandName: 'rec',
    member: w.admin,
    user: w.admin.user,
    options: { sub: 'save' },
    channel: w.chat,
  });
  await act(w, i);
  const legacy = w.interaction('button', {
    customId: `confirm:rec-restore:yes:${w.admin.id}`,
    user: w.admin.user,
    member: w.admin,
    channel: w.chat,
  });
  await act(w, legacy);
  assert(
    legacy.last().content.includes('Snapshot restored'),
    'a button from an older message still restores the latest snapshot',
  );
  w.cleanup();
});

test('expired interactions on deleted messages are ignored quietly', async () => {
  const w = await newWorld();
  const i = w.interaction('button', {
    customId: `roleclose:rolepick:${w.user2.id}:${w.admin.id}`,
    user: w.admin.user,
    member: w.admin,
    message: { delete: async () => {} },
  });
  i.update = async () => {
    const e = new Error('Unknown Message');
    e.code = 10008;
    throw e;
  };
  await act(w, i);
  const j = w.interaction('button', { customId: 'ticket:close', user: w.admin.user, member: w.admin, channel: w.chat });
  j.reply = async () => {
    const e = new Error('Unknown interaction');
    e.code = 10062;
    throw e;
  };
  await act(w, j);
  assert(true);
  w.cleanup();
});

test('event logs: registered events route to their channels', async () => {
  const w = await newWorld();
  w.register();
  const m = w.say(w.user, w.chat, 'to be deleted');
  w.client.emit('messageDelete', m);
  w.client.emit('messageUpdate', { content: 'a' }, { ...m, content: 'b', guild: w.guild });
  w.client.emit('roleCreate', w.guild.roles.cache.get(w.config.roles.admin));
  w.client.emit('channelCreate', w.chat);
  w.client.emit('guildBanAdd', { user: w.user.user, reason: 'x' });
  w.client.emit('guildMemberAdd', w.user);
  w.client.emit('guildMemberRemove', w.user);
  w.client.emit('inviteCreate', { guild: w.guild, code: 'evt1', inviter: w.user.user, channel: w.chat });
  await w.sleep(50);
  const toggles = require('../src/logs/toggles');
  for (const key of ['messages', 'roles', 'channels', 'mod', 'members', 'actions']) {
    assert(w.sentTo(toggles.categoryChannel(w.app, key)).length >= 1, key);
  }
  assert(
    w
      .sentTo(toggles.categoryChannel(w.app, 'actions'))
      .some((s) => logCardData(s.payload).title === 'invite created'),
    'invite log',
  );
  w.cleanup();
});

test('startup is repeatable (no duplicate listeners/timers/panels) and shutdown flushes data', async () => {
  const w = await newWorld();
  eq(w.register() > 5, true);
  eq(w.register(), 0, 'second registration is a no-op');
  eq(w.client.listenerCount('messageCreate'), 1);
  eq(w.client.listenerCount('interactionCreate'), 1);
  assert(await ready.execute(w.app));
  eq(await ready.execute(w.app), false, 'duplicate ready ignored');
  eq(w.client.presence.activities[0].name, 'Glory | .help');
  eq(w.client.presence.activities[0].type, 3);
  eq(
    w.slashDefs.length,
    64,
    'the original 15 + /warn + /gif + /pic + /games + /coins + /staff + /currency-merge + /protection + /license + /brand + /avatar + /username + /nickname + /ser + /reactionroles + /customize + /commands + /autoresponder + the 22 music commands + the 8 security commands',
  );
  eq(w.app.guildId, w.guild.id);
  eq(w.voiceLib.joinCalls.length, 1);
  eq(w.sent.length, 2, 'startup posts the TempVoice lobby panel (once) + the daily partner opening');
  const lobbyPost = w.sent.find((s) => s.channelId === w.config.channels.tempVoicePanel);
  assert(lobbyPost, 'the lobby panel lands in the panel channel');
  assert(
    JSON.stringify(lobbyPost.payload.components[0].toJSON()).includes('tvcreate'),
    'the lobby panel carries CREATE VOICE',
  );
  assert(
    w.sent.some(
      (s) => s.channelId === w.config.channels.dailyPartner && String(s.payload.content || '').includes('A new day opens'),
    ),
    'the daily partner opening lands in its room',
  );
  assert(w.app.timers.length >= 2, 'voice flusher + daily stats timers registered');
  w.app.levels.voiceJoin(w.guild.id, w.user.id, Date.now() - 120000);
  w.store.setPath('meta.shutdownProbe', 42);
  await shutdown(w.app, w.client, 'test');
  assert(w.client.destroyed);
  const onDisk = JSON.parse(fs.readFileSync(w.dbPath, 'utf8'));
  eq(onDisk.meta.shutdownProbe, 42);
  assert(onDisk.levels[w.guild.id][w.user.id].voiceMs >= 120000, 'open voice session saved');
  w.cleanup();
});

test('/rst (text + slash) wipes coins and levels for every member', async () => {
  const w = await newWorld();
  w.register();
  const g = w.guild.id;
  const rec = w.app.levels.user(g, w.user.id);
  rec.messages = w.app.levels.math.requiredMessages(3);
  rec.level = 3;
  rec.rewardsGiven = ['level:1', 'level:2', 'level:3'];
  w.app.levels.save(g, w.user.id, rec);
  w.app.coins.set(g, w.user.id, 5000);
  w.app.coins.set(g, w.user2.id, 700);

  // Non-admin cannot reset.
  await cmd(w, w.user2, 'rst');
  assert(w.app.coins.balance(g, w.user.id) === 5000, 'non-admin rst is denied');

  // Admin runs it as text (".rst" and the typed "/rst" both work).
  const admin = w.admin || w.owner || w.user;
  await cmd(w, admin, '/rst');
  eq(w.app.coins.balance(g, w.user.id), 5000, 'bare .rst only warns; it no longer wipes immediately');
  assert(/rst confirm/.test(lastText(w)), 'warning explains the confirmation step');
  await cmd(w, admin, '.rst confirm');
  eq(w.app.coins.balance(g, w.user.id), 0, 'coins wiped');
  eq(w.app.coins.balance(g, w.user2.id), 0, 'every member coins wiped');
  const after = w.app.levels.user(g, w.user.id);
  eq([after.level, after.messages, after.rewardsGiven.length], [0, 0, 0], 'levels wiped');
  assert(
    fs.readdirSync(path.join(w.dir, 'backups')).some((f) => f.startsWith('milan-db.json.pre-rst-')),
    'a pre-reset data backup is saved',
  );
  w.cleanup();
});

test('/rst slash asks for confirmation and respects it', async () => {
  const w = await newWorld();
  const g = w.guild.id;
  w.app.coins.set(g, w.user.id, 250);
  let i = w.interaction('chat', {
    commandName: 'rst',
    member: w.admin,
    user: w.admin.user,
    options: {},
    channel: w.chat,
  });
  await act(w, i);
  eq(i.last().embeds[0].data.title, 'Confirm Reset?', 'slash rst asks first');
  eq(w.app.coins.balance(g, w.user.id), 250, 'nothing wiped before confirmation');
  let b = w.interaction('button', {
    customId: `confirm:rst:yes:${w.admin.id}`,
    user: w.user2.user,
    member: w.user2,
    channel: w.chat,
  });
  await act(w, b);
  assert(/Only the member who ran the command/.test(b.last().content));
  eq(w.app.coins.balance(g, w.user.id), 250, 'another member cannot confirm');
  b = w.interaction('button', {
    customId: `confirm:rst:no:${w.admin.id}`,
    user: w.admin.user,
    member: w.admin,
    channel: w.chat,
  });
  await act(w, b);
  eq(b.last().content, 'Cancelled.');
  eq(w.app.coins.balance(g, w.user.id), 250, 'cancel keeps balances');
  b = w.interaction('button', {
    customId: `confirm:rst:yes:${w.admin.id}`,
    user: w.admin.user,
    member: w.admin,
    channel: w.chat,
  });
  await act(w, b);
  assert(b.last().content.includes('Reset coins and levels'), 'confirmed reset reports the result');
  eq(w.app.coins.balance(g, w.user.id), 0, 'confirmed reset wipes balances');
  assert(
    fs.readdirSync(path.join(w.dir, 'backups')).some((f) => f.startsWith('milan-db.json.pre-rst-')),
    'pre-reset backup saved',
  );
  w.cleanup();
});

test('tickets: concurrent open, close permission and double-confirm guards', async () => {
  const w = await newWorld();
  const a = w.interaction('select', {
    customId: 'ticket:select',
    user: w.user.user,
    member: w.user,
    values: ['support'],
    channel: w.ch('ticketPanel'),
  });
  const b = w.interaction('select', {
    customId: 'ticket:select',
    user: w.user.user,
    member: w.user,
    values: ['support'],
    channel: w.ch('ticketPanel'),
  });
  await Promise.all([act(w, a), act(w, b)]);
  eq(w.created.length, 1, 'only one ticket channel is created for two fast selections');
  assert(
    [a, b].some((i) => /already have an open ticket/i.test(i.last()?.content || '')),
    'the second request is rejected',
  );
  const ch = w.created[0];

  // A non-participant cannot ask to close or force a close.
  let i = await btn(w, 'ticket:close', w.user2, ch);
  eq(i.last().content, "You don't have permission!");
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'open');
  i = await btn(w, 'ticket:closeconfirm', w.user2, ch);
  eq(i.last().content, "You don't have permission!");
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'open');

  // Two concurrent confirmations must close/log/delete exactly once.
  const c1 = w.interaction('button', {
    customId: 'ticket:closeconfirm',
    user: w.user.user,
    member: w.user,
    channel: ch,
    message: w.lastSent(ch.id)?.message,
  });
  const c2 = w.interaction('button', {
    customId: 'ticket:closeconfirm',
    user: w.admin.user,
    member: w.admin,
    channel: ch,
    message: w.lastSent(ch.id)?.message,
  });
  await Promise.all([act(w, c1), act(w, c2)]);
  const titles = w.sentTo(w.config.channels.ticketLogs).map((s) => s.payload.embeds[0].data.title);
  eq(titles.filter((t) => t === 'Ticket Closed').length, 1, 'double confirm logs one close');
  await w.sleep(80);
  eq(w.channelsDeleted.filter((id) => id === ch.id).length, 1, 'channel deleted once');
  eq(titles.filter((t) => t === 'Ticket Deleted').length, 0);
  const after = w.sentTo(w.config.channels.ticketLogs).map((s) => s.payload.embeds[0].data.title);
  eq(after.filter((t) => t === 'Ticket Deleted').length, 1, 'one delete log');
  eq(w.store.getPath(`tickets.${ch.id}`), undefined);
  w.cleanup();
});

test('tickets: remove only accepts participants explicitly added to the ticket', async () => {
  const w = await newWorld();
  await ticketOpen(w, w.user, 'support');
  const ch = w.created[0];
  const removeModal = (id) =>
    w.interaction('modal', {
      customId: 'ticket:removemodal',
      user: w.admin.user,
      member: w.admin,
      channel: ch,
      fields: { userId: id },
    });
  for (const bad of [w.config.roles.support, w.guild.id, w.app.client.user.id, w.config.roles.admin]) {
    const rm = removeModal(bad);
    await act(w, rm);
    assert(/not added to this ticket/i.test(rm.last().content), `rejects ${bad}`);
    assert(!ch.overwriteEdits.some((e) => e.id === bad), `no overwrite edit for ${bad}`);
  }
  const add = w.interaction('modal', {
    customId: 'ticket:addmodal',
    user: w.admin.user,
    member: w.admin,
    channel: ch,
    fields: { userId: `<@${w.user2.id}>` },
  });
  await act(w, add);
  eq(w.store.getPath(`tickets.${ch.id}.added`), [w.user2.id]);
  const rm = removeModal(w.user2.id);
  await act(w, rm);
  assert(
    ch.overwriteEdits.some((e) => e.id === w.user2.id && e.perms.ViewChannel === null),
    'added member removed',
  );
  eq(w.store.getPath(`tickets.${ch.id}.added`), []);
  w.cleanup();
});

test('tickets: transcript paginates past 100 messages and escapes HTML', async () => {
  const w = await newWorld();
  await ticketOpen(w, w.user, 'support');
  const ch = w.created[0];
  for (let n = 1; n <= 118; n += 1) w.say(w.user, ch, `history message ${n}`);
  w.say(w.user, ch, 'payload <script>alert("xss")</script> & "quoted"');
  const total = ch.messageStore.size;
  assert(total > 100, `ticket has more than one transcript page (${total})`);
  const i = await btn(w, 'ticket:transcript', w.admin, ch);
  const files = i.last().files || [];
  const txt = files.find((f) => f.name.endsWith('.txt'));
  const html = files.find((f) => f.name.endsWith('.html'));
  assert(txt && html, 'both txt and html transcripts are attached');
  const text = String(txt.attachment);
  const page = String(html.attachment);
  assert(text.includes(`Messages: ${total}`), 'message count includes every page');
  assert(
    text.includes('history message 1') && text.includes('history message 118'),
    'oldest and newest messages both present',
  );
  assert(
    page.includes('history message 1') && page.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'),
    'html transcript is escaped',
  );
  assert(!page.includes('<script>alert'), 'raw script tag never appears');
  assert(page.includes('&amp; &quot;quoted&quot;'), 'ampersands and quotes escaped');
  w.cleanup();
});

test('tickets: closed ticket deletion survives a restart; activity postpones auto-expiry', async () => {
  const w = await newWorld();
  await ticketOpen(w, w.user, 'support');
  const ch = w.created[0];
  const record = w.app.tickets.get(ch.id);
  record.status = 'closed';
  record.closedBy = w.admin.id;
  record.closedAt = Date.now() - 60000;
  record.deleteAt = Date.now() - 1000;
  w.app.tickets.records.set(ch.id, record);
  w.app.tickets.clearTimers();
  w.app.tickets.restoreDeleteTimers();
  await w.sleep(120);
  assert(w.channelsDeleted.includes(ch.id), 'closed ticket deleted after restart restore');
  eq(w.store.getPath(`tickets.${ch.id}`), undefined, 'closed record removed');
  const titles = w.sentTo(w.config.channels.ticketLogs).map((s) => s.payload.embeds[0].data.title);
  assert(titles.includes('Ticket Deleted'), 'deletion logged after restart');

  // Activity keeps an open ticket alive past its original expiry time.
  w.app.config.tickets.autoDeleteAfterHours = 0.0004; // 1.44s
  await ticketOpen(w, w.user2, 'support');
  const ch2 = w.created.at(-1);
  await w.sleep(800);
  w.app.tickets.noteMessage({
    id: 'note',
    channelId: ch2.id,
    member: w.user2,
    author: w.user2.user,
    content: 'still here',
  });
  await w.sleep(900);
  assert(
    w.app.tickets.get(ch2.id) && w.app.tickets.get(ch2.id).status === 'open',
    'active ticket stays open past original expiry',
  );
  await w.sleep(1000);
  assert(w.channelsDeleted.includes(ch2.id), 'inactive ticket expires after the inactivity window');
  w.cleanup();
});

test('tickets: legacy records migrate once with a pre-migration backup', async () => {
  const w = await newWorld();
  const legacy = {
    channelId: '123456789012345678',
    channelName: 'support-old',
    guildId: w.guild.id,
    userId: w.user.id,
    type: 'support',
    number: 9,
    status: 'open',
    claimedBy: null,
    escalated: false,
    added: [w.user2.id, w.user2.id],
    createdAt: Date.now() - 60000,
  };
  const v2Record = {
    schemaVersion: 2,
    channelId: '123456789012345679',
    channelName: 'support-v2',
    guildId: w.guild.id,
    userId: w.user.id,
    type: 'support',
    number: 10,
    status: 'closed',
    closedBy: w.admin.id,
    closedAt: Date.now() - 1000,
    createdAt: Date.now() - 2000,
    lastActivityAt: Date.now() - 1500,
    legacyExtra: 'preserved',
  };
  w.store.setPath('tickets.123456789012345679', v2Record);
  w.store.setPath('tickets.123456789012345678', legacy);
  w.store.flush();
  const bdir = path.join(w.dir, 'backups');
  const before = fs.readdirSync(bdir).length;
  const res = w.app.tickets.migrateRecords();
  eq(res.changed, 2);
  assert(res.backup && res.backup.includes('.pre-ticket-migration-'), 'pre-migration backup created');
  const rec = w.store.getPath('tickets.123456789012345678');
  eq(rec.schemaVersion, 3);
  eq(rec.channelId, '123456789012345678');
  eq(rec.added, [w.user2.id]);
  eq(rec.lastActivityAt, rec.createdAt);
  eq(rec.lastStaffActivityAt, null);
  eq([rec.priority, rec.locked, rec.reopenCount, rec.rating], ['normal', false, 0, null]);
  eq(rec.notes, []);
  const upgraded = w.store.getPath('tickets.123456789012345679');
  eq(upgraded.schemaVersion, 3);
  eq(upgraded.priority, 'normal');
  eq(upgraded.legacyExtra, 'preserved');
  eq(upgraded.lastActivityAt, v2Record.lastActivityAt);
  const saved = JSON.parse(fs.readFileSync(res.backup, 'utf8'));
  eq(saved.tickets['123456789012345678'].schemaVersion, undefined, 'backup holds the pre-migration legacy record');
  eq(saved.tickets['123456789012345679'].schemaVersion, 2, 'backup holds the pre-migration v2 record');
  eq(fs.readdirSync(bdir).length, before + 1);
  const again = w.app.tickets.migrateRecords();
  eq(again.changed, 0);
  eq(again.backup, null);
  eq(fs.readdirSync(bdir).length, before + 1, 'no extra backup when nothing changes');
  w.cleanup();
});

test('tickets: messageCreate refreshes activity and reopen keeps the original createdAt', async () => {
  const w = await newWorld();
  w.app.config.tickets.deleteOnClose = false;
  await ticketOpen(w, w.user, 'support');
  const ch = w.created[0];
  const rec = w.app.tickets.get(ch.id);
  const stale = Date.now() - 24 * 3600 * 1000;
  rec.lastActivityAt = stale;
  rec.updatedAt = stale;
  w.app.tickets.records.set(ch.id, rec);
  const m = w.say(w.user, ch, 'still here');
  await messageCreate.execute(w.app, m);
  const afterUser = w.app.tickets.get(ch.id);
  assert(afterUser.lastActivityAt > stale, 'messageCreate updates the ticket activity clock');
  eq(afterUser.lastUserActivityAt, afterUser.lastActivityAt);
  eq(afterUser.lastStaffActivityAt, null);
  const adminMsg = w.say(w.admin, ch, 'on it');
  await messageCreate.execute(w.app, adminMsg);
  const afterStaff = w.app.tickets.get(ch.id);
  assert(afterStaff.lastStaffActivityAt >= afterStaff.lastActivityAt, 'staff message stamps staff activity');
  eq(afterStaff.lastUserActivityAt, afterUser.lastUserActivityAt, 'staff message does not count as user activity');

  await btn(w, 'ticket:close', w.admin, ch);
  await btn(w, 'ticket:closeconfirm', w.admin, ch);
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'closed');
  const createdAt = w.store.getPath(`tickets.${ch.id}.createdAt`);
  const closedAt = w.store.getPath(`tickets.${ch.id}.closedAt`);
  assert(closedAt >= createdAt);
  await w.sleep(20);
  const m2 = await cmd(w, w.admin, '.reopen', { channel: ch });
  assert(m2.reactionsAdded.length === 1, 'reopen command succeeded');
  const reopened = w.store.getPath(`tickets.${ch.id}`);
  eq(reopened.status, 'open');
  eq(reopened.createdAt, createdAt, 'reopen keeps the original creation time');
  assert(reopened.reopenedAt >= closedAt, 'reopen timestamp recorded');
  eq([reopened.closedBy, reopened.closedAt, reopened.deleteAt, reopened.autoDeleted], [null, null, null, false]);
  assert(reopened.lastActivityAt >= reopened.reopenedAt, 'reopen restarts the inactivity clock');
  assert(ch.overwriteEdits.at(-1).perms.SendMessages === true, 'reopened channel is writable again');
  w.cleanup();
});

test('tickets: staff priority, notes, lock/unlock and claim transfer', async () => {
  const w = await newWorld();
  await ticketOpen(w, w.user, 'support');
  const ch = w.created[0];
  const get = (field) => w.store.getPath(`tickets.${ch.id}.${field}`);

  await cmd(w, w.user, '.tpriority high', { channel: ch });
  assert(/permission/.test(lastText(w, ch)));
  eq(get('priority'), 'normal');
  await cmd(w, w.admin, '.tpriority high', { channel: ch });
  eq(get('priority'), 'high');
  assert(/changed from \*\*normal\*\* to \*\*high\*\*/i.test(lastText(w, ch)));
  await cmd(w, w.admin, '.tpriority urgent', { channel: ch });
  eq(get('priority'), 'urgent');
  await cmd(w, w.admin, '.tpriority bogus', { channel: ch });
  assert(/low, normal, high, urgent/.test(lastText(w, ch)));
  eq(get('priority'), 'urgent');
  await cmd(w, w.admin, '.tpriority urgent', { channel: ch });
  assert(/already/i.test(lastText(w, ch)));

  await cmd(w, w.user, '.tnote add sneaky', { channel: ch });
  assert(/permission/.test(lastText(w, ch)));
  await cmd(w, w.admin, '.tnote add Check order #123', { channel: ch });
  const notes = get('notes');
  eq(notes.length, 1);
  eq(notes[0].text, 'Check order #123');
  eq(notes[0].by, w.admin.id);
  assert(notes[0].at > 0);
  await cmd(w, w.admin, '.tnote list', { channel: ch });
  assert(lastText(w, ch).includes('Check order #123'));
  await cmd(w, w.admin, '.tnote add Second note', { channel: ch });
  await cmd(w, w.admin, '.tnote remove 1', { channel: ch });
  eq(
    get('notes').map((n) => n.text),
    ['Second note'],
  );
  await cmd(w, w.admin, '.tnote clear', { channel: ch });
  eq(get('notes'), []);

  await cmd(w, w.user, '.tlock', { channel: ch });
  assert(/permission/.test(lastText(w, ch)));
  await cmd(w, w.admin, '.tlock', { channel: ch });
  eq(get('locked'), true);
  eq(ch.overwriteEdits.at(-1), { id: w.user.id, perms: { SendMessages: false } });
  await cmd(w, w.admin, '.tlock', { channel: ch });
  assert(/already locked/i.test(lastText(w, ch)));
  await cmd(w, w.admin, '.tunlock', { channel: ch });
  eq(get('locked'), false);
  eq(ch.overwriteEdits.at(-1), { id: w.user.id, perms: { SendMessages: true } });
  await cmd(w, w.admin, '.tunlock', { channel: ch });
  assert(/not locked/i.test(lastText(w, ch)));

  await btn(w, 'ticket:claim', w.admin, ch);
  const staff2 = w.makeMember('100000000000000099', { name: 'Staff2', roleIds: [w.config.roles.support] });
  await cmd(w, w.admin, `.ttransfer <@${w.user.id}>`, { channel: ch });
  assert(/not ticket staff/i.test(lastText(w, ch)));
  await cmd(w, w.user, `.ttransfer <@${staff2.id}>`, { channel: ch });
  assert(/permission/.test(lastText(w, ch)));
  eq(get('claimedBy'), w.admin.id);
  await cmd(w, w.admin, `.ttransfer <@${staff2.id}>`, { channel: ch });
  eq(get('claimedBy'), staff2.id);
  assert(/Transferred the claim/i.test(lastText(w, ch)));
  await cmd(w, w.admin, `.ttransfer <@${staff2.id}>`, { channel: ch });
  assert(/Already claimed/i.test(lastText(w, ch)));
  const titles = w.sentTo(w.config.channels.ticketLogs).map((s) => s.payload.embeds[0].data.title);
  for (const title of [
    'Ticket Priority Changed',
    'Ticket Note Added',
    'Ticket Note Removed',
    'Ticket Notes Cleared',
    'Ticket Locked',
    'Ticket Unlocked',
    'Ticket Claim Transferred',
  ]) {
    assert(titles.includes(title), `logs ${title}`);
  }
  w.cleanup();
});

test('tickets: blacklist, category override, statistics and closed-ticket rating', async () => {
  const w = await newWorld();
  w.app.config.tickets.deleteOnClose = false;

  await cmd(w, w.user, `.tblacklist add ${w.user2.id} spam`, { channel: w.chat });
  assert(/permission/.test(lastText(w, w.chat)));
  eq(w.app.tickets.isBlacklisted(w.guild.id, w.user2.id), false);
  await cmd(w, w.admin, `.tblacklist add <@${w.user2.id}> spam`, { channel: w.chat });
  eq(w.app.tickets.isBlacklisted(w.guild.id, w.user2.id), true);
  const countBefore = (w.created || []).length;
  const denied = await ticketOpen(w, w.user2, 'support');
  assert(/cannot open tickets/i.test(denied.last().content), `blacklisted member refused: ${denied.last().content}`);
  assert(/spam/.test(denied.last().content), 'the blacklist reason is shown');
  eq((w.created || []).length, countBefore, 'no channel is created for a blacklisted member');
  await cmd(w, w.admin, '.tblacklist list', { channel: w.chat });
  assert(lastText(w, w.chat).includes(w.user2.id));
  assert(/spam/.test(lastText(w, w.chat)));
  await cmd(w, w.admin, `.tblacklist remove <@${w.user2.id}>`, { channel: w.chat });
  eq(w.app.tickets.isBlacklisted(w.guild.id, w.user2.id), false);
  await cmd(w, w.admin, `.tblacklist remove <@${w.user2.id}>`, { channel: w.chat });
  assert(/not blacklisted/i.test(lastText(w, w.chat)));

  const cat = w.makeChannel('600000000000000009', { name: 'tickets-cat', type: 4 });
  await cmd(w, w.user, `.tcategory <#${cat.id}>`, { channel: w.chat });
  assert(/permission/.test(lastText(w, w.chat)));
  await cmd(w, w.admin, `.tcategory <#${cat.id}>`, { channel: w.chat });
  eq(w.store.getPath('settings.channels.ticketCategory'), cat.id);
  await cmd(w, w.admin, `.tcategory <#${w.chat.id}>`, { channel: w.chat });
  assert(/category channel/i.test(lastText(w, w.chat)));
  eq(w.store.getPath('settings.channels.ticketCategory'), cat.id);
  await cmd(w, w.admin, '.tcategory reset', { channel: w.chat });
  eq(w.store.getPath('settings.channels.ticketCategory'), undefined);
  await cmd(w, w.admin, `.tcategory <#${cat.id}>`, { channel: w.chat });

  await ticketOpen(w, w.user, 'support');
  const ch = w.created.at(-1);
  eq(ch.createOpts.parent, cat.id);
  eq(w.store.getPath(`ticketStats.${w.guild.id}.opened`), 1);

  await btn(w, 'ticket:claim', w.admin, ch);
  await btn(w, 'ticket:close', w.admin, ch);
  await btn(w, 'ticket:closeconfirm', w.admin, ch);
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'closed');
  eq(w.store.getPath(`tickets.${ch.id}.claimedBy`), w.admin.id);
  eq(w.store.getPath(`ticketStats.${w.guild.id}.byStaff.${w.admin.id}`), { claimed: 1, closed: 1 });
  eq(w.store.getPath(`ticketStats.${w.guild.id}.closed`), 1);
  eq(w.store.getPath(`ticketStats.${w.guild.id}.byType.support.opened`), 1);
  eq(w.store.getPath(`ticketStats.${w.guild.id}.byType.support.closed`), 1);

  const dm = w.sentTo(`dm:${w.user.id}`).at(-1);
  const buttons = dm?.payload?.components?.[0]?.toJSON().components || [];
  eq(
    buttons.map((b) => b.label),
    ['1', '2', '3', '4', '5'],
    'closed DM offers a 1-5 rating',
  );
  const rateId = buttons[4].custom_id;
  assert(rateId.startsWith('ticket:rate:'), rateId);
  let ri = w.interaction('button', { customId: rateId, user: w.user2.user, member: w.user2 });
  await act(w, ri);
  assert(/only the ticket opener can rate/i.test(ri.last().content), 'only the owner can rate');
  eq(w.store.getPath(`ticketStats.${w.guild.id}.ratings.count`, 0), 0);
  ri = w.interaction('button', { customId: rateId, user: w.user.user, member: w.user });
  await act(w, ri);
  assert(/5\/5/.test(ri.last().content));
  eq(w.store.getPath(`ticketStats.${w.guild.id}.ratings.count`), 1);
  eq(w.store.getPath(`ticketStats.${w.guild.id}.ratings.total`), 5);
  eq(w.store.getPath(`tickets.${ch.id}.rating.stars`), 5);
  const again = w.interaction('button', { customId: rateId, user: w.user.user, member: w.user });
  await act(w, again);
  assert(/already rated this ticket/i.test(again.last().content), `already rated: ${again.last().content}`);
  eq(w.store.getPath(`ticketStats.${w.guild.id}.ratings.count`), 1);
  w.store.setPath('ticketRatings.deadbeef', { userId: w.user.id, expiresAt: Date.now() - 1 });
  eq(w.app.tickets.pruneRatingTokens(), 1);
  eq(w.store.getPath('ticketRatings.deadbeef'), undefined);

  await cmd(w, w.user, '.tstats', { channel: w.chat });
  assert(/permission/.test(lastText(w, w.chat)));
  await cmd(w, w.admin, '.tstats', { channel: w.chat });
  const statsEmbed = JSON.stringify(w.lastSent(w.chat.id).payload.embeds[0].data);
  assert(/ticket statistics|إحصائيات/.test(statsEmbed), `stats card: ${statsEmbed.slice(0, 200)}`);
  assert(/Support|دعم فني|مساعده/.test(statsEmbed), `stats names the type: ${statsEmbed.slice(0, 300)}`);
  assert(statsEmbed.includes('5.00/5'));
  assert(statsEmbed.includes(String(w.admin.id)));
  w.cleanup();
});

test('tickets: inactive reminder fires before auto-delete', async () => {
  const w = await newWorld();
  w.app.config.tickets.autoDeleteAfterHours = 0.0005; // 1.8s
  w.app.config.tickets.reminderAfterHours = 0.00025; // 0.9s
  await ticketOpen(w, w.user, 'support');
  const ch = w.created[0];
  assert(!w.app.tickets.get(ch.id).reminderSentAt);
  await w.sleep(1150);
  const reminder = w.lastSent(ch.id)?.payload?.content || '';
  assert(/No reply/i.test(reminder) && /closes automatically/i.test(reminder), `reminder content: ${reminder}`);
  assert(w.app.tickets.get(ch.id)?.reminderSentAt > 0, 'reminder timestamp saved');
  eq(w.app.tickets.get(ch.id).status, 'open', 'reminder does not close the ticket');
  await w.sleep(1000);
  assert(w.channelsDeleted.includes(ch.id), 'ticket still auto-deletes after the inactivity window');
  eq(w.app.tickets.get(ch.id), undefined);
  w.cleanup();
});

test('tickets R2-R5: panel 4/3 options, /staff gate, invalid partner link, no-expiry partner', async () => {
  const w = await newWorld();
  let panel = await w.app.tickets.panelPayload();
  const panelIds = (payload) => {
    const ids = [];
    const walk = (node) => {
      const j = node.toJSON ? node.toJSON() : node;
      if (j.type === 3) ids.push(j.custom_id);
      (j.components || []).forEach(walk);
    };
    payload.components.forEach(walk);
    return ids;
  };
  const panelValues = (payload) => {
    let values = [];
    const walk = (node) => {
      const j = node.toJSON ? node.toJSON() : node;
      if (j.type === 3) values = j.options.map((o) => o.value);
      (j.components || []).forEach(walk);
    };
    payload.components.forEach(walk);
    return values;
  };
  eq(panelIds(panel), ['ticket:select'], 'one select on the panel');
  eq(
    panelValues(panel),
    ['support', 'female_verification', 'partner'],
    'one option per ticket type, in order',
  );
  const panelJsonR = JSON.stringify(panel.components.map((c) => c.toJSON()));
  assert(panelJsonR.includes('Tickets'), 'the panel names itself');
  eq((panel.files || []).map((f) => f.name), ['glory-banner.jpg'], 'the banner rides above the select');
  const slash = async (name, member, options) => {
    const i = w.interaction('chat', { commandName: name, member, user: member.user, options, channel: w.chat });
    await act(w, i);
    return i;
  };
  let r = await slash('staff', w.user, { sub: 'on' });
  eq(r.last().content, "You don't have permission!");
  const ownerLike = w.makeMember(w.guild.ownerId, { name: 'Owner' });
  r = await slash('staff', ownerLike, { sub: 'on' });
  assert(/OPEN/.test(r.last().content));
  eq(w.app.settings.staffApplicationsOpen, true);
  panel = await w.app.tickets.panelPayload();
  eq(
    panelValues(panel),
    ['support', 'staff', 'female_verification', 'partner'],
    'the staff type joins the panel while applications are open',
  );
  const optionLabels = [];
  const walkOpts = (node) => {
    const j = node.toJSON ? node.toJSON() : node;
    if (j.type === 3) j.options.forEach((o) => optionLabels.push(o));
    (j.components || []).forEach(walkOpts);
  };
  panel.components.forEach(walkOpts);
  assert(
    optionLabels.every((o) => typeof o.label === 'string' && o.label.length > 0),
    'every option carries its label',
  );
  assert(
    optionLabels.every((o) => o.emoji && (o.emoji.id || o.emoji.name)),
    `every option carries its emoji: ${JSON.stringify(optionLabels)}`,
  );
  await slash('staff', ownerLike, { sub: 'off' });
  eq(w.app.settings.staffApplicationsOpen, false);
  const stale = await ticketOpen(w, w.user, 'staff');
  assert(/staff applications are closed/i.test(String(stale.last().content || '')), `staff type refused while closed: ${stale.last()?.content}`);
  eq((w.created || []).filter((c) => String(c.createOpts?.name || '').startsWith('staff-')).length, 0);
  const before = (w.created || []).length;
  const sel = await ticketOpen(w, w.user, 'partner');
  eq(sel.last().type, 'modal');
  const bad = w.interaction('modal', {
    customId: 'ticket:partnermodal',
    user: w.user.user,
    member: w.user,
    channel: w.ch('ticketPanel'),
    fields: { server_name: 'X', server_link: 'http://discord.gg/evil', members: '10', active: 'yes' },
  });
  await act(w, bad);
  assert(/server link is not valid/i.test(String(bad.last().content || '')));
  eq((w.created || []).length, before, 'no channel created for invalid link');
  const bad2 = w.interaction('modal', {
    customId: 'ticket:partnermodal',
    user: w.user.user,
    member: w.user,
    channel: w.ch('ticketPanel'),
    fields: { server_name: 'X', server_link: 'https://discord.gg/ok', members: '-5', active: 'yes' },
  });
  await act(w, bad2);
  assert(/whole number/i.test(String(bad2.last().content || '')));
  eq((w.created || []).length, before);
  const okm = w.interaction('modal', {
    customId: 'ticket:partnermodal',
    user: w.user.user,
    member: w.user,
    channel: w.ch('ticketPanel'),
    fields: { server_name: 'Glory', server_link: 'https://discord.gg/ok', members: '10', active: 'yes' },
  });
  await act(w, okm);
  const pch = (w.created || []).at(-1);
  assert(String(pch.createOpts.name).startsWith('partner-'));
  eq(w.app.tickets.expireTimers.has(pch.id), false, 'partner has no auto-expiry timer');
  w.cleanup();
});
run('integration tests');
