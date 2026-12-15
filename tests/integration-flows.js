'use strict';

// Integration flows over the in-memory Discord world: commands, moderation, tickets, panels, voice, slash, startup.
const fs = require('fs');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const messageCreate = require('../src/events/messageCreate');
const interactionCreate = require('../src/events/interactionCreate');
const ready = require('../src/events/ready');
const { encodeControl } = require('../src/music/remoteAdapter');
const { helpPages } = require('../src/commands/general');
const { definitions } = require('../src/slash');
const { shutdown } = require('../index');
const { NOT_OWNER_TEXT } = require('../src/moderation/roleMenu');
const afk = require('../src/systems/afk');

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
const newWorld = async (opts) => {
  const w = createWorld(opts);
  await w.loadEmojis();
  return w;
};

test('text command registry: every command, alias and access rule', async () => {
  const w = await newWorld();
  const r = w.app.registry;
  const names = ['help', 'a', 'ban', 'unban', 'كيك', 'تايم', 'انتايم', 'وارن', 'ورنات', 'انوارن', 'وارن كلو', 'سوفت', 'مسح', 'ق', 'ف', 'سلو', 'اخفي', 'اظهر', 'say', 'embed', 'رول', 'شيل', 'nick', 'reopen', 'tct', 'clr', 'panels', 'games', 'p', 'lvl', 'rst', 'wlc', 'setprefix', 'autorole', 'welcome', 'logs', 'joinvc', 'tst', 'tstdel', 'tvpanel', 'leavevc', 'rules', 'bost', 'top', 'i'];
  for (const n of names) assert(r.get(n), `command ${n}`);
  eq(r.list.length, names.length, 'no extra commands');
  const aliases = { say: ['say!'], رول: ['rol', 'r', 'role'], شيل: ['remove-role', 'roleremove'], nick: ['nickname', 'نك'], clr: ['color'], panels: ['allpanels'], p: ['picture'], lvl: ['lv2'], joinvc: ['join'] };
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

test('help: single categorized embed like the reference, details by name', async () => {
  const w = await newWorld();
  const pages = helpPages(w.app, w.app.registry);
  eq(pages.length, 1, 'one help page');
  assert(pages[0].description.includes('Prefix: `.`'), 'prefix line');
  assert(pages[0].description.includes('Use `.help <command>` for details'));
  for (const c of w.app.registry.list) {
    assert(pages[0].description.includes(`\`.${c.name}\``), `help lists .${c.name}`);
  }
  assert(pages[0].description.includes('`.afk`'), 'afk listed under General');
  assert(pages[0].description.includes('`رانك`'), 'rank word listed');

  const m = await cmd(w, w.user, '.help');
  const sent = w.lastSent(w.chat.id).payload;
  assert(sent.embeds[0].data.title.includes('Commands'), `help title: ${sent.embeds[0].data.title}`);
  assert(sent.embeds[0].data.description.includes('**General**'));
  assert(sent.embeds[0].data.description.includes('**Moderation**'));
  assert(!sent.components, 'no pagination buttons on the single embed');
  eq(m.reactionsAdded.length, 1);
  assert(m.reactionsAdded[0].includes('1580923175489896448'), 'success emoji');

  await cmd(w, w.user, '.help ban');
  const detail = w.lastSent(w.chat.id).payload.embeds[0].data;
  eq(detail.title, '.ban');
  assert(detail.description.length > 0, 'detail description present');
  assert(detail.fields.some((f) => f.name === 'Usage'));

  await cmd(w, w.user, '.help nosuchcmd');
  eq(lastText(w), 'Unknown command!');
  w.cleanup();
});

test('prefix, mention prefix, no-prefix, unknown command cleanup, user messages never deleted', async () => {
  const w = await newWorld();
  const a = await cmd(w, w.user, '.nonsense');
  eq(lastText(w), 'Unknown command!');
  const unknownMsg = w.lastSent(w.chat.id).message;
  const b = await cmd(w, w.user, '<@900000000000000001> help');
  assert(b.reactionsAdded.length === 1, 'mention prefix runs help');
  const c = await cmd(w, w.user, 'help');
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
  m = await cmd(w, w.mod, `.ban <@${w.user2.id}>`);
  eq(lastText(w), "You don't have permission!");
  w.botPerms.add('BanMembers');
  const guildBan = w.guild.members.ban;
  w.guild.members.ban = async () => { throw new Error('boom'); };
  m = await cmd(w, w.mod, `.ban <@${w.user2.id}>`);
  assert(/failed/.test(lastText(w)) && m.reactionsAdded.length === 0, 'API failure -> no success reaction');
  w.guild.members.ban = guildBan;
  m = await cmd(w, w.mod, '.ban');
  assert(/Mention a member/.test(lastText(w)));
  const first = await cmd(w, w.mod, '.help');
  const again = w.say(w.mod, w.chat, '.help');
  await messageCreate.execute(w.app, again);
  assert(/Please wait/.test(lastText(w)) && again.reactionsAdded.length === 0, 'cooldown');
  void first;
  w.cleanup();
});

test('moderation commands: ban/unban/kick/timeout/untimeout/warn flow/softban + moderation logs', async () => {
  const w = await newWorld();
  const u = w.user2;
  const logs = () => w.sentTo(w.config.channels.moderationLogs).map((s) => s.payload.embeds[0].data);
  let m = await cmd(w, w.mod, `.ban <@${u.id}> being rude`);
  assert(w.bans.has(u.id) && m.reactionsAdded.length === 1);
  const log = logs().at(-1);
  eq(log.fields.map((f) => f.name), ['Moderator', 'Target', 'Command', 'Reason', 'Channel', 'Time']);
  eq(log.fields[3].value, 'being rude');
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
  const manualTimeouts = u.calls.filter((c) => c[0] === 'timeout').length;
  eq(manualTimeouts, 8, 'the earlier .تايم commands (incl. untimeout) are the only timeouts so far');
  eq(u.calls.filter((c) => c[0] === 'timeout').length, manualTimeouts, 'two warnings never time out');
  // Every 3rd warning (3, 6, ...) auto-times-out for one hour — checked on a
  // separate member so the main warn flow below keeps its own counts.
  const thrice = w.makeMember('100000000000000061', { name: 'Thrice' });
  const timeouts = () => thrice.calls.filter((c) => c[0] === 'timeout').length;
  await cmd(w, w.mod, `.وارن <@${thrice.id}> a`);
  await cmd(w, w.mod, `.وارن <@${thrice.id}> b`);
  eq(timeouts(), 0, 'two warnings never time out');
  await cmd(w, w.mod, `.وارن <@${thrice.id}> c`);
  eq(timeouts(), 1, 'the 3rd warning auto-times-out for 1 hour');
  eq(thrice.calls.at(-1)[1], 3600000, 'the auto timeout is exactly one hour');
  await cmd(w, w.mod, `.وارن <@${thrice.id}> d`);
  eq(timeouts(), 1, 'the 4th warning does not time out again');
  await cmd(w, w.mod, `.وارن <@${thrice.id}> e`);
  await cmd(w, w.mod, `.وارن <@${thrice.id}> f`);
  eq(timeouts(), 2, 'the 6th warning times out again');
  await cmd(w, w.mod, `.ورنات <@${u.id}>`);
  assert(w.lastSent(w.chat.id).payload.embeds[0].data.description.includes('second'));
  await cmd(w, w.mod, `.انوارن <@${u.id}> 1`);
  eq(w.store.getPath(`warnings.${w.guild.id}.${u.id}`).map((x) => x.reason), ['second']);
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
  assert(lastText(w) === 'Deleted 3 message(s).');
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
  let m = await cmd(w, w.user, `.رول <@${w.user2.id}> <@&${role}>`);
  eq(lastText(w), "You don't have permission!");
  m = await cmd(w, w.admin, `.رول <@${w.user2.id}> <@&${role}>`);
  assert(w.user2.roles.cache.has(role) && m.reactionsAdded.length === 1);
  const log = w.lastSent(w.config.channels.moderationLogs).payload.embeds[0].data;
  eq(log.title, 'Role Add');
  const before = w.sentTo(w.config.channels.moderationLogs).length;
  const oldRoles = new Map([...w.user2.roles.cache].filter(([id]) => id !== role));
  await require('../src/logs/events').handlers.guildMemberUpdate(w.app, { roles: { cache: oldRoles }, guild: w.guild }, { roles: { cache: w.user2.roles.cache }, guild: w.guild, id: w.user2.id });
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
  for (let i = 0; i < 30; i += 1) w.guild.roles.cache.set(`71000000000000${String(i).padStart(4, '0')}`, { id: `71000000000000${String(i).padStart(4, '0')}`, name: `Extra ${i}`, position: 1 + i / 100, managed: false, permissions: { bitfield: 0n } });
  await cmd(w, w.admin, `.رول <@${w.user2.id}>`);
  const sent = w.lastSent(w.chat.id);
  const [selectRow, buttonRow] = sent.payload.components.map((r) => r.toJSON());
  eq(selectRow.components.length, 1);
  eq(selectRow.components[0].options.length, 25);
  eq(selectRow.components[0].custom_id, `roleselect:rolepick:${w.user2.id}:${w.admin.id}:0`);
  const embedDesc = sent.payload.embeds[0].data.description;
  eq(embedDesc, `اختار رول\n<@${w.user2.id}>\nصفحة 1 من 3`);
  eq(buttonRow.components.map((b) => b.custom_id.split(':')[0]), ['rolepage', 'roleindicator', 'rolepage', 'roleclose']);
  eq([buttonRow.components[1].label, buttonRow.components[1].disabled], ['1/3', true]);
  const positions = selectRow.components[0].options.map((o) => w.guild.roles.cache.get(o.value).position);
  eq(positions, [...positions].sort((a, b) => b - a), 'sorted by position descending');
  assert(!selectRow.components[0].options.some((o) => ['700000000000000001', '700000000000000002', w.guild.id].includes(o.value)), 'managed / higher / everyone excluded');

  const nav = async (dir, page, user = w.admin) => {
    const i = w.interaction('button', { customId: `rolepage:${dir}:rolepick:${w.user2.id}:${w.admin.id}:${page}`, user: user.user, member: user, message: sent.message });
    await act(w, i);
    return i;
  };
  let i = await nav('next', 2);
  assert(i.last().components[0].toJSON().components[0].custom_id.endsWith(':0'), 'next wraps last -> first');
  i = await nav('prev', 0);
  assert(i.last().components[0].toJSON().components[0].custom_id.endsWith(':2'), 'prev wraps first -> last');
  i = await nav('next', 0, w.user);
  eq([i.last().content, i.last().flags], [NOT_OWNER_TEXT, 64]);

  const pick = (user, value) => w.interaction('select', { customId: selectRow.components[0].custom_id, user: user.user, member: user, values: [value], message: sent.message });
  const stranger = pick(w.user, '1566541164138594324');
  await act(w, stranger);
  eq(stranger.last().content, 'القائمة دي للي طلبها بس.');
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
  eq(remRow.options.map((o) => o.value), ['1566541164138594324', '700000000000000004']);
  eq(rem.payload.components.length, 2);
  eq(rem.payload.components[1].toJSON().components.length, 1, 'single page: close only');
  const rpick = w.interaction('select', { customId: remRow.custom_id, user: w.admin.user, member: w.admin, values: ['1566541164138594324'], message: rem.message });
  await act(w, rpick);
  assert(!w.user2.roles.cache.has('1566541164138594324'), 'roleremove removes');
  const close = w.interaction('button', { customId: `roleclose:roleremove:${w.user2.id}:${w.admin.id}`, user: w.admin.user, member: w.admin, message: rem.message });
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
  const m = await cmd(w, w.user, '!help');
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

test('welcome: .wlc sends the card to BOTH welcome rooms; join runs autorole + the card', async () => {
  const w = await newWorld();
  const m = await cmd(w, w.admin, '.wlc');
  assert(m.reactionsAdded.length === 1);
  // The same card goes to BOTH rooms: chat/firstWelcome (primary) and gifWelcome.
  eq(w.sentTo(w.config.channels.gifWelcome).length, 1, 'the same card also lands in the gif welcome room');
  const gif = w.sentTo(w.config.channels.firstWelcome);
  eq(gif.length, 1, 'one big welcome card in the chat room');
  const card = gif[0].payload;
  assert(card.files.length === 1);
  assert(card.files[0].name === 'welcome.gif', 'the card carries the gif');
  assert(card.flags & 32768, 'the welcome is a Components V2 card');
  assert(!card.content && (!card.embeds || !card.embeds.length), 'no classic content or embed');
  const cardJson = JSON.stringify(card.components[0].toJSON());
  assert(cardJson.includes('ωᥱℓᥴ𐐫꧑ᥱ'), 'the stylized header leads the card');
  assert(cardJson.includes('🌈'), 'the rainbow emoji follows the stylized header');
  assert(cardJson.indexOf('ωᥱℓᥴ𐐫꧑ᥱ') < cardJson.indexOf('Welcome'), 'the rest of the card comes after the stylized header');
  assert(cardJson.includes('Welcome') && cardJson.includes(`<@${w.admin.id}>`), 'header greets the member');
  assert(cardJson.includes('GLORY'), 'the header says GLORY (never Alpha)');
  assert(cardJson.includes(`https://cdn.test/avatar.png`), "the member's avatar sits on the right of the text");
  assert(cardJson.includes(`<#${w.config.channels.chat}>`), 'talk-here line uses the config chat channel');
  assert(cardJson.includes(`<#${w.config.channels.rules}>`), 'rules line uses the config rules channel');
  assert(cardJson.includes('members ·'), 'member count line');
  assert(cardJson.includes('"type":14') || cardJson.includes('"type": 14'), 'a divider separates the text from the gif');
  assert(cardJson.includes('attachment://welcome.gif'), 'the gif sits full width under the divider');
  eq(card.files[0].attachment.slice(0, 6).toString(), 'GIF89a');
  assert(!gif.some((m) => (m.payload.files || []).some((f) => f.name === 'welcome-after.png')), 'no banner under the gif welcome');
  w.register();
  w.app.store.setPath('settings.autoroleId', '1566541164138594324');
  const joiner = w.makeMember('100000000000000030', { name: 'Newbie' });
  w.client.emit('guildMemberAdd', joiner);
  await w.sleep(1500);
  assert(joiner.roles.cache.has('1566541164138594324'), 'autorole');
  eq(w.sentTo(w.config.channels.gifWelcome).length, 2, 'a join adds one more card to the gif room too');
  eq(w.sentTo(w.config.channels.firstWelcome).length, 2, 'a join adds exactly one more card');
  // Same member leaving/rejoining inside the minute: no second welcome.
  w.client.emit('guildMemberAdd', joiner);
  await w.sleep(400);
  eq(w.sentTo(w.config.channels.firstWelcome).length, 2, 'rejoin within a minute is not welcomed again');
  eq(w.sentTo(w.config.channels.gifWelcome).length, 2, 'rejoin does not repeat in the gif room either');
  assert(w.sentTo(w.config.channels.memberLogs).length >= 1, 'join log');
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
  const gif = w.sentTo(w.config.channels.firstWelcome);
  const inviteCard = gif[gif.length - 1].payload;
  const inviteJson = JSON.stringify(inviteCard.components[0].toJSON());
  assert(inviteJson.includes(`invite by <@${inviter.id}>`), 'welcome shows invite by with a real mention');
  assert(inviteCard.allowedMentions.users.includes(inviter.id), 'the inviter is pinged');
  const plainRoom = w.sentTo(w.config.channels.gifWelcome);
  eq(plainRoom.length, 1, 'the gif welcome room gets the same single card too');
  assert(!JSON.stringify(gif[gif.length - 1].payload.components[0].toJSON()).includes('undefined'), 'the card never leaks undefined');

  // .i works only inside the rank room.
  await cmd(w, w.user, '.i');
  assert(!w.lastSent(w.chat.id), '.i is ignored outside the rank room');
  const room = w.ch('rankRoom');
  await cmd(w, inviter, '.i', { channel: room });
  const out = w.lastSent(room.id).payload;
  assert(out.embeds[0].data.title.includes('Mission completed successfully!'), 'mission card');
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
  assert(w.lastSent(room.id).payload.embeds[0].data.description.includes('**7** member'), 'real lifetime invite total from Discord');

  // /all: denied for a normal member, works for an admin.
  let i = w.interaction('chat', { commandName: 'all', member: w.user, user: w.user.user, options: {}, channel: w.chat });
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
  assert(!w.sent.some((s) => s.channelId === w.config.channels.deletedMessages), 'relay deletions are not logged as deleted messages');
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
  assert(!out.embeds && JSON.stringify(out.components[0].toJSON()).includes(`<@${w.user.id}>`), 'rank mentions the member inside the cv2 container');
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
  const i = w.interaction('select', { customId: 'ticket:select', user: member.user, member, values: [type], channel: w.ch('ticketPanel') });
  await act(w, i);
  return i;
};
const btn = (w, customId, member, channel) => {
  const i = w.interaction('button', { customId, user: member.user, member, channel, message: w.lastSent(channel.id)?.message });
  return act(w, i).then(() => i);
};
const ids = (payload) => payload.components[0].toJSON().components.map((c) => c.custom_id);

test('tickets: Support flow create/claim/add/escalate/close/delete with ticketLogs', async () => {
  const w = await newWorld();
  const open = await ticketOpen(w, w.user, 'support');
  const ch = w.created[0];
  assert(open.responses.at(-1).content.includes(ch.id));
  eq(ch.createOpts.parent, w.config.channels.ticketCategory);
  assert(ch.createOpts.permissionOverwrites.some((o) => o.id === w.config.roles.support));
  const first = w.lastSent(ch.id).payload;
  eq(ids(first), ['ticket:close', 'ticket:claim', 'ticket:add', 'ticket:remove', 'ticket:escalate']);
  assert(first.components[0].toJSON().components.every((c) => !c.emoji), 'ticket buttons carry no emoji');
  eq(first.components.length, 2, 'second button row (Rename/Transcript)');
  const welcomeEmbed = first.embeds[0].data;
  assert(welcomeEmbed.title.includes('Ticket #0001'), `ticket embed title: ${welcomeEmbed.title}`);
  assert(welcomeEmbed.description.includes('ياريت تكتب مشكلتك كامله'), 'ticket instructions from the reference');
  assert(welcomeEmbed.fields.some((f) => f.value.includes(`<@${w.user.id}>`)), 'requester field');
  assert(welcomeEmbed.fields.some((f) => f.name.includes('Support Team') && f.value.includes('1565446860359868508')), 'support team field mentions the escalation role');
  assert(welcomeEmbed.fields.some((f) => f.name.includes('Claimed By') && f.value === 'Unclaimed'));
  eq(welcomeEmbed.footer.text, 'Use the buttons below to manage this ticket');
  assert(first.content.includes('<@&1565446860359868508>'), 'escalation role pinged on open');
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'open');

  const again = await ticketOpen(w, w.user, 'buy_bot');
  assert(/already have an open ticket/.test(again.last().content), 'one open ticket per user');
  eq(w.created.length, 1);

  let i = await btn(w, 'ticket:claim', w.user, ch);
  eq(i.last().content, 'Only members with a support role can claim this ticket.');
  i = await btn(w, 'ticket:claim', w.admin, ch);
  assert(i.last().embeds[0].data.fields.some((f) => f.value === `<@${w.admin.id}>`), 'claim updates the message');
  eq(w.store.getPath(`tickets.${ch.id}.claimedBy`), w.admin.id);
  i = await btn(w, 'ticket:claim', w.admin, ch);
  assert(/Already claimed/.test(i.last().content));

  i = await btn(w, 'ticket:add', w.admin, ch);
  eq(i.last().type, 'modal');
  const modal = w.interaction('modal', { customId: 'ticket:addmodal', user: w.admin.user, member: w.admin, channel: ch, fields: { userId: `<@${w.user2.id}>` } });
  await act(w, modal);
  assert(ch.overwriteEdits.some((e) => e.id === w.user2.id && e.perms.ViewChannel), 'member added');
  eq(w.store.getPath(`tickets.${ch.id}.added`), [w.user2.id]);

  i = await btn(w, 'ticket:escalate', w.admin, ch);
  assert(ch.overwriteEdits.some((e) => e.id === w.config.roles.escalation), 'escalation role added');
  eq(w.store.getPath(`tickets.${ch.id}.escalated`), true);
  assert(w.lastSent(ch.id).payload.content.includes(`<@&${w.config.roles.escalation}>`));

  i = await btn(w, 'ticket:close', w.user2, ch); // any presser can ask to close
  eq(i.last().embeds[0].data.title, 'Close Ticket?', 'close asks for confirmation first');
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'open', 'still open before confirming');
  i = await btn(w, 'ticket:closeconfirm', w.user2, ch);
  assert(/Ticket closed/.test(i.last().content));
  await w.sleep(120);
  assert(w.channelsDeleted.includes(ch.id), 'channel deleted after closing');
  eq(w.store.getPath(`tickets.${ch.id}`), undefined);
  const titles = w.sentTo(w.config.channels.ticketLogs).map((s) => s.payload.embeds[0].data.title);
  eq(titles, ['Ticket Opened', 'Ticket Claimed', 'Ticket Member Added', 'Ticket Escalated', 'Ticket Closed', 'Ticket Deleted']);
  const logFields = w.sentTo(w.config.channels.ticketLogs)[4].payload.embeds[0].data.fields.map((f) => f.name);
  for (const f of ['Action', 'Ticket', 'Type', 'Owner', 'By', 'Claimed by', 'Opened', 'Time']) assert(logFields.includes(f), f);
  w.cleanup();
});

test('tickets: Partner type opens with the partner role, شراكة label and an owner notification', async () => {
  const w = await newWorld();
  const roleId = '1579914535022628955';
  eq(w.config.ticketOptions.partner.roleId, roleId, 'partner role comes from config');
  const ownerMember = w.makeMember(w.guild.ownerId, { name: 'ServerOwner' });
  await ticketOpen(w, w.user2, 'partner');
  const ch = w.created.at(-1);
  assert(ch, 'partner ticket channel created');
  assert(ch.createOpts.name.startsWith('partner-'), `channel is named partner-*: ${ch.createOpts.name}`);
  assert(ch.createOpts.permissionOverwrites.some((o) => o.id === roleId), 'partner role can see the ticket');
  const first = w.lastSent(ch.id).payload;
  const emb = first.embeds[0].data;
  assert(emb.fields.some((f) => f.name.includes('Type') && f.value === 'شراكة'), 'type label is شراكة');
  assert(emb.fields.some((f) => f.value.includes(`<@&${roleId}>`)), 'support team field mentions the partner role');
  assert(first.content.includes(`<@&${roleId}>`), 'partner role pinged on open');
  const dm = w.sentTo(`dm:${ownerMember.id}`);
  eq(dm.length, 1, 'the owner got exactly one DM');
  assert(dm[0].payload.embeds[0].data.title.includes('تذكرة شراكة جديدة'), 'owner DM announces the partner ticket');
  assert(dm[0].payload.embeds[0].data.description.includes(ch.id), 'owner DM links the ticket channel');
  eq(w.store.getPath(`tickets.${ch.id}.type`), 'partner');
  w.cleanup();
});

test('tickets: remove user, rename, transcript and close-cancel controls', async () => {
  const w = await newWorld();
  await ticketOpen(w, w.user, 'support');
  const ch = w.created[w.created.length - 1];

  let i = await btn(w, 'ticket:add', w.admin, ch);
  eq(i.last().type, 'modal');
  const addModal = w.interaction('modal', { customId: 'ticket:addmodal', user: w.admin.user, member: w.admin, channel: ch, fields: { userId: `<@${w.user2.id}>` } });
  await act(w, addModal);
  eq(w.store.getPath(`tickets.${ch.id}.added`), [w.user2.id]);

  i = await btn(w, 'ticket:remove', w.admin, ch);
  eq(i.last().type, 'modal');
  const rmModal = w.interaction('modal', { customId: 'ticket:removemodal', user: w.admin.user, member: w.admin, channel: ch, fields: { userId: `<@${w.user2.id}>` } });
  await act(w, rmModal);
  assert(ch.overwriteEdits.some((e) => e.id === w.user2.id && e.perms.ViewChannel === null), 'member access removed');
  eq(w.store.getPath(`tickets.${ch.id}.added`), []);

  i = await btn(w, 'ticket:rename', w.user, ch);
  eq(i.last().type, 'modal');
  const rnModal = w.interaction('modal', { customId: 'ticket:renamemodal', user: w.user.user, member: w.user, channel: ch, fields: { name: 'My Ticket Name' } });
  await act(w, rnModal);
  eq(ch.name, 'my-ticket-name');
  eq(w.store.getPath(`tickets.${ch.id}.channelName`), 'my-ticket-name');

  i = await btn(w, 'ticket:transcript', w.admin, ch);
  assert(i.last().files?.[0]?.name?.startsWith('transcript-'), 'transcript file sent');

  i = await btn(w, 'ticket:close', w.user, ch);
  eq(i.last().embeds[0].data.title, 'Close Ticket?');
  i = await btn(w, 'ticket:closecancel', w.user, ch);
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
  assert(w.lastSent(ch.id)?.payload?.content?.includes('will be deleted now'), 'expiry notice sent');

  // Startup restore: a ticket already older than the lifetime expires immediately.
  await ticketOpen(w, w.user, 'support');
  const ch2 = w.created[w.created.length - 1];
  const rec2 = w.app.tickets.get(ch2.id);
  rec2.createdAt = Date.now() - 5 * 3600 * 1000;
  w.app.tickets.records.set(ch2.id, rec2);
  w.app.tickets.restoreExpiryTimers();
  await w.sleep(250);
  assert(w.channelsDeleted.includes(ch2.id), 'aged ticket expired on restore');

  const titles = w.sentTo(w.config.channels.ticketLogs).map((s) => s.payload.embeds[0].data.title);
  assert(titles.filter((t) => t === 'Ticket Closed').length >= 2, 'expiry closes are logged');
  assert(titles.filter((t) => t === 'Ticket Deleted').length >= 2, 'expiry deletions are logged');
  w.cleanup();
});

test('rules command: Alpha-style embeds with our rules, repost replaces the old message', async () => {
  const w = await newWorld();
  await cmd(w, w.admin, '.rules');
  const first = w.lastSent(w.chat.id);
  const sent = first.payload;
  // Components V2 message: bordered containers, section headers, penalty link-buttons on the right.
  assert(sent.flags & 32768, 'IsComponentsV2 flag set');
  assert(!sent.embeds && !sent.files, 'no classic embeds or banner image');
  const flat = { texts: [], labels: [] };
  const walk = (nodes) => {
    for (const node of nodes || []) {
      const j = typeof node.toJSON === 'function' ? node.toJSON() : node;
      if (j.content) flat.texts.push(j.content);
      if (j.label) flat.labels.push(j.label);
      if (j.components) walk(j.components);
      if (j.accessory) walk([j.accessory]);
    }
  };
  walk(sent.components);
  const allText = flat.texts.join('\n');
  assert(flat.texts.some((t) => t.includes('@everyone')));
  assert(allText.includes('قوانين سيرفر Glory'));
  assert(!allText.includes('🌸'), 'no cherry blossom anywhere');
  assert(allText.includes('السلوك والاحترام'), 'conduct section header');
  assert(allText.includes('الاحترام المتبادل') && allText.includes('Be respectful to everyone'));
  assert(allText.includes('العقوبة: `تحذير`'), 'warning penalty pill');
  assert(allText.includes('العقوبة: `بان`'), 'ban penalty pill');
  assert(allText.includes('العقوبة: `تحذير + مسح الرسالة`'), 'spam penalty includes message deletion');
  assert(allText.includes('اقرأ القوانين كاملةً'), 'own intro line in the header');
  assert(!flat.labels.length, 'no copied link-button penalties — pills are inline text');
  assert(allText.includes('الدردشة والنشر'), 'chat section header');
  assert(allText.includes('التعامل مع الإدارة'), 'staff section header');
  assert(allText.includes('• Follow staff instructions.'), 'staff bullets');
  assert(allText.includes('عدم قراءتك للقوانين'));
  assert(allText.includes('does not exempt'));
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
  assert(w.sentTo(w.chat.id).some((s) => String(s.payload.content || '').includes('لا تستخدم ألفاظ غير لائقة')), 'warning posted');

  // Containment matching: the word glued inside a bigger word still gets deleted.
  const glued = await cmd(w, w.user2, 'يا ابن الbadword');
  assert(glued.deleted, 'word inside a bigger word is deleted');
  let logs = w.sentTo(w.config.channels.badwordLogs);
  assert(logs.length >= 2, 'deletions are logged to the badword log channel');
  let logEmbed = logs.at(-1).payload.embeds[0].data;
  assert(logEmbed.fields.some((f) => f.name === 'Bad Word' && f.value === 'badword'));
  assert(logEmbed.fields.some((f) => f.name === 'Deleted Message' && f.value.includes('يا ابن الbadword')));
  assert(logEmbed.fields.some((f) => f.name === 'Member' && f.value.includes(w.user2.id)));
  assert(logEmbed.fields.some((f) => f.name === 'Time' && f.value.startsWith('<t:')));

  // Replying with a bad word logs who was replied to.
  const hello = await cmd(w, w.admin, 'hello there');
  const replyMsg = await cmd(w, w.user2, 'sv2 هنا', { extra: { reference: hello } });
  assert(replyMsg.deleted, 'reply containing a bad word is deleted');
  logs = w.sentTo(w.config.channels.badwordLogs);
  logEmbed = logs.at(-1).payload.embeds[0].data;
  assert(logEmbed.fields.some((f) => f.name === 'Bad Word' && f.value === 'sv2'));
  assert(logEmbed.fields.some((f) => f.name === 'Replied To' && f.value === `<@${w.admin.id}>`), 'reply target logged');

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
  assert(i.last().content.includes('تم إيقاف'), `off reply: ${i.last().content}`);
  eq(w.app.settings.badwordsEnabled, false);
  assert(!(await cmd(w, w.user, 'badword بعد الإطفاء')).deleted, 'nothing is deleted while the filter is off');
  // Words are kept, not wiped.
  i = await slash('badwords', w.admin, { sub: 'list' });
  assert(i.last().content.includes('badword'), 'the word list survives /off');

  i = await slash('off', w.admin, { sub: 'badwords' });
  assert(i.last().content.includes('مطفى أصلاً'), 'a second /off says it is already off');

  i = await slash('on', w.admin, { sub: 'badwords' });
  assert(i.last().content.includes('تم تشغيل'), `on reply: ${i.last().content}`);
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
  assert(w.lastSent(w.chat.id).payload.content.includes('Only server boosters'), `reason: ${w.lastSent(w.chat.id).payload.content}`);
  w.user.premiumSince = new Date();
  w.user2.premiumSince = new Date();
  await cmd(w, w.user, '.bost');
  assert(w.user.roles.cache.has(w.config.forum.boosterRoleId), 'booster role granted');
  let sent = w.lastSent(w.chat.id).payload;
  assert(sent.content.includes(w.user.id), 'member mentioned');
  assert(sent.embeds[0].data.description.includes(`اتفضل <@&${w.config.forum.boosterRoleId}>`), 'role presented');
  assert(sent.embeds[0].data.description.includes('بقيت تلفل أسرع'), 'x2 explained');

  // Alias form; second time the role is already owned.
  await cmd(w, w.user, '.boost');
  sent = w.lastSent(w.chat.id).payload;
  assert(sent.embeds[0].data.description.includes('أصلاً'), 'already-owned wording on repeat');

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

test('warnings panel: ref-style embed with Add/Reverse/Remove buttons for the requester only', async () => {
  const w = await newWorld();
  await cmd(w, w.admin, `وارن <@${w.user2.id}> first reason`);
  await cmd(w, w.admin, `وارن <@${w.user2.id}> second reason`);
  await cmd(w, w.admin, `ورنات <@${w.user2.id}>`);
  const panel = w.lastSent(w.chat.id);
  const embed = panel.payload.embeds[0].data;
  eq(embed.title, `Warnings for ${w.user2.user.username} (2)`);
  assert(embed.description.includes('first reason') && embed.description.includes('second reason'));
  eq(embed.footer.text, `User ID: ${w.user2.id}`);
  const labels = panel.payload.components[0].toJSON().components.map((c) => c.label);
  eq(labels, ['Add Warning', 'Reverse Warning', 'Remove Warning']);

  // A stranger pressing the panel gets an ephemeral refusal and nothing changes.
  const stranger = w.interaction('button', { customId: `warnpanel:reverse:${w.user2.id}:${w.admin.id}`, user: w.user.user, member: w.user, message: panel.message });
  await act(w, stranger);
  eq(stranger.last().content, 'This panel belongs to someone else.');
  eq(w.store.getPath(`warnings.${w.guild.id}.${w.user2.id}`).length, 2);

  // Reverse removes the most recent warning only.
  const rev = w.interaction('button', { customId: `warnpanel:reverse:${w.user2.id}:${w.admin.id}`, user: w.admin.user, member: w.admin, message: panel.message });
  await act(w, rev);
  eq(w.store.getPath(`warnings.${w.guild.id}.${w.user2.id}`).map((x) => x.reason), ['first reason']);
  assert(rev.last().embeds[0].data.title.includes('(1)'), 'panel refreshed to one warning');

  // Remove clears everything.
  const rm = w.interaction('button', { customId: `warnpanel:remove:${w.user2.id}:${w.admin.id}`, user: w.admin.user, member: w.admin, message: panel.message });
  await act(w, rm);
  eq(w.store.getPath(`warnings.${w.guild.id}.${w.user2.id}`), []);
  assert(rm.last().embeds[0].data.title.includes('(0)'));
  assert(rm.last().embeds[0].data.description.includes('No warnings found.'));

  // Add opens a modal; submitting adds the warning and refreshes the panel.
  const addBtn = w.interaction('button', { customId: `warnpanel:add:${w.user2.id}:${w.admin.id}`, user: w.admin.user, member: w.admin, message: panel.message });
  await act(w, addBtn);
  eq(addBtn.last().type, 'modal');
  const modal = w.interaction('modal', { customId: `warnpanel:addmodal:${w.user2.id}:${w.admin.id}`, user: w.admin.user, member: w.admin, channel: w.chat, fields: { reason: 'third reason' } });
  await act(w, modal);
  eq(w.store.getPath(`warnings.${w.guild.id}.${w.user2.id}`).map((x) => x.reason), ['third reason']);
  assert(modal.last().embeds[0].data.title.includes('(1)'), 'panel refreshed after modal add');
  w.cleanup();
});

test('top command: text and voice leaderboards like the reference, with requester line', async () => {
  const w = await newWorld();
  const setRec = (uid, msgs, xp, voiceMs) => {
    const r = w.app.levels.user(w.guild.id, uid);
    r.messages = msgs;
    r.xp = xp;
    r.voiceMs = voiceMs;
    w.app.levels.save(w.guild.id, uid, r);
  };
  const others = [...Array(6)].map((_, i) => `20000000000000000${i}`);
  others.forEach((id, i) => setRec(id, 100 * (i + 1), 1000 * (6 - i), (6 - i) * 3600000));
  setRec(w.user.id, 50, 500, 1800000);

  // Rank-room only: ignored silently in a normal channel.
  await cmd(w, w.user, '.top');
  assert(!w.lastSent(w.chat.id), 'top ignored outside the rank room');

  await cmd(w, w.user, '.top', { channel: w.ch('rankRoom') });
  const embeds = w.lastSent(w.config.channels.rankRoom).payload.embeds;
  eq(embeds.length, 2);
  assert(embeds[0].data.title.includes('أفضل نقاط الكتابة'));
  const textFields = embeds[0].data.fields;
  assert(textFields[0].name.includes('#1') && textFields[0].value.includes(`<@${others[0]}>`), 'text leader first field');
  assert(textFields[0].value.includes('خبرة: 6000'), 'leader xp shown in the field');
  const selfText = textFields.at(-1);
  assert(selfText.name.includes('#7') && selfText.value.includes(`<@${w.user.id}>`), 'requester field beyond top five');
  assert(embeds[1].data.title.includes('أفضل نقاط الصوت'));
  const voiceFields = embeds[1].data.fields;
  assert(voiceFields.at(-1).name.includes('#7') && voiceFields.at(-1).value.includes(`<@${w.user.id}>`), 'voice requester field');
  w.cleanup();
});

test('command results go out as the big mission-completed embed', async () => {
  const w = await newWorld();
  w.say(w.user, w.chat, 'one to delete');
  await cmd(w, w.mod, '.مسح 1');
  const p = w.lastSent(w.chat.id).payload;
  assert(!p.content, 'plain text reply replaced by the embed');
  const e = p.embeds[0].data;
  eq(e.title, '✅ Mission completed successfully!');
  eq(e.description, 'Deleted 1 message(s).');
  assert(e.thumbnail.url.includes('avatar'), "the invoker's avatar is on the right");
  assert(e.footer.text.includes(w.mod.user.username) && e.footer.text.includes('مسح'), `footer: ${e.footer.text}`);
  // Failures stay short plain text (auto-deleted), not the success card.
  await cmd(w, w.mod, '.مسح 999');
  assert(/between 1 and 100/.test(w.lastSent(w.chat.id).payload.content), 'errors stay plain text');
  w.cleanup();
});

test('dm embeds: warn/timeout/kick with reasons and counts, ticket open/close notifications', async () => {
  const w = await newWorld();
  const lastEmbed = (member) => w.sentTo(`dm:${member.id}`).at(-1).payload.embeds[0].data;

  await cmd(w, w.admin, `وارن <@${w.user2.id}> spamming`);
  let e = lastEmbed(w.user2);
  assert(e.title.includes('New Warning'), `warn title: ${e.title}`);
  assert(e.description.includes('You received a warning in **Glory**'));
  assert(e.description.includes('**Reason:** spamming'));
  assert(e.description.includes('**Your warnings:** 1'));
  await cmd(w, w.admin, `وارن <@${w.user2.id}> again`);
  assert(lastEmbed(w.user2).description.includes('**Your warnings:** 2'));

  await cmd(w, w.admin, `تايم <@${w.user2.id}> 10m flooding`);
  e = lastEmbed(w.user2);
  assert(e.title.includes('Time out'), `timeout title: ${e.title}`);
  assert(e.description.includes('**Reason:** flooding'));
  assert(e.description.includes('**Times timed out:** 1'));
  await cmd(w, w.admin, `تايم <@${w.user2.id}> 5m back again`);
  assert(lastEmbed(w.user2).description.includes('**Times timed out:** 2'));

  await cmd(w, w.admin, `كيك <@${w.user2.id}> bye now`);
  e = lastEmbed(w.user2);
  assert(e.title.includes('Kick'), `kick title: ${e.title}`);
  assert(e.description.includes('You received a kick in **Glory**'));
  assert(e.description.includes('**Reason:** bye now'));

  await ticketOpen(w, w.user, 'support');
  const ch = w.created[w.created.length - 1];
  e = lastEmbed(w.user);
  assert(e.title.includes('Ticket #0001 Opened'), `ticket open title: ${e.title}`);
  assert(e.description.includes('is now open'));
  assert(e.fields.some((f) => f.name.includes('Type') && f.value.includes('مساعده')));
  await btn(w, 'ticket:close', w.admin, ch);
  await btn(w, 'ticket:closeconfirm', w.admin, ch);
  e = lastEmbed(w.user);
  assert(e.title.includes('Ticket #0001 Closed'), `ticket closed title: ${e.title}`);
  assert(e.fields.some((f) => f.value === `<@${w.admin.id}>`), 'closed-by field');
  assert(e.fields.some((f) => f.name.includes('Open For')), 'open-for field');
  eq(e.footer.text, 'Thanks for reaching out');
  w.cleanup();
});

test('afk: gold set card, mid-message trigger, combined notices, welcome back clears (message or voice)', async () => {
  const w = await newWorld();
  const lastEmbed = () => w.sentTo(w.chat.id).at(-1).payload.embeds[0].data;

  const setMsg = await cmd(w, w.user2, 'afk chilling');
  eq(w.app.store.getPath(`afk.${w.guild.id}.${w.user2.id}`).reason, 'chilling');
  assert(lastEmbed().title.includes('Mission completed'), `set card title: ${lastEmbed().title}`);
  assert(lastEmbed().description.includes('is AFK') && lastEmbed().description.includes('chilling'), `set card: ${lastEmbed().description}`);

  await cmd(w, w.admin, `hey <@${w.user2.id}>`);
  let e = lastEmbed();
  assert(e.title.includes('is AFK') && e.description.includes('chilling'));
  assert(e.description.includes('mentioned 1 time'), `first notice: ${e.description}`);
  assert(e.description.includes('AFK for'), `notice counts the afk time (hours): ${e.description}`);

  await cmd(w, w.admin, `again <@${w.user2.id}>`);
  assert(lastEmbed().description.includes('mentioned 2 times'));

  await cmd(w, w.admin, 'replying to you', { extra: { reference: setMsg } });
  assert(lastEmbed().description.includes('mentioned 3 times'), 'reply counts as a mention');

  // One AFK session per person: re-issuing afk updates the reason but keeps count/queue.
  await cmd(w, w.user2, 'afk busy');
  const recAfterReset = w.app.store.getPath(`afk.${w.guild.id}.${w.user2.id}`);
  eq(recAfterReset.reason, 'busy');
  eq(recAfterReset.mentions, 3, 'mention count survives re-setting afk');
  eq(recAfterReset.queue.length, 3, 'queued messages survive re-setting afk');

  await cmd(w, w.user2, 'i am back');
  e = lastEmbed();
  assert(e.title.includes('Welcome back!'), `welcome back title: ${e.title}`);
  assert(e.description.includes('You were AFK for'), `welcome back: ${e.description}`);
  assert(e.description.includes('While you were away (3 messages)'), 'missed messages replayed');
  assert(e.description.includes(`<#${w.chat.id}>`), 'channel shown for missed messages');
  assert(e.description.includes('hey'), 'first missed message snippet shown');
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
  assert(combo.title.includes('2 members'), `combined title: ${combo.title}`);
  assert(combo.description.includes('شوية') && combo.description.includes('two'), `combined body: ${combo.description}`);

  // Voice activity ends the session and posts the welcome-back where it was set.
  await afk.handleVoiceState(w.app, { member: w.admin, guild: w.guild }, { member: w.admin, guild: w.guild });
  assert(!w.app.store.getPath(`afk.${w.guild.id}.${w.admin.id}`), 'voice activity clears afk');
  assert(lastEmbed().title.includes('Welcome back!'), `voice welcome back: ${lastEmbed().title}`);
  w.cleanup();
});

test('tickets: Buy Bot has Close/Claim only; closed tickets can be reopened when kept', async () => {
  const w = await newWorld();
  w.app.config.tickets.deleteOnClose = false;
  await ticketOpen(w, w.user, 'buy_bot');
  const ch = w.created[0];
  eq(ids(w.lastSent(ch.id).payload), ['ticket:close', 'ticket:claim']);
  assert(ch.createOpts.permissionOverwrites.some((o) => o.id === w.config.buyBotId));
  let i = await btn(w, 'ticket:escalate', w.admin, ch);
  assert(/only available for Support|not an open/.test(i.last().content) || i.last().content);
  await btn(w, 'ticket:close', w.user, ch);
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'open', 'close needs confirmation first');
  await btn(w, 'ticket:closeconfirm', w.user, ch);
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'closed');
  eq(ch.overwriteEdits.at(-1).perms, { SendMessages: false });
  await cmd(w, w.user, '.reopen', { channel: ch });
  eq(lastText(w, ch), "You don't have permission!");
  const m = await cmd(w, w.admin, '.reopen', { channel: ch });
  eq(w.store.getPath(`tickets.${ch.id}.status`), 'open');
  assert(m.reactionsAdded.length === 1);
  const after = await ticketOpen(w, w.user, 'support');
  assert(/already have an open ticket/.test(after.last().content));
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
  assert(panel.message.deleted, 'previous ticket panel removed');
  await cmd(w, w.admin, '.clr');
  const colors = w.sent.find((s) => s.message.id === w.store.getPath('colorsPanel.messageId'));
  assert(colors, '.clr also sent the games and picture panels after the colors');
  eq(w.store.getPath('gamesPanel.channelId'), w.chat.id, '.clr sent the games panel here too');
  eq(w.store.getPath('picturePanel.channelId'), w.chat.id, '.clr sent the picture panel here too');
  eq(w.store.getPath('colorsPanel.messageId'), colors.message.id);
  eq(colors.payload.components.length, 6, 'V2 color panel: header + five rows');
  assert(colors.payload.allowedMentions.roles.length === 5 && colors.payload.allowedMentions.parse.length === 0, 'the color panel mentions its roles (old style)');
  await cmd(w, w.admin, '.color', { channel: chan2 });
  assert(colors.message.deleted, 'previous color panel removed');
  await cmd(w, w.user, '.tct');
  assert(/permission/.test(lastText(w)));

  const before = w.sent.length;
  eq(await w.app.tickets.refreshPanel(), 'unchanged');
  const saved = w.lastSent(chan2.id).message;
  const ticketPanel = w.sent.filter((s) => s.channelId === chan2.id)[0].message;
  ticketPanel.components = [];
  eq(await w.app.tickets.refreshPanel(), 'updated');
  eq(ticketPanel.edits.length, 1);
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
  assert(!panel.removedReactions || panel.removedReactions.some(([e]) => e === emoji(r1)), 'other reactions cleaned when present');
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
  eq(panel.payload.components.length, 1, 'one container holds the whole games panel');
  const gameJson = panel.payload.components[0].toJSON();
  eq(gameJson.components.length, 4, 'header text + roles line + separator + pill row');
  eq(gameJson.components[2].type, 14, 'a separator sits between the roles line and the pills');
  eq(gameJson.components[3].components.length, 3, 'all three count pills sit in a single row');
  eq(gameJson.components[1].content.includes('1563602392958898236'), true, 'roles are listed on one line');
  eq(panel.payload.allowedMentions.roles.length, 3, 'the games panel mentions its roles (old style)');
  eq(w.app.gamesPanel.entries.length, 3, 'seeded from config once');

  // list / add / remove / emoji edits (all admin-only).
  await cmd(w, w.admin, '.games list');
  assert(lastText(w).includes('1563602392958898236'), `list: ${lastText(w)}`);
  await cmd(w, w.admin, `.games add <@&700000000000000004> ${w.config.emojis.check}`);
  eq(w.app.gamesPanel.entries.length, 4);
  assert(lastText(w).includes('Added'), `add: ${lastText(w)}`);
  eq(panel.message.edits.length, 1, 'the live panel re-rendered after the edit');
  await cmd(w, w.admin, `.games add <@&700000000000000004> ${w.config.emojis.check}`);
  assert(/already/.test(lastText(w)), 'duplicate add refused');
  await cmd(w, w.admin, '.games remove <@&700000000000000004>');
  eq(w.app.gamesPanel.entries.length, 3);
  assert(lastText(w).includes('Removed'), `remove: ${lastText(w)}`);
  await cmd(w, w.admin, `.games emoji <@&1563602392958898236> ${w.config.emojis.marker}`);
  eq(w.app.gamesPanel.entries[0].emojiId, w.config.emojis.marker);
  assert(lastText(w).includes('updated'), `emoji: ${lastText(w)}`);
  await cmd(w, w.user, '.games list');
  assert(/permission/.test(lastText(w)), 'edits are admin-only too');

  // The pill button toggles the role and bumps its count.
  const gameRole = w.app.gamesPanel.entries[0].roleId;
  let i = w.interaction('button', { customId: `games:toggle:${gameRole}`, user: w.user.user, member: w.user, channel: w.chat });
  await act(w, i);
  assert(w.user.roles.cache.has(gameRole), 'button grants the game role');
  eq(i.responses[0].type, 'update', 'panel re-rendered');
  eq(i.responses[0].components[0].toJSON().components[3].components[0].label, '1', 'count pill bumped to 1');
  assert(i.responses.some((r) => r.type === 'followUp' && r.content.includes('Added')), 'ephemeral confirmation');
  // Game roles are independent — a second one does not drop the first.
  const gameRole2 = w.app.gamesPanel.entries[1].roleId;
  i = w.interaction('button', { customId: `games:toggle:${gameRole2}`, user: w.user.user, member: w.user, channel: w.chat });
  await act(w, i);
  assert(w.user.roles.cache.has(gameRole) && w.user.roles.cache.has(gameRole2), 'game roles stack');
  // Press again -> removed.
  i = w.interaction('button', { customId: `games:toggle:${gameRole}`, user: w.user.user, member: w.user, channel: w.chat });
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
  const j = w.interaction('button', { customId: `color:toggle:${c1}`, user: w.user2.user, member: w.user2, channel: w.chat, message: stale });
  j.update = async () => { const e = new Error('Unknown Message'); e.code = 10008; throw e; };
  await act(w, j);
  assert(w.user2.roles.cache.has(c1), 'stale panel: the role still toggles');
  assert(j.responses.some((r) => r.type === 'reply' && String(r.content).includes('Added')), 'stale panel: the confirmation still reaches the user');
  eq(w.store.getPath('colorsPanel.messageId'), w.lastSent(w.chat.id).message.id, 'stale panel: a fresh panel was reposted and remembered');

  // Re-publishing moves the panel and deletes the old one.
  const chan2 = w.makeChannel('600000000000000003', { name: 'games2' });
  await cmd(w, w.admin, '.games', { channel: chan2 });
  assert(panel.message.deleted, 'previous games panel removed');
  eq(w.store.getPath('gamesPanel.channelId'), chan2.id);
  w.cleanup();
});

test('music split: main owns panels/queue (remote mode), worker node does the audio and reports back', async () => {
  const w = await newWorld();
  w.register();
  const music = w.app.music;
  music.mode = 'remote';
  eq(music.nativeEnabled(), true, 'remote mode still searches natively on the main bot');
  eq(music.nodeConnected(), true, 'remote mode never reports a missing Lavalink node');
  const { WorkerNode } = require('../src/music/workerNode');
  const room = w.voiceChannel;
  const session = music.getOrCreateSession(w.guild.id, room.id, w.chat.id);
  const sent = [];
  const node = new WorkerNode(w.app, {
    fake: true,
    sendStatus: async (obj) => { if (session.adapter) session.adapter.handleStatus(obj); },
  });
  // Stand-in for the control channel: main's commands go straight to the node.
  music._sendControl = async (obj) => { sent.push(obj); await node.handleCommand(obj); };
  w.app.workerHomeChannelId = room.id;
  eq(await node.seatHome(w.guild), true, 'worker node seats at home');
  assert(node.homeAdapter && node.homeAdapter.isConnected(), 'worker idle-connected at home');

  eq(await music.connectSession(session, room.id), true, 'remote connect');
  const track = { uid: 't1', uri: 'https://example.test/song', title: 'Test Song', author: 'Tester', durationMs: 60000 };
  session.current = track; // playNext does this before adapter.play in the real flow
  await session.adapter.play(track);
  await w.sleep(40);
  assert(sent.some((o) => o.type === 'play'), 'main sent the play command to the worker');
  eq(session.current?.title, 'Test Song', 'worker started -> main session is playing');
  assert(node.homeAdapter === null, 'worker left its home seat to play');
  session.adapter.handleStatus({ type: 'status', room: room.id, event: 'position', positionMs: 1234 });
  eq(session.adapter.getPosition(), 1234, 'position reports flow back to the main panel');

  const workerAdapter = node.rooms.get(room.id);
  assert(workerAdapter, 'worker owns the room adapter');
  workerAdapter.finishCurrent();
  await w.sleep(40);
  assert(!session.adapter.current, 'ended report clears the main side');
  w.cleanup();
});


test('music workers are optional extras: a claimed or busy room is skipped by other nodes', async () => {
  const w = await newWorld();
  w.register();
  const { WorkerNode } = require('../src/music/workerNode');
  const reports = [];
  const mkNode = () => new WorkerNode(w.app, { fake: true, sendStatus: async (obj) => { reports.push(obj); } });
  const a = mkNode();
  const b = mkNode();
  const room = '160000000000000031';
  const room2 = '160000000000000032';

  await a.handleCommand({ type: 'play', room, guildId: w.guild.id, track: { uri: 'https://x.test/1', title: 'One' } });
  await w.sleep(20);
  const claim = reports.find((o) => o.event === 'claimed');
  assert(claim && claim.room === room, 'the first worker announces its claim');
  // Another worker hears the claim (different bot id in production) and stands down.
  await b.handleCommand({ ...claim, by: '999999999999999999' });
  await b.handleCommand({ type: 'play', room, guildId: w.guild.id, track: { uri: 'https://x.test/1', title: 'One' } });
  assert(!b.rooms.has(room), 'second worker stands down on a claimed room');
  // The busy worker ignores a brand-new room too (one room at a time per bot).
  await a.handleCommand({ type: 'play', room: room2, guildId: w.guild.id, track: { uri: 'https://x.test/2', title: 'Two' } });
  assert(!a.rooms.get(room2)?.current, 'busy worker does not start a second room');
  // Once the claim is released (left), the room is free again.
  await b.handleCommand({ type: 'status', room, event: 'left', by: '999999999999999999' });
  assert(!b.claimedByOthers.has(room), 'left announcement frees the room for others');
  w.cleanup();
});

test('one audio node per room: the main bot addresses a single worker and re-hands the job when it stands down', async () => {
  const w = await newWorld();
  w.register();
  const music = w.app.music;
  music.mode = 'remote';
  const { WorkerNode } = require('../src/music/workerNode');
  const W1 = '159999999999999001';
  const W2 = '159999999999999002';
  const mk = (id) => {
    const node = new WorkerNode(w.app, {
      fake: true,
      // Status lines travel back through the control channel to the main bot.
      sendStatus: async (obj) => {
        await music.handleRemoteStatus({ content: encodeControl(obj), author: { id }, guild: w.guild });
      },
    });
    node._ownId = () => id;
    return node;
  };
  const n1 = mk(W1);
  const n2 = mk(W2);
  const nodes = { [W1]: n1, [W2]: n2 };
  const hello = (id) =>
    music.handleRemoteStatus({ content: encodeControl({ type: 'status', event: 'hello', by: id }), author: { id }, guild: w.guild });
  await hello(W1);
  await hello(W2);
  eq(music._aliveWorkers.size, 2, 'both nodes announced themselves');

  const sent = [];
  music._sendControl = async (obj) => {
    sent.push(obj);
    const targets = obj.to ? [nodes[obj.to]] : [n1, n2];
    for (const t of targets) if (t) await t.handleCommand(obj);
  };

  // W1 is busy playing somewhere else — the scheduler's view is stale.
  n1.rooms.set('160000000000000099', { current: { title: 'Elsewhere' }, isConnected: () => true });
  await n1.handleCommand({ type: 'join', room: '160000000000000098', guildId: w.guild.id, to: W2 });
  assert(!n1.rooms.has('160000000000000098'), 'a line addressed to another node is ignored');

  const room = w.voiceChannel;
  const session = music.getOrCreateSession(w.guild.id, room.id, w.chat.id);
  await music.connectSession(session, room.id);
  await w.sleep(40);
  const join = sent.find((o) => o.type === 'join');
  assert(join && join.to, 'the join command is addressed to a single node');
  const inRoom = [n1, n2].filter((n) => n.rooms.has(room.id));
  eq(inRoom.length, 1, 'exactly one node entered the room');
  eq(inRoom[0] === n2, true, 'the busy node stood down and the free one took the job');
  eq(music._roomClaims.get(room.id), W2, 'the scheduler knows who owns the room');

  session.current = { uid: 't1', uri: 'https://example.test/song', title: 'Test Song', author: 'Tester', durationMs: 60000 };
  await session.adapter.play(session.current);
  await w.sleep(40);
  const play = sent.filter((o) => o.type === 'play').pop();
  assert(play && play.to === W2, 'play goes straight to the node that took the job');
  assert(n2.rooms.get(room.id)?.current, 'that single node is playing');
  assert(!n1.rooms.has(room.id), 'the busy node never entered the room');
  w.cleanup();
});

test('main bot with music disabled: no music panels and music buttons get the handoff notice; room creation still posts its control panel', async () => {
  const w = await newWorld();
  w.register();
  const { MusicManager } = require('../src/music/manager');
  w.app.config.music.enabled = false;
  const m = new MusicManager(w.app);
  assert(m.envDisabled, 'config music.enabled=false disables music on the main bot');
  const room = w.voiceChannel;
  const mem = w.makeMember('100000000000000096', { name: 'Joiner' });
  mem.voice.channelId = room.id;
  await m.onVoiceState(
    { guild: w.guild, member: mem, channelId: null },
    { guild: w.guild, member: mem, channelId: room.id },
  );
  eq(w.sentTo(room.id).length, 0, 'disabled main bot posts no music panel');
  const i = w.interaction('button', { customId: `music:play:${room.id}`, user: mem.user, member: mem, channel: room });
  await m.handleInteraction(i);
  assert(i.responses.some((r) => String(r.content || '').includes('dedicated music bots')), 'old music buttons get the handoff notice');

  // The main bot creates temp rooms AND posts their control panel (all
  // panels belong to the main bot — its application emojis render).
  const creator = w.ch('tempVoiceCreator');
  const roomOwner = w.makeMember('100000000000000095', { name: 'Creator' });
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: roomOwner, channelId: null },
    { guild: w.guild, member: roomOwner, channelId: creator.id },
  );
  const created = (w.created || []).find((ch) => ch.createOpts?.type === 2);
  assert(created, 'main bot still creates the temp room');
  assert(w.sentTo(created.id).some((s) => JSON.stringify(s.payload).includes('TempVoice Controls')), 'main bot posts the room control panel');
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
  assert(sentRoom().some((p) => String(p.content || '').includes('افتتاح يومي جديد')), 'daily opening posted');
  assert(sentRoom().some((p) => String(p.content || '').includes('صف شركاء اليوم') && p.content.includes('discord.gg/abc123')), 'queue post with the first link');
  assert(sentRoom().some((p) => String(p.content || '').includes('انت رقم **1**')), 'first link gets position 1');
  eq(w.sentTo(room.id).filter((s) => String(s.payload.content || '').includes('افتتاح يومي جديد')).length, 1, 'opening posted exactly once');

  await cmd(w, w.user, 'discord.com/invite/xyz789', { channel: room });
  const rec = w.store.getPath(`dailyPartner.${dayKey()}`);
  eq(rec.entries.length, 2, 'second link queued');
  eq(rec.entries[0].userId, w.user2.id, 'the first link of the day is partner #1');
  assert(sentRoom().some((p) => String(p.content || '').includes('انت رقم **2**')), 'second link gets position 2');

  await cmd(w, w.admin, 'https://discord.gg/ABC123', { channel: room });
  eq(w.store.getPath(`dailyPartner.${dayKey()}`).entries.length, 2, 'the same link (any case) is deduped same day');
  assert(sentRoom().some((p) => String(p.content || '').includes('موجود أصلاً')), 'duplicate link is answered');

  await cmd(w, w.user, 'https://discord.gg/nope99');
  eq(w.store.getPath(`dailyPartner.${dayKey()}`).entries.length, 2, 'links outside the partner room are ignored');

  // Any member leaving the server gets their name posted in the leave room.
  const leaver = w.makeMember('100000000000000099', { name: 'LeavingLarry' });
  const logRoom = w.ch('leaveLog');
  assert(logRoom, 'leave log room exists in config');
  w.client.emit('guildMemberRemove', leaver);
  await w.sleep(150);
  assert(w.sentTo(logRoom.id).some((s) => String(s.payload.content || '').includes('LeavingLarry')), 'leaver name posted in the leave room');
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
  eq([lib.joinCalls[0].selfMute, lib.joinCalls[0].selfDeaf, lib.joinCalls[0].channelId], [true, true, w.config.channels.voice247]);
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
  const tstVoice = () => [...w.guild.channels.cache.values()].filter((ch) => /^tst\d+$/.test(ch.name) && (ch.type === 2 || ch.isVoiceBased?.() || ch.createOpts?.type === 2));
  w.makeChannel('160000000000000001', { name: 'tst1', voice: true }); // already there
  await cmd(w, w.user, '.tst');
  eq(lastText(w), "You don't have permission!");
  eq(tstVoice().length, 1, 'non-admins cannot create test channels');
  const voiceCat = w.makeChannel('1600000000000000099', { name: 'voice-cat' });
  voiceCat.type = 4;
  w.config.channels.tempVoicePanel = voiceCat.id;
  await cmd(w, w.admin, '.tst');
  eq(tstVoice().length, 20, 'tst1..tst20 all exist after one run');
  eq((w.created || []).filter((ch) => ch.createOpts?.type === 2).length, 19, 'only the 19 missing voice channels were created');
  assert((w.created || []).filter((ch) => ch.createOpts?.type === 2).every((ch) => ch.createOpts.parent === voiceCat.id), 'test rooms are created inside the panel category');
  assert(lastText(w).includes('created 19'), 'reply reports how many were created');
  await cmd(w, w.admin, '.tst');
  eq(tstVoice().length, 20, 'a second run creates no duplicates');
  await cmd(w, w.admin, '.tst 99');
  assert(/between 1 and 50/.test(lastText(w)), 'count is capped');
  w.cleanup();
});

test('.tstdel deletes the tst voice channels, admin only, and never touches other rooms', async () => {
  const w = await newWorld();
  const tstVoice = () => [...w.guild.channels.cache.values()].filter((ch) => /^tst\d+$/.test(ch.name) && (ch.type === 2 || ch.isVoiceBased?.() || ch.createOpts?.type === 2));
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
  assert(w.lastSent(w.chat.id).payload.embeds[0].data.title.includes('Mission completed'), 'a successful delete gets the gold embed');
  assert(w.guild.channels.cache.has(textOne.id), 'the text room called tst1 is never deleted');

  await cmd(w, w.admin, '.tstdel');
  assert(/No test voice channels/.test(lastText(w)), 'running it again is a friendly no-op');
  w.cleanup();
});

test('slash: coins, staff, level add, emoji, shop, vc with permissions', async () => {
  const w = await newWorld();
  const defs = definitions();
  eq(defs.map((d) => d.name), ['vc', 'add', 'level', 'emoji', 'shop', 'badwords', 'bost', 'off', 'on', 'all', 'xp', 'lvl', 'logs', 'rec', 'rst']);
  eq(defs[10].options.map((o) => o.name), ['speed', 'text_xp', 'voice_xp', 'cooldown'], '/xp options');
  eq(defs[11].options.map((o) => o.name), ['add', 'edit', 'remove', 'list'], '/lvl subcommands');
  eq(defs[1].options.map((o) => o.name), ['coins', 'staff']);
  eq(defs[3].options.map((o) => o.name), ['add', 'remove', 'reset', 'list']);
  eq(defs[4].options.map((o) => o.name), ['open', 'list', 'add', 'remove', 'price', 'change']);
  const slash = async (name, member, options) => {
    const i = w.interaction('chat', { commandName: name, member, user: member.user, options, channel: w.chat });
    await act(w, i);
    return i;
  };
  const g = w.guild.id;
  let i = await slash('add', w.user, { sub: 'coins', user: w.user2.user, amount: 10, action: 'add' });
  eq(i.last().content, "You don't have permission!");
  i = await slash('add', w.admin, { sub: 'coins', user: w.user2.user, amount: 50, action: 'add' });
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
  eq([rec.level, rec.messages], [5, w.app.levels.math.requiredMessages(5)]);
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
  await slash('shop', w.admin, { sub: 'add', role: { id: '900000000000000099' }, price: 10, image: { url: 'https://cdn.example.com/x.gif', name: 'x.gif', contentType: 'image/gif' } });
  eq(w.app.shop.find('900000000000000099').media, { kind: 'url', url: 'https://cdn.example.com/x.gif' });
  await slash('shop', w.admin, { sub: 'remove', role: { id: '900000000000000099' } });
  await slash('shop', w.admin, { sub: 'price', role: { id: '900000000000000088' }, price: 150 });
  eq(w.app.shop.find('900000000000000088').price, 150);
  // /shop change updates price and image/gif together without removing the item.
  await slash('shop', w.admin, { sub: 'change', role: { id: '900000000000000088' }, price: 175, image: { url: 'https://cdn.example.com/new.gif', name: 'new.gif', contentType: 'image/gif' } });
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
  assert(i.last().content.includes('1. <@&1566541164138594324> — **5000**'));

  const open = w.interaction('button', { customId: 'shop:open', user: w.user.user, member: w.user, message: panel.message });
  await act(w, open);
  eq(open.last().flags, 64);
  // Buy browser: one item per page (cheapest first in the mocks), flipping pages, then Buy.
  assert(open.last().embeds[0].data.description.includes('**5000**'), 'first shop page shows the cheapest item');
  const shopButtons = open.last().components[0].toJSON().components;
  const buyBtn = shopButtons.find((c) => String(c.custom_id).startsWith('shop:buy:'));
  const nextBtn = shopButtons.find((c) => String(c.custom_id).startsWith('shop:page:next:'));
  assert(buyBtn && nextBtn, 'buy and next buttons present');
  const paged = w.interaction('button', { customId: nextBtn.custom_id, user: w.user.user, member: w.user, message: panel.message });
  await act(w, paged);
  assert(paged.last().embeds[0].data.description.includes('**10000**'), 'next page shows the next item');
  w.app.coins.add(g, w.user.id, 5000);
  const buy = w.interaction('button', { customId: buyBtn.custom_id, user: w.user.user, member: w.user, message: panel.message });
  await act(w, buy);
  assert(/Purchased/.test(buy.last().content) && w.user.roles.cache.has('1566541164138594324'));
  const buy2 = w.interaction('button', { customId: buyBtn.custom_id, user: w.user.user, member: w.user, message: panel.message });
  await act(w, buy2);
  assert(/already own/.test(buy2.last().content));

  w.user2.premiumSince = new Date(); // real booster
  i = await slash('bost', w.user2, {});
  assert(i.last().embeds[0].data.description.includes('اتفضل'), 'slash /bost presents the role');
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
  eq(w.store.getPath('settings.levelSystem.xpSpeed'), 2);
  eq(w.store.getPath('settings.levelSystem.textXpPerMessage'), 5);
  eq(w.app.levels.math.requiredMessages(1), 50, 'the rebuilt curve applies the new speed immediately');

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
  i = await slash('lvl', lm, { sub: 'edit', role: plain, image: { url: 'https://cdn.test/pic.png', name: 'pic.png', contentType: 'image/png' } });
  assert(i.last().content.includes('Only the'), 'edit on a non-manager role is blocked');
  eq(w.store.getPath(`roleImages.${plain.id}.path`), 'assets/fahd.png', 'blocked edit leaves the record untouched');
  const managerRole = w.guild.roles.cache.get(w.config.roles.levelManager);
  const uploaded = `assets/role-images/${managerRole.id}.png`;
  try {
    i = await slash('lvl', lm, { sub: 'edit', role: managerRole, image: { url: 'https://cdn.test/pic.png', name: 'pic.png', contentType: 'image/png' } });
    assert(i.last().content.includes(`role-images/${managerRole.id}.png`), 'edit on the manager role saves and links the upload');
    assert(fs.existsSync(uploaded), 'uploaded image file was written to assets/role-images');
    eq(w.store.getPath(`roleImages.${managerRole.id}.path`), `assets/role-images/${managerRole.id}.png`, 'edit updated the manager role record');
  } finally {
    fs.rmSync(uploaded, { force: true });
    try { fs.rmdirSync('assets/role-images'); } catch (_) { /* not empty or already gone */ }
  }
  i = await slash('lvl', lm, { sub: 'remove', role: plain });
  eq(w.store.getPath(`roleImages.${plain.id}`), undefined, 'remove deletes the DB record');
  i = await slash('lvl', lm, { sub: 'list' });
  assert(i.last().embeds[0].data.description.includes('admins.png'), 'list shows the configured role images');

  // Raw IDs in chat: the bot replies with real mentions for role/room/category.
  w.makeChannel('1581564564628185159', { name: 'logs-category' });
  const rawRoom = w.ch('tempVoiceCreator').id;
  const m = await cmd(w, w.user, `الروم دي ${rawRoom} والرول دي 1566541164138594324 والكاتيجوري دي 1581564564628185159`);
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
  eq(i.last().content, "You don't have permission!");
  eq(roomsInCategory().length, 0, 'only the log-manager role may set up logs');

  const logMgr = w.makeMember('100000000000000070', { name: 'LogMgr', roleIds: [w.config.permissions.staffManagerRole] });
  i = await slash('logs', logMgr, { category });
  assert(i.last().content.includes('Created'), 'setup reports the created rooms');
  eq(roomsInCategory().length, LOG_CHANNELS.length, 'one room per log type');
  for (const def of LOG_CHANNELS) {
    const room = roomsInCategory().find((ch) => ch.name === def.name);
    assert(room, `room ${def.name} created`);
    eq(w.app.settings.logChannel(def.key), room.id, `${def.key} route points at its room`);
  }
  const voiceRoom = roomsInCategory().find((ch) => ch.name === 'voice-log');
  const protectionRoom = roomsInCategory().find((ch) => ch.name === 'protection-log');
  const deletedRoom = roomsInCategory().find((ch) => ch.name === 'message-delete-log');

  i = await slash('logs', logMgr, { category });
  assert(i.last().content.includes('Already there'), 'second run reuses the rooms');
  eq(roomsInCategory().length, LOG_CHANNELS.length, 'no duplicated rooms');

  // Logs now land in the split rooms.
  const secret = w.say(w.user, w.chat, 'secret text');
  await handlers.messageDelete(w.app, secret);
  eq(w.lastSent(deletedRoom.id).payload.embeds[0].data.title, 'Message Deleted');
  await handlers.voiceStateUpdate(w.app, { guild: w.guild, member: w.user, channelId: w.chat.id }, { guild: w.guild, member: w.user, channelId: w.voiceChannel.id });
  eq(w.lastSent(voiceRoom.id).payload.embeds[0].data.title, 'Voice Moved');

  // Administrator protection: granting the bit is logged + reverted.
  let revertedTo = null;
  const oldRole = { id: '700000000000000004', name: 'Plain', color: 0, permissions: { bitfield: 0n }, guild: w.guild };
  const newRole = { ...oldRole, permissions: { bitfield: 8n }, setPermissions: async (bits) => { revertedTo = bits; } };
  await handlers.roleUpdate(w.app, oldRole, newRole);
  assert(revertedTo === 0n, 'the unauthorized Administrator grant was reverted to the old permissions');
  const protection = w.lastSent(protectionRoom.id).payload.embeds[0].data;
  eq(protection.title, 'Administrator Protection');
  assert(protection.fields.some((f) => String(f.value).includes('منح صلاحية Administrator')), 'violation type recorded');
  assert(protection.fields.some((f) => String(f.value).includes('إعادة صلاحيات')), 'action taken recorded');
  w.cleanup();
});

test('temp voice: creator room + panel + record; owner controls; waiting room; two-panel rule; owner leaving deletes the suite', async () => {
  const w = await newWorld();
  w.register();
  const creator = w.ch('tempVoiceCreator');
  assert(creator, 'creator channel exists in config');
  const owner = w.makeMember('100000000000000080', { name: 'RoomOwner' });
  let movedTo = null;
  owner.voice.setChannel = async (ch) => { movedTo = ch; owner.voice.channelId = ch.id; };
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: owner, channelId: null },
    { guild: w.guild, member: owner, channelId: creator.id },
  );
  const created = (w.created || []).find((ch) => ch.createOpts?.type === 2);
  assert(created, 'a voice channel was created');
  eq(movedTo?.id, created.id, 'the member was moved into the new room');
  const rec = w.app.tempVoice.getRecord(created.id);
  eq(rec.ownerId, owner.id, 'record persisted in the tempVoice DB collection');
  const panel = w.lastSent(created.id);
  assert(panel.payload.flags & 32768, 'panel is a Components V2 card');
  eq(panel.payload.files?.length || 0, 0, 'panel is clean: no header image, text + buttons only');
  const panelJson = JSON.stringify(panel.payload.components[0].toJSON());
  assert(panelJson.includes(`tv:name:${created.id}`), 'NAME button targets this room');
  assert(panelJson.includes(w.config.emojis.tvName), 'NAME button uses its custom emoji');
  assert(panelJson.includes(`tv:delete:${created.id}`), 'DELETE button present');

  const press = async (action, member) => {
    const i = w.interaction('button', { customId: `tv:${action}:${created.id}`, user: member.user, member, channel: created });
    await act(w, i);
    return i;
  };
  const stranger = w.makeMember('100000000000000081', { name: 'Stranger' });
  let i = await press('privacy', stranger);
  assert(i.last().content.includes('Only the channel owner'), 'strangers cannot control the room');
  eq(w.app.tempVoice.getRecord(created.id).locked, false);
  i = await press('privacy', owner);
  assert(i.last().content.includes('private'), 'owner locks the room');
  eq(w.app.tempVoice.getRecord(created.id).locked, true);

  i = await press('limit', owner);
  eq(i.last().type, 'modal', 'LIMIT opens a modal');
  const submit = async (action, member, fields) => {
    const m = w.interaction('modal', { customId: `tvmodal:${action}:${created.id}`, user: member.user, member, channel: created, fields });
    await act(w, m);
    return m;
  };
  i = await submit('limit', owner, { value: '5' });
  eq(created.userLimit, 5, 'limit modal applied the user limit');
  i = await submit('block', owner, { value: stranger.id });
  assert(w.app.tempVoice.getRecord(created.id).blocked.includes(stranger.id), 'blocked member recorded');

  // Waiting room: switch it on, then an untrusted member gets parked there.
  i = await press('waiting', owner);
  assert(i.last().content.includes('Waiting room is **on**'), 'waiting room created from the panel');
  const waitingId = w.app.tempVoice.getRecord(created.id).waitingRoomId;
  assert(waitingId, 'waiting room id recorded');
  const guest = w.makeMember('100000000000000082', { name: 'Guest' });
  guest.voice.setChannel = async (ch) => { guest.voice.channelId = ch.id; };
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: guest, channelId: null },
    { guild: w.guild, member: guest, channelId: created.id },
  );
  eq(guest.voice.channelId, waitingId, 'an untrusted member is parked in the waiting room');

  // Two panels max per room: control panel + music panel, everything else swept.
  const stray = await created.send({ components: [{ type: 1, components: [{ type: 2, label: 'STRAY', style: 1, customId: 'stray' }] }] });
  const musicPanel = await created.send({ components: [{ type: 1, components: [{ type: 2, label: 'MUSIC', style: 1, customId: 'music:x' }] }] });
  const realGetPanel = w.app.music.getPanelRecord;
  w.app.music.getPanelRecord = (id) => (id === created.id ? { panelMessageId: musicPanel.id } : null);
  await w.app.tempVoice.enforceRoomPanels(created);
  w.app.music.getPanelRecord = realGetPanel;
  assert(stray.deleted, 'a third component message is swept out of the room');
  assert(!musicPanel.deleted, 'the music panel survives the sweep (two-panel rule)');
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
  assert(inChat.some((p) => JSON.stringify(p).includes('ticket:select')), 'ticket panel payload present');
  assert(inChat.some((p) => (p.components || []).length === 6), 'color panel (header + 5 rows) present');
  assert(inChat.some((p) => JSON.stringify(p).includes('games:toggle:')), 'games panel present');
  assert(inChat.some((p) => JSON.stringify(p).includes('picture:toggle:')), 'picture panel present');
  const dividers1 = w.sentTo(w.chat.id).filter((s) => s.payload.components?.length === 1 && s.payload.components[0].toJSON?.().type === 14);
  eq(dividers1.length, 3, 'a separator divider sits between ticket/color/games/picture');
  await cmd(w, w.admin, '.panels');
  assert(dividers1.every((s) => s.message.deleted), 're-running .panels deletes the old dividers instead of stacking duplicates');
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
  assert(panel.payload.allowedMentions.roles.includes(roleId), 'panel mentions the picture role');
  const json = JSON.stringify(panel.payload.components.map((c) => c.toJSON()));
  assert(json.includes(`<@&${roleId}>`), 'row mentions the role');
  assert(json.includes('Picture'), 'header says Picture');
  assert(json.includes(`picture:toggle:${roleId}`), 'pill button targets the role');
  assert(json.includes('"label":"0"'), 'pill shows the current member count');

  // One member wears the role -> refresh updates the pill count to 1.
  w.user2.roles.cache.set(roleId, w.guild.roles.cache.get(roleId));
  eq(await w.app.picturePanel.refreshPanel(), 'updated');
  const refreshed = JSON.stringify(panel.message.components.map((c) => c.toJSON()));
  assert(refreshed.includes('"label":"1"'), 'pill count follows the role members');

  const click = async (member) => {
    const i = w.interaction('button', { customId: `picture:toggle:${roleId}`, user: member.user, member, channel: w.chat, message: panel.message });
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
  panelCh.setPosition = async (pos) => { panelPosition = pos; };
  const first = await w.app.tempVoice.ensurePanelChannel();
  eq(panelPosition, 0, 'panel room is moved to the top of its category');
  eq(w.app.tempVoice.panelHidden(), true, 'panel room starts hidden while the owner edits (config)');
  assert(panelCh.overwriteEdits.some((e) => e.id === w.guild.id && e.perms.ViewChannel === false), '@everyone cannot see the panel room while hidden');
  eq(first.created, true, 'first ensure posts the panel');
  const panel = w.lastSent(panelCh.id);
  assert(panel.payload.flags & 32768, 'lobby panel is a Components V2 card');
  eq(panel.payload.files?.length || 0, 0, 'lobby panel is clean: no header image');
  const json = JSON.stringify(panel.payload.components[0].toJSON());
  assert(json.includes('"custom_id":"tvcreate"') && json.includes('CREATE VOICE'), 'CREATE VOICE button present');
  assert(!json.includes('"custom_id":"tv:name"') && !json.includes('"custom_id":"tv:privacy"'), 'the lobby shows no control buttons that would dead-end there');
  assert(json.includes('3 steps'), 'the lobby explains how it works');
  assert(json.includes(w.config.emojis.voice), 'create button uses the voice emoji');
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
  assert(i.last().content.includes('join any voice channel'), 'must be in voice to create');

  const owner = w.makeMember('100000000000000083', { name: 'Creator2' });
  owner.voice.channelId = w.voiceChannel.id;
  owner.voice.setChannel = async (ch) => { owner.voice.channelId = ch.id; };
  const createdBefore = (w.created || []).length;
  i = await click(owner);
  assert(i.last().content.includes('is ready'), 'click creates the room');
  eq((w.created || []).length, createdBefore + 1, 'exactly one room was created');
  i = await click(owner);
  assert(i.last().content.includes('already have a room'), 'second click is refused with the existing room');
  eq((w.created || []).length, createdBefore + 1, 'no duplicate room');

  await cmd(w, w.user, '.tvpanel');
  eq(lastText(w), "You don't have permission!");
  await cmd(w, w.admin, '.tvpanel');
  eq(w.sentTo(panelCh.id).length, 1, '.tvpanel refreshes instead of reposting');
  // Room-control buttons clicked in the lobby point back at CREATE VOICE.
  const lobbyClick = w.interaction('button', { customId: 'tv:privacy', user: owner.user, member: owner, channel: panelCh });
  await act(w, lobbyClick);
  assert(lobbyClick.last().content.includes('CREATE VOICE'), 'lobby control buttons explain themselves');
  // .tvpanel show/hide toggles member visibility (persisted in the DB).
  await cmd(w, w.admin, '.tvpanel show');
  eq(w.store.getPath('settings.tempVoicePanelHidden'), false);
  eq(panelCh.overwriteEdits.filter((e) => e.id === w.guild.id).at(-1).perms.ViewChannel, null, 'show removes the deny overwrite');
  await cmd(w, w.admin, '.tvpanel hide');
  eq(w.store.getPath('settings.tempVoicePanelHidden'), true);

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
  joiner.voice.setChannel = async (ch) => { joiner.voice.channelId = ch.id; };
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: joiner, channelId: null },
    { guild: w.guild, member: joiner, channelId: w.ch('tempVoiceCreator').id },
  );
  assert((w.created || []).some((ch) => ch.createOpts?.type === 2 && ch.createOpts?.parent === cat.id), 'temp rooms are created inside the panel category');
  w.cleanup();
});

const compJson = (payload) =>
  JSON.stringify((payload?.components || []).map((c) => (c && typeof c.toJSON === 'function' ? c.toJSON() : c)));

test('glory music (fake player): join posts help+panel once, search modal -> select -> play, controller-only pause, vote skip', async () => {
  const w = await newWorld();
  w.register();
  const music = w.app.music;
  music.enableFake();
  music.saveSettings(w.guild.id, { textChannelId: w.chat.id });
  const room = w.voiceChannel;
  const member = w.makeMember('100000000000000090', { name: 'MusicFan' });
  member.voice.channelId = room.id;

  await music.onVoiceState(
    { guild: w.guild, member, channelId: null },
    { guild: w.guild, member, channelId: room.id },
  );
  eq(w.sentTo(w.chat.id).length, 2, 'joining posts exactly the help message and the panel');
  const panelSent = w.sentTo(w.chat.id).at(-1);
  assert(panelSent.payload.flags & 32768, 'music panel is a Components V2 card');
  const panelJson = compJson(panelSent.payload);
  assert(panelJson.includes('Glory Music'), 'panel carries the Glory header');
  assert(panelJson.includes('Made by فهد اسد السججون'), 'panel carries the made-by signature');
  assert(panelJson.includes('Copyright © فهد اسد السججون'), 'panel carries the copyright line');
  assert(panelJson.includes(`music:play:${room.id}`), 'panel buttons target this voice channel');
  const rec = music.getPanelRecord(room.id);
  assert(rec && rec.panelMessageId, 'panel record persisted with its message id');

  // Moving out and back in must not duplicate help/panel.
  await music.onVoiceState(
    { guild: w.guild, member, channelId: room.id },
    { guild: w.guild, member, channelId: null },
  );
  member.voice.channelId = room.id;
  await music.onVoiceState(
    { guild: w.guild, member, channelId: null },
    { guild: w.guild, member, channelId: room.id },
  );
  eq(w.sentTo(w.chat.id).length, 2, 'rejoining does not repost help or panel');

  const clickBtn = async (customId, who) => {
    const i = w.interaction('button', { customId, user: who.user, member: who, channel: w.chat });
    await act(w, i);
    return i;
  };

  // PLAY opens the search modal; submitting it returns a results select.
  let i = await clickBtn(`music:play:${room.id}`, member);
  eq(i.last().type, 'modal', 'PLAY opens a modal');
  assert(compJson({ components: [i.last().modal] }).includes(`musicmodal:search:${room.id}`), 'search modal targets the room');
  const submit = w.interaction('modal', {
    customId: `musicmodal:search:${room.id}`,
    user: member.user, member, channel: w.chat, fields: { query: 'الحبس واعر' },
  });
  await act(w, submit);
  const edit = submit.responses.find((r) => r.type === 'edit');
  assert(edit, 'search results are shown');
  const editJson = compJson(edit);
  assert(editJson.includes('musicselect:search:'), 'results use a select menu');
  assert(editJson.includes('الحبس واعر'), 'results carry the searched song');
  const token = editJson.match(/musicselect:search:([0-9a-f]+)/)[1];

  const pick = w.interaction('select', {
    customId: `musicselect:search:${token}`,
    user: member.user, member, channel: w.chat, values: ['0'],
  });
  await act(w, pick);
  eq(pick.responses[0].type, 'defer', 'song pick is acknowledged immediately (no Discord timeout)');
  assert(pick.responses[1].content.includes('Loading'), 'pick shows Loading while the track loads');
  assert(pick.last().content.includes('Now playing'), 'choosing a result starts playback and confirms');
  const session = music.getSession(w.guild.id);
  assert(session.current && session.current.title.includes('الحبس واعر'), 'picked song is current');
  eq(session.current.requestedBy, member.id, 'requester recorded on the track');
  const panelMsg = w.chat.messageStore.get(rec.panelMessageId);
  assert(panelMsg && panelMsg.edits && panelMsg.edits.length > 0, 'panel was edited in place, not reposted');
  assert(compJson(panelMsg.edits.at(-1)).includes('الحبس واعر'), 'panel now shows the playing song');
  session.loading = true;
  await music.updatePanel(rec, session);
  assert(compJson(panelMsg.edits.at(-1)).includes('Loading'), 'panel shows Loading while a track is loading');
  session.loading = false;
  await music.updatePanel(rec, session);

  // Pause is controller-only: a random listener is refused, TempVoice owner works.
  const stranger = w.makeMember('100000000000000091', { name: 'Stranger' });
  stranger.voice.channelId = room.id;
  i = await clickBtn(`music:pause:${room.id}`, stranger);
  assert(i.last().content.includes('cannot control'), 'non-controller pause refused ephemerally');
  w.app.store.collection('tempVoice').set(room.id, { channelId: room.id, guildId: w.guild.id, ownerId: member.id, trusted: [] });
  i = await clickBtn(`music:pause:${room.id}`, member);
  assert(i.last().content.includes('Paused'), 'room owner pauses');
  eq(session.paused, true, 'session is paused');
  assert(session._progressTimer, 'panel keeps refreshing while paused');
  i = await clickBtn(`music:resume:${room.id}`, member);
  assert(i.last().content.includes('Resumed'), 'room owner resumes');

  // Vote skip: 3 listeners -> 2 votes needed, duplicates refused.
  music.saveSettings(w.guild.id, { voteSkip: true });
  const member2 = w.makeMember('100000000000000092', { name: 'Listener2' });
  member2.voice.channelId = room.id;
  await music.enqueue(session, [{ title: 'Second Song', author: 'A', uri: 'https://x/2', durationMs: 60000, sourceName: 'youtube', identifier: 'x2', encoded: 'fake-track-2' }], { id: member.id, name: 'MusicFan' });
  eq(session.queue.length, 1, 'second song queued');
  i = await clickBtn(`music:skip:${room.id}`, stranger);
  assert(i.last().content.includes('Vote registered'), `first vote registered (${i.last().content})`);
  eq(session.current.title.includes('الحبس'), true, 'still on the first song after one vote');
  i = await clickBtn(`music:skip:${room.id}`, stranger);
  assert(i.last().content.includes('already voted'), 'duplicate vote refused');
  i = await clickBtn(`music:skip:${room.id}`, member2);
  assert(i.last().content.includes('Skipped'), 'second listener completes the vote');
  eq(session.current.title, 'Second Song', 'skip advanced to the next song');
  w.cleanup();
});

test('glory music (fake player): favorites toggle, queue pagination, filters, admin settings, stop', async () => {
  const w = await newWorld();
  w.register();
  const music = w.app.music;
  music.enableFake();
  music.saveSettings(w.guild.id, { textChannelId: w.chat.id });
  const room = w.voiceChannel;
  const owner = w.makeMember('100000000000000093', { name: 'RoomBoss' });
  owner.voice.channelId = room.id;
  await music.onVoiceState(
    { guild: w.guild, member: owner, channelId: null },
    { guild: w.guild, member: owner, channelId: room.id },
  );
  const session = music.getSession(w.guild.id);
  assert(session, 'session created on join');
  const tracks = Array.from({ length: 12 }, (_, k) => ({
    title: `Track ${k + 1}`, author: 'DJ', uri: `https://x/${k + 1}`, durationMs: 60000,
    sourceName: 'youtube', identifier: `t${k + 1}`, encoded: `fake-track-${k + 1}`,
  }));
  await music.enqueue(session, tracks, { id: owner.id, name: 'RoomBoss' });
  eq(session.current.title, 'Track 1', 'first track playing');
  eq(session.queue.length, 11, 'eleven songs waiting');

  const clickBtn = async (customId, who) => {
    const i = w.interaction('button', { customId, user: who.user, member: who, channel: w.chat });
    await act(w, i);
    return i;
  };

  let i = await clickBtn(`music:queue:${room.id}`, owner);
  let queueJson = compJson(i.last());
  assert(queueJson.includes('Track 2') && queueJson.includes('Page 1/2'), 'queue page 1 lists upcoming songs');
  i = await clickBtn(`music:queue:${room.id}:2`, owner);
  eq(i.last().type, 'update', 'pagination updates the ephemeral queue message');
  queueJson = compJson(i.last());
  assert(queueJson.includes('Track 12') && queueJson.includes('Page 2/2'), 'queue page 2 shows the last song');

  i = await clickBtn(`music:fav:${room.id}`, owner);
  assert(i.last().content.includes('favorites'), 'favorite confirmed');
  eq(music.isFavorite(owner.id, session.current), true, 'current song saved to favorites');
  i = await clickBtn(`music:fav:${room.id}`, owner);
  eq(music.isFavorite(owner.id, session.current), false, 'favorite toggles off');

  const admin = w.admin;
  admin.voice.channelId = room.id;
  i = await clickBtn(`music:filters:${room.id}`, owner);
  assert(i.last().content.includes('cannot control'), 'filters are controller-only');
  i = await clickBtn(`music:filters:${room.id}`, admin);
  assert(compJson(i.last()).includes(`musicselect:filter:${room.id}`), 'admin gets the filter select');
  const filterPick = w.interaction('select', {
    customId: `musicselect:filter:${room.id}`, user: admin.user, member: admin, channel: w.chat, values: ['bassboost'],
  });
  await act(w, filterPick);
  assert(filterPick.last().content.includes('Bass Boost'), 'filter applied and confirmed');
  eq(session.filter, 'bassboost', 'session filter stored');
  assert(session.adapter && Array.isArray(session.adapter.filters?.equalizer), 'equalizer bands sent to the player');

  i = await clickBtn(`music:settings:${room.id}`, owner);
  assert(i.last().content.includes('Only admins'), 'settings panel is admin-only');
  i = await clickBtn(`music:settings:${room.id}`, admin);
  const settingsJson = compJson(i.last());
  assert(settingsJson.includes(`musicset:djrole:${room.id}`), 'settings panel has the DJ role picker');
  assert(settingsJson.includes('Music Settings'), 'settings panel titled');

  const djPick = w.interaction('select', {
    customId: `musicset:djrole:${room.id}`, user: admin.user, member: admin, channel: w.chat, values: ['1561045275643215992'],
  });
  await act(w, djPick);
  eq(music.getSettings(w.guild.id).djRoleId, '1561045275643215992', 'DJ role saved');
  const votePick = w.interaction('select', {
    customId: `musicset:toggle:${room.id}`, user: admin.user, member: admin, channel: w.chat, values: ['toggle:voteSkip'],
  });
  await act(w, votePick);
  eq(music.getSettings(w.guild.id).voteSkip, true, 'vote skip toggled on');

  i = await clickBtn(`musicset:volume:${room.id}`, admin);
  eq(i.last().type, 'modal', 'default volume opens a modal');
  const volSubmit = w.interaction('modal', {
    customId: `musicsetmodal:defaultVolume:${room.id}`,
    user: admin.user, member: admin, channel: w.chat, fields: { volume: '55' },
  });
  await act(w, volSubmit);
  eq(music.getSettings(w.guild.id).defaultVolume, 55, 'default volume saved');

  i = await clickBtn(`music:stop:${room.id}`, admin);
  assert(i.last().content.includes('Stopped'), 'stop confirmed');
  eq(session.current, null, 'stop clears the current track');
  eq(session.queue.length, 0, 'stop clears the queue');
  eq(session.connected, false, 'stop disconnects when not in 24/7 mode');

  // A failed load shows INSIDE the panel (edited in place) — no new chat
  // messages are posted for playback events.
  session.lastFailed = { title: 'Broken Song', at: Date.now() };
  const rec2 = music.getPanelRecord(room.id);
  await music.updatePanel(rec2, session);
  const panelMsg2 = w.chat.messageStore.get(rec2.panelMessageId);
  assert(compJson(panelMsg2.edits.at(-1)).includes("Couldn't load"), 'failed track is shown inside the panel itself');
  eq(
    w.sentTo(w.chat.id).filter((s) => s.payload.content && String(s.payload.content).includes("Couldn't play")).length,
    0,
    'no extra failure messages are posted to the chat',
  );
  w.cleanup();
});

test('music: last listener leaves the room -> bot returns to the voice247 seat after the grace', async () => {
  const w = await newWorld();
  w.register();
  const music = w.app.music;
  music.enableFake();
  music.homeReturnMs = 10; // test-friendly grace (product value: 10s)
  w.app.voice.seedDefault();
  // The owner wants the return even when24/7 mode is on and auto-disconnect is off.
  music.saveSettings(w.guild.id, { textChannelId: w.chat.id, mode247: true, autoDisconnect: false });
  const room = w.makeChannel('160000000000000011', { name: 'music-room', voice: true });
  const listener = w.makeMember('100000000000000097', { name: 'Listener' });
  listener.voice.channelId = room.id;

  const session = music.getOrCreateSession(w.guild.id, room.id, w.chat.id);
  await music.connectSession(session);
  assert(session.connected, 'session connected in the music room');

  // The last listener leaves: after the grace the bot must go back home.
  listener.voice.channelId = null;
  await music.onVoiceState(
    { guild: w.guild, member: listener, channelId: room.id },
    { guild: w.guild, member: listener, channelId: null },
  );
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert(!session.connected, 'the emptied room is left after the grace period');
  eq((w.voiceLib.joinCalls || []).at(-1)?.channelId, w.config.channels.voice247, 'the bot is back in the voice247 seat');

  // A listener coming back inside the window cancels the move.
  await music.connectSession(session);
  assert(session.connected, 'reconnected for the returning listener');
  listener.voice.channelId = null;
  await music.onVoiceState(
    { guild: w.guild, member: listener, channelId: room.id },
    { guild: w.guild, member: listener, channelId: null },
  );
  listener.voice.channelId = room.id;
  await music.onVoiceState(
    { guild: w.guild, member: listener, channelId: null },
    { guild: w.guild, member: listener, channelId: room.id },
  );
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert(session.connected, 'a listener back inside the grace window keeps the bot in the room');
  w.cleanup();
});

test('glory music: panels post while Lavalink is disabled, PLAY opens search natively (remote mode), and no music slash commands exist', async () => {
  const w = await newWorld();
  w.register();
  const music = w.app.music;
  eq(music.fake, false, 'fake player off by default');
  eq(music.configured, false, 'lavalink disabled in the test world');
  assert(!definitions().some((d) => /music|play|song|skip/i.test(d.name)), 'no music slash commands are registered');
  music.saveSettings(w.guild.id, { textChannelId: w.chat.id });
  const room = w.voiceChannel;
  const member = w.makeMember('100000000000000094', { name: 'Hopeful' });
  member.voice.channelId = room.id;
  await music.onVoiceState(
    { guild: w.guild, member, channelId: null },
    { guild: w.guild, member, channelId: room.id },
  );
  eq(w.sentTo(w.chat.id).length, 2, 'help and panel still post without a backend');
  assert(compJson(w.lastSent(w.chat.id).payload).includes('Idle'), 'panel shows the idle state');
  const i = w.interaction('button', { customId: `music:play:${room.id}`, user: member.user, member, channel: w.chat });
  await act(w, i);
  eq(i.last().type, 'modal', 'PLAY opens the search modal without any Lavalink node (native/remote)');
  w.cleanup();
});

test('music worker mode: commands ignored, no chat replies, no panels (audio node only)', async () => {
  process.env.GLORY_MUSIC_WORKER = '1';
  try {
    const w = await newWorld();
    w.register();
    eq(w.app.isMusicWorker, true, 'worker flag detected');
    w.app.music.enableFake();
    eq(w.app.music.mode, 'worker', 'worker mode is the dumb audio node');
    await cmd(w, w.admin, '.help');
    eq(w.sentTo(w.chat.id).length, 0, 'workers never answer chat commands');
    await ready.execute(w.app);
    eq((w.voiceLib.joinCalls || []).length, 0, 'worker never joins the 24/7 voice seat');
    w.app.music.saveSettings(w.guild.id, { textChannelId: w.chat.id });
    const member = w.makeMember('100000000000000095', { name: 'WorkerFan' });
    const room = w.voiceChannel;
    member.voice.channelId = room.id;
    await w.app.music.onVoiceState(
      { guild: w.guild, member, channelId: null },
      { guild: w.guild, member, channelId: room.id },
    );
    eq(w.sentTo(w.chat.id).length, 0, 'workers post no panels (all panels belong to the main bot)');
    // Nor do workers welcome or log joins — audio only.
    const joiner = w.makeMember('100000000000000094', { name: 'JoinerGuy' });
    const beforeWelcome = w.sentTo(w.config.channels.firstWelcome).length;
    const beforeLogs = w.sentTo(w.config.channels.memberLogs).length;
    w.client.emit('guildMemberAdd', joiner);
    await w.sleep(60);
    eq(w.sentTo(w.config.channels.firstWelcome).length, beforeWelcome, 'workers never send welcome cards');
    eq(w.sentTo(w.config.channels.memberLogs).length, beforeLogs, 'workers never post join logs');
    w.cleanup();
  } finally {
    delete process.env.GLORY_MUSIC_WORKER;
  }
});

test('worker control listener: a REST pass over the control channel hears the main bot without the Message Content Intent', async () => {
  process.env.GLORY_MUSIC_WORKER = '1';
  try {
    const w = await newWorld();
    w.register();
    const music = w.app.music;
    music.enableFake(); // the join runs on the fake adapter, never a real voice connection
    const ctrlId = music.controlChannelId();
    assert(ctrlId, 'the control channel is configured');
    const ctrl = w.makeChannel(ctrlId, { name: 'music-control' });
    const mainId = String(w.config.music.mainBotId);
    const room = w.voiceChannel;
    const claims = () => w.sentTo(ctrlId).filter((s) => String(s.payload.content || '').includes('"event":"claimed"'));

    // This line is only visible through a REST read: with the Message Content
    // Intent off, Discord delivers MESSAGE_CREATE with an empty content field.
    w.makeMessage({
      channel: ctrl,
      author: { id: mainId, bot: true, tag: 'Glory#0001' },
      content: encodeControl({ type: 'join', room: room.id, guildId: w.guild.id }),
    });
    // Plain chatter from the main bot is not a command.
    w.makeMessage({ channel: ctrl, author: { id: mainId, bot: true }, content: 'just talking' });

    eq(await music._controlPollTick(), true, 'the poll tick hears the main bot over REST');
    eq(claims().length, 1, 'the room was claimed exactly once');
    eq(await music._controlPollTick(), false, 'a second pass replays nothing (dedup by message id)');
    eq(claims().length, 1, 'still exactly one claim after the replayed pass');

    // A forged line from anyone else is never a command.
    w.makeMessage({
      channel: ctrl,
      author: { id: w.admin.id, bot: false },
      content: encodeControl({ type: 'join', room: w.makeChannel('1582149663815901185', { name: 'other-room' }).id, guildId: w.guild.id }),
    });
    eq(await music._controlPollTick(), false, 'a line from another bot/user is ignored');
    eq(claims().length, 1, 'the impostor line never claimed anything');
    w.cleanup();
  } finally {
    delete process.env.GLORY_MUSIC_WORKER;
  }
});

test('/rec saves a roles+channels snapshot to the DB; restore is log-manager only', async () => {
  const w = await newWorld();
  const slash = async (name, member, options) => {
    const i = w.interaction('chat', { commandName: name, member, user: member.user, options, channel: w.chat });
    await act(w, i);
    return i;
  };
  let i = await slash('rec', w.user, { sub: 'save' });
  eq(i.last().content, "You don't have permission!");
  eq(w.store.getPath(`backups.${w.guild.id}`), undefined, 'denied /rec saves nothing');
  const logMgr = w.makeMember('100000000000000071', { name: 'RecMgr', roleIds: [w.config.permissions.staffManagerRole] });
  i = await slash('rec', logMgr, { sub: 'save' });
  assert(i.last().content.includes('Snapshot saved'), 'save is confirmed');
  const current = w.store.getPath(`backups.${w.guild.id}.current`);
  eq(current.roles.length, w.guild.roles.cache.size, 'every role was recorded');
  eq(current.channels.length, w.guild.channels.cache.size, 'every room was recorded');
  assert(JSON.stringify(current), 'the stored snapshot is JSON-safe');
  i = await slash('rec', logMgr, { sub: 'restore' });
  assert(i.last().content.includes('Snapshot restored'), 'restore runs against the just-saved snapshot');
  assert(i.last().content.includes('admin roles skipped'), 'admin roles are reported as skipped, never touched');
  w.cleanup();
});

test('expired interactions on deleted messages are ignored quietly', async () => {
  const w = await newWorld();
  const i = w.interaction('button', { customId: `roleclose:rolepick:${w.user2.id}:${w.admin.id}`, user: w.admin.user, member: w.admin, message: { delete: async () => {} } });
  i.update = async () => { const e = new Error('Unknown Message'); e.code = 10008; throw e; };
  await act(w, i);
  const j = w.interaction('button', { customId: 'ticket:close', user: w.admin.user, member: w.admin, channel: w.chat });
  j.reply = async () => { const e = new Error('Unknown interaction'); e.code = 10062; throw e; };
  await act(w, j);
  assert(true);
  w.cleanup();
});

test('workers mode startup: panels and slash still set up, but the main bot never takes the 24/7 voice seat', async () => {
  const w = await newWorld();
  w.register();
  eq(w.config.music.mode, 'workers', 'the repo config runs the main bot in workers mode');
  assert(await ready.execute(w.app));
  eq(w.voiceLib.joinCalls.length, 0, 'the main bot stays out of voice — audio nodes own the rooms');
  assert(w.slashDefs.length > 0, 'slash commands still register');
  assert(w.sent.some((s) => s.channelId === w.config.channels.tempVoicePanel), 'panels still post');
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
  w.client.emit('guildMemberRemove', w.user);
  await w.sleep(50);
  for (const key of ['deletedMessages', 'serverLogs', 'moderationLogs', 'memberLogs']) assert(w.sentTo(w.config.channels[key]).length >= 1, key);
  eq(w.sentTo(w.config.channels.editedMessages).length, 2, 'edited + deleted share a room');
  w.cleanup();
});

test('startup is repeatable (no duplicate listeners/timers/panels) and shutdown flushes data', async () => {
  const w = await newWorld();
  // This world stands for a standalone main bot: in workers mode the startup
  // seat is skipped on purpose (covered by the dedicated test below).
  w.config.music.mode = 'local';
  eq(w.register() > 5, true);
  eq(w.register(), 0, 'second registration is a no-op');
  eq(w.client.listenerCount('messageCreate'), 1);
  eq(w.client.listenerCount('interactionCreate'), 1);
  assert(await ready.execute(w.app));
  eq(await ready.execute(w.app), false, 'duplicate ready ignored');
  eq(w.client.presence.activities[0].name, 'Glory | .help');
  eq(w.client.presence.activities[0].type, 3);
  eq(w.slashDefs.length, 15, '10 original commands + /xp + /lvl + /logs + /rec + /rst');
  eq(w.app.guildId, w.guild.id);
  eq(w.voiceLib.joinCalls.length, 1);
  eq(w.sent.length, 2, 'startup posts the TempVoice lobby panel (once) + the daily partner opening');
  const lobbyPost = w.sent.find((s) => s.channelId === w.config.channels.tempVoicePanel);
  assert(lobbyPost, 'the lobby panel lands in the panel channel');
  assert(JSON.stringify(lobbyPost.payload.components[0].toJSON()).includes('tvcreate'), 'the lobby panel carries CREATE VOICE');
  assert(w.sent.some((s) => s.channelId === w.config.channels.dailyPartner && String(s.payload.content || '').includes('افتتاح يومي')), 'the daily partner opening lands in its room');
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
  eq(w.app.coins.balance(g, w.user.id), 0, 'coins wiped');
  eq(w.app.coins.balance(g, w.user2.id), 0, 'every member coins wiped');
  const after = w.app.levels.user(g, w.user.id);
  eq([after.level, after.messages, after.rewardsGiven.length], [0, 0, 0], 'levels wiped');
  w.cleanup();
});

test('worker kicked out of voice rejoins its home seat (and playing room)', async () => {
  const w = await newWorld();
  w.register();
  const { WorkerNode } = require('../src/music/workerNode');
  const room = w.voiceChannel;
  const node = new WorkerNode(w.app, { fake: true, sendStatus: async () => {} });
  node._ownId = () => '159999999999999777';
  w.app.workerHomeChannelId = room.id;
  eq(await node.seatHome(w.guild), true, 'worker seated at home');
  const firstHome = node.homeAdapter;
  // Gateway now says the bot is out (someone kicked it).
  w.guild.voiceStates.cache.set('159999999999999777', { id: '159999999999999777', channelId: null });
  eq(await node.seatHome(w.guild), true, 'seatHome retakes the seat after a kick');
  assert(node.homeAdapter && node.homeAdapter !== firstHome, 'a fresh home adapter was seated');
  w.cleanup();
});

run('integration tests');
