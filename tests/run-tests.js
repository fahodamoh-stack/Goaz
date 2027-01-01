'use strict';

// Unit tests: config, store, math, XP, rewards, rank card, welcome gif, relay, emoji, shop, logging, panels.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld, pngBuffer, ROOT } = require('./helpers/mocks');
const { Store } = require('../src/database/store');
const { loadConfig, validateConfig } = require('../src/utils/config');
const { makeMath } = require('../src/systems/levelMath');
const { parseDuration, takeDuration } = require('../src/utils/time');
const { parseMessage } = require('../src/commands');
const { resolveTarget } = require('../src/utils/resolveTarget');
const { detectImageType, Assets } = require('../src/utils/assets');
const { countGifFrames, createCanvas } = require('../src/utils/draw');
const { isValidToken } = require('../src/utils/token');
const { Cooldowns } = require('../src/utils/cooldown');
const emojiUtil = require('../src/utils/emoji');
const { handleRelay } = require('../src/systems/relay');
const autoEmoji = require('../src/systems/autoEmoji');
const { renderWelcomeGif, sendWelcome } = require('../src/welcome/welcome');
const { barPalette, renderRankCard, buildRankMessage } = require('../src/systems/rankCard');
const { ROUTES } = require('../src/logs/events');
const { logModeration } = require('../src/moderation/moderation');
const { ROUTE_KEYS } = require('../src/logs/logger');
const { createLogger } = require('../src/musicbot/utils/logger');
const { handleThreadCreate, catchUpForumThanks } = require('../src/systems/forum');
const { recordJoin, recordLeave, recordMessage, sendDailyStats } = require('../src/systems/stats');
const roleImages = require('../src/systems/roleImages');
const { findIds } = require('../src/systems/idMentions');
const backup = require('../src/systems/backup');
const { ACTIONS: TV_ACTIONS, VOICE_ACTIONS: TV_SETTINGS_ACTIONS } = require('../src/systems/tempVoice');

const config = loadConfig(ROOT);
const math = makeMath(config.levelSystem);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'glory-unit-'));

test('config: valid snowflakes and spec IDs', () => {
  eq(validateConfig(config), []);
  eq(config.guildId, '0');
  eq(config.prefix, '.');
  eq(config.channels.relay, '1560996806345629706');
  eq(config.channels.badwordLogs, '1585587676457734215');
  eq(config.channels.rankRoom, '1579929924712669416');
  assert(/^\d{15,20}$/.test(String(config.channels.deletedMessages)), 'deletedMessages channel id configured');
  assert(/^\d{15,20}$/.test(String(config.channels.editedMessages)), 'editedMessages channel id configured');
  // The owner moved the bot-control role; buyBotId still points at an active
  // manager role (it is listed in roleManagerRoles), so they are no longer equal.
  eq(config.roles.admin, '1576700291892384065');
  assert(config.permissions.roleManagerRoles.includes(config.buyBotId), 'buyBotId is still an active manager role');
  eq(config.commandSuccessEmoji, '1580923175489896448');
  eq(config.emojis.caution, '1579914731689345105', 'the owner-chosen caution emoji is the warning emoji');
  assert(
    config.embedStyle.emojis.warning.includes('1579914731689345105'),
    'embed theme warning uses the caution emoji',
  );
  assert(
    !/[\u2600-\u27BF\u{1F000}-\u{1FAFF}]/u.test(config.embedStyle.emojis.warning),
    'no unicode warning symbol remains in the theme',
  );
  assert(
    Object.values(config.ticketOptions).every((o) => !o.emoji),
    'ticket options carry no emojis',
  );
  eq(config.sticker.welcome, '749054660769218631');
  eq(Object.keys(config.reactionRoles).length, 5);
  eq(Object.keys(config.shop.items).length, 5);
  eq(config.levelSystem.statusTiers[3].roleId, config.roles.status100DisplayOnly); // same role id, two namespaces
  eq(config.levelSystem.voiceXpEnabled, true);
  assert(config.levelSystem.voiceXpPerMinute > 0, 'voiceXpPerMinute is configurable');
  eq(validateConfig({ ...config, channels: { ...config.channels, relay: 'abc' } }).length, 1);
});

test('warning emoji map: config, 777 bot, log timeout and embed theme all use the owner-chosen emoji', () => {
  const { EMOJIS } = require('../src/bot777/utils/emojis');
  const { LOG_EMOJI_IDS } = require('../src/logs/logEmojis');
  eq(EMOJIS.warning.id, config.emojis.caution);
  eq(EMOJIS.warning.name, '687088kawaiicaution');
  eq(LOG_EMOJI_IDS.timeout, config.emojis.caution);
  for (const key of ['error', 'warning']) {
    eq(config.embedStyle.emojis[key], `<:687088kawaiicaution:${config.emojis.caution}>`);
  }
});

test('store: get/set/collection/debounce/flush/atomic save/reload', async () => {
  const dir = tmp();
  const file = path.join(dir, 'milan-db.json');
  const store = new Store(file, { debounceMs: 30 });
  for (const k of [
    'settings',
    'tickets',
    'warnings',
    'autoEmoji',
    'messages',
    'levels',
    'coins',
    'inventories',
    'shopItems',
    'colorsPanel',
    'gamesPanel',
    'invites',
    'meta',
  ])
    assert(k in store.data, `default key ${k}`);
  eq(
    store.getPath('settings.levelSystem.textXpPerMessage'),
    undefined,
    'the DB never pins XP defaults over config.json (M8)',
  );
  eq(store.getPath('nope.deep', 'fb'), 'fb');
  const before = store.saveCount;
  store.setPath('levels.g.u', { messages: 1 });
  store.setPath('levels.g.u2', { messages: 2 });
  store.collection('coins').set('g', { u: 5 });
  assert(store.saveCount === before, 'writes are debounced');
  await new Promise((r) => setTimeout(r, 80));
  eq(store.saveCount, before + 1);
  assert(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')), 'no tmp file left (atomic rename)');
  store.setPath('meta.x', 1);
  store.flush();
  eq(JSON.parse(fs.readFileSync(file, 'utf8')).meta.x, 1);
  const reopened = new Store(file);
  eq(reopened.getPath('levels.g.u2.messages'), 2);
  eq(reopened.collection('coins').get('g').u, 5);
  fs.writeFileSync(file, '{broken');
  const recovered = new Store(file);
  assert(recovered.getPath('settings.prefix') === null, 'corrupt file recovers with defaults');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('store: prototype keys cannot be read, written or polluted through paths or collections', () => {
  const dir = tmp();
  const file = path.join(dir, 'milan-db.json');
  const store = new Store(file, { debounceMs: 10 });
  // Inherited members are not data: reads fall back instead of leaking functions.
  eq(store.getPath('settings.toString', 'fb'), 'fb');
  eq(store.getPath('constructor', 'fb'), 'fb');
  eq(store.collection('tickets').get('toString'), undefined);
  // Writes through dangerous path segments are rejected and change nothing.
  for (const p of [
    '__proto__.polluted',
    'settings.__proto__.polluted',
    'settings.constructor.prototype.polluted',
    'a.prototype.b',
  ]) {
    let threw = false;
    try {
      store.setPath(p, 'yes');
    } catch (_) {
      threw = true;
    }
    assert(threw, `unsafe path rejected: ${p}`);
  }
  eq({}.polluted, undefined, 'Object.prototype is untouched by setPath');
  eq(store.deletePath('__proto__.polluted'), false);
  eq(store.deletePath('settings.constructor'), false);
  const tickets = store.collection('tickets');
  let threw = false;
  try {
    tickets.set('__proto__', { polluted: true });
  } catch (_) {
    threw = true;
  }
  assert(threw, 'unsafe collection key rejected');
  eq(tickets.delete('__proto__'), false);
  eq(Object.getPrototypeOf(tickets.data), Object.prototype, 'collection prototype unchanged');
  eq({}.polluted, undefined, 'Object.prototype is untouched by collection.set');
  // Normal dotted paths and own keys still work.
  store.setPath('settings.logChannels.joinLogs', '123');
  eq(store.getPath('settings.logChannels.joinLogs'), '123');
  tickets.set('123', { userId: 'u' });
  eq(tickets.get('123').userId, 'u');
  store.flush();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('duration parsing: s/sec/ثانية m/min/دقيقة h/ساعة d/يوم', () => {
  eq(parseDuration('10s'), 10000);
  eq(parseDuration('5sec'), 5000);
  eq(parseDuration('30ثانية'), 30000);
  eq(parseDuration('2m'), 120000);
  eq(parseDuration('3min'), 180000);
  eq(parseDuration('4دقيقة'), 240000);
  eq(parseDuration('1h'), 3600000);
  eq(parseDuration('2ساعة'), 7200000);
  eq(parseDuration('1d'), 86400000);
  eq(parseDuration('3يوم'), 259200000);
  eq(parseDuration('abc'), null);
  eq(parseDuration('1.5h'), 5400000, 'decimal hours');
  eq(parseDuration('0.5m'), 30000, 'decimal minutes');
  eq(parseDuration('10h'), 36000000, 'plain hours as asked');
  eq(parseDuration('-2h'), null, 'no negative durations');
  eq(takeDuration(['10', 'min', 'reason']), { ms: 600000, consumed: 2 });
  eq(takeDuration(['1.5h', 'reason']), { ms: 5400000, consumed: 1 });
  // Any normal number with a unit, as asked for .تايم:
  eq(parseDuration('10m'), 600000, '10m');
  eq(parseDuration('10H'), 36000000, 'uppercase unit');
  eq(parseDuration('45m'), 2700000, '45m');
  eq(parseDuration('5h'), 18000000, '5h');
  eq(parseDuration('1h30m'), 5400000, 'composite 1h30m');
  eq(parseDuration('2d3h'), 2 * 86400000 + 3 * 3600000, 'composite 2d3h');
  eq(parseDuration('2w'), 14 * 86400000, 'weeks');
  eq(parseDuration('٣ساعة'), 3 * 3600000, 'Arabic-Indic digits');
  eq(takeDuration(['10h', 'spam']), { ms: 36000000, consumed: 1 });
  eq(takeDuration(['10m', 'spam']), { ms: 600000, consumed: 1 });
  eq(takeDuration(['1h', '30m', 'spam']), { ms: 5400000, consumed: 2 }, 'split composite');
  // A bare normal number counts as minutes only where the caller says so (.تايم):
  eq(takeDuration(['10'], { defaultUnit: 'm' }), { ms: 600000, consumed: 1 }, 'bare 10 = 10 minutes');
  eq(takeDuration(['45', 'spam'], { defaultUnit: 'm' }), { ms: 2700000, consumed: 1 }, 'bare 45 with reason');
  eq(takeDuration(['10']), { ms: null, consumed: 0 }, 'bare number alone is not a duration by default (softban-safe)');
});

test('level math (one XP curve): formula, inverse, progress and speed scaling', () => {
  const { createCurve } = require('../src/systems/xpCurve');
  const curve = createCurve(config.levelSystem);
  eq(config.levelSystem.curve.scale, 25);
  // xp for level L = scale × L × (L + 1) / speed
  eq(
    [0, 1, 2, 10, 50, 100, 101].map((lv) => math.xpForLevel(lv)),
    [0, 50, 150, 2750, 63750, 252500, 257550],
  );
  for (let lv = 1; lv <= 101; lv += 1) {
    assert(math.xpForLevel(lv) > math.xpForLevel(lv - 1), `strictly increasing at ${lv}`);
    eq(math.levelFromXp(math.xpForLevel(lv)), lv, `inverse ${lv}`);
    eq(math.levelFromXp(math.xpForLevel(lv) - 1), lv - 1, `one xp short of ${lv}`);
  }
  eq(math.levelFromXp(0), 0);
  eq(math.levelFromXp(999999999), math.maxLevel, 'the top of the ladder is capped');
  eq(math.xpForLevel(500), math.xpForLevel(math.maxLevel), 'no level above maxLevel');
  // progress counts inside the current level, so caption and percent agree
  const p = math.progress(100);
  eq([p.level, p.current, p.next, p.pct, p.isMax], [1, 50, 100, 50, false]);
  eq(math.progress(0), { level: 0, xp: 0, current: 0, next: 50, pct: 0, isMax: false });
  const top = math.progress(math.xpForLevel(math.maxLevel));
  eq([top.level, top.isMax, top.pct], [math.maxLevel, true, 100]);
  eq(math.xpToNext(math.xpForLevel(math.maxLevel)), 0);
  // /xp speed scales the whole curve (2 = twice as fast)
  const fast = makeMath({ ...config.levelSystem, xpSpeed: 2 });
  eq([fast.xpForLevel(1), fast.xpForLevel(100), fast.levelFromXp(25)], [25, 126250, 1]);
  eq(makeMath({ ...config.levelSystem, xpSpeed: 0.5 }).xpForLevel(1), 100);
  eq(makeMath({ ...config.levelSystem, xpSpeed: 999 }).xpForLevel(1), 5, 'speed is clamped to 10x');
  eq(makeMath({ ...config.levelSystem, xpSpeed: 0 }).xpForLevel(1), 50, 'invalid speed falls back to 1x');
  // message helpers are derived from the curve at the current text rate
  eq(math.requiredMessages(1), Math.ceil(50 / config.levelSystem.textXpPerMessage));
  eq(math.levelFromMessages(math.requiredMessages(1)), 1);
  eq(math.requiredMessages(0), 0);
  eq(curve.maxLevel, config.levelSystem.maxLevel);
});

test('rewards, status tiers and bar bands follow the decided boundaries', () => {
  eq(
    [1, 24, 25, 49, 50, 74, 75, 99, 100, 101].map((l) => math.rewardCoins(l)),
    [100, 100, 250, 250, 500, 500, 1000, 1000, 1000, 1000],
  );
  eq(
    [1, 24, 25, 49, 50, 74, 75, 100, 150].map((l) => math.statusTier(l).name),
    ['Yellow', 'Yellow', 'Green', 'Green', 'Blue', 'Blue', 'Purple', 'Purple', 'Purple'],
  );
  eq(
    [1, 29, 30, 59, 60, 98, 99, 100].map((p) => math.barBand(p).file),
    ['bar.1.png', 'bar.1.png', 'bar.2.png', 'bar.2.png', 'bar.3.png', 'bar.3.png', 'bar.4.png', 'bar.4.png'],
  );
});

test('role images: config files exist, highest mapped role wins, special user overrides', () => {
  const fakeApp = { config, store: { getPath: () => undefined } };
  const files = [
    ...new Set([
      ...Object.values(config.roleImages.roles),
      config.roleImages.defaultImage,
      ...Object.values(config.roleImages.specialUsers),
    ]),
  ];
  for (const f of files) assert(fs.existsSync(path.join(ROOT, 'assets', f)), `role image file exists: ${f}`);
  eq(Object.keys(config.roleImages.roles).length, 16, 'all 16 configured roles');
  const member = (id, entries) => ({
    id,
    roles: { cache: new Map(entries.map(([roleId, position]) => [roleId, { id: roleId, position }])) },
  });
  eq(
    roleImages.pickRoleImage(
      fakeApp,
      member('1', [
        ['1566541164138594324', 40],
        ['1565025873067909211', 44],
      ]),
    ).file,
    'lvl.5.jpg',
    'highest role by hierarchy wins',
  );
  eq(roleImages.pickRoleImage(fakeApp, member('1', [['1566541164138594324', 40]])).file, 'good.png');
  eq(
    roleImages.pickRoleImage(fakeApp, member('1551340851047702528', [['1566541164138594324', 40]])),
    { file: 'fahod.png', roleId: null, special: true },
    'special person image wins over roles',
  );
  eq(roleImages.pickRoleImage(fakeApp, member('1', [])), null, 'no mapped role -> no image');
  eq(roleImages.defaultImage(fakeApp), 'fahd.png', 'default image for new roles');
});

test('role images DB: dedicated collection seeds once, updates one record, deletes, survives restart', () => {
  const dir = tmp();
  const file = path.join(dir, 'db.json');
  const store = new Store(file);
  // Legacy override from the previous settings-based storage must migrate.
  store.setPath('settings.roleImages.roles', { '1566541164138594324': 'legacy.png', '1565025873067909211': null });
  const app = { config, store };
  const map = roleImages.loadRoleImages(app);
  eq(Object.keys(map).length, 15, '16 seeded minus the legacy-removed one');
  eq(map['1566541164138594324'], 'legacy.png', 'legacy override became the DB record');
  eq(map['1565025873067909211'], undefined, 'legacy null deleted the seeded record');
  eq(store.data.roleImages['1563089554028634132'].path, 'assets/admins.png', 'records store file + path');
  eq(store.data.roleImages['user:1551340851047702528'].file, 'fahod.png', 'special user is a DB record too');
  roleImages.setRoleImage(app, '1566541164138594324', 'a.png');
  const count = Object.keys(store.data.roleImages).length;
  roleImages.setRoleImage(app, '1566541164138594324', 'b.png');
  eq(Object.keys(store.data.roleImages).length, count, 'editing updates the same record, never duplicates');
  eq(roleImages.getRecord(app, '1566541164138594324').file, 'b.png');
  roleImages.setRoleImage(app, '9999999999999999999', 'fahd.png');
  eq(roleImages.removeRoleImage(app, '9999999999999999999'), true, 'remove reports the deleted record');
  eq(roleImages.getRecord(app, '9999999999999999999'), null, 'record is gone');
  store.flush();
  const reopened = new Store(file);
  const map2 = roleImages.loadRoleImages({ config, store: reopened });
  eq(map2['1566541164138594324'], 'b.png', 'settings survive a restart (fresh Store reload)');
  eq(map2['1565025873067909211'], undefined, 'deleted records are not resurrected by reseeding');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('backup: snapshot is JSON-safe; restore recreates/updates/deletes but never touches admin roles', async () => {
  const dir = tmp();
  const store = new Store(path.join(dir, 'db.json'));
  const app = { config: { ...config, roles: { ...config.roles, admin: '111111111111111111' } }, store };
  const calls = [];
  const createdRoles = [];
  const createdChannels = [];
  const adminRole = {
    id: '111111111111111111',
    name: 'Admins',
    color: 0,
    hoist: false,
    mentionable: false,
    managed: false,
    permissions: { bitfield: 8n },
    position: 10,
    edit: async () => calls.push('edit-admin'),
  };
  const normalRole = {
    id: '222222222222222222',
    name: 'Changed',
    color: 1,
    hoist: false,
    mentionable: false,
    managed: false,
    permissions: { bitfield: 0n },
    position: 5,
    edit: async (opts) => calls.push(['edit-normal', opts]),
  };
  const extraRole = {
    id: '333333333333333333',
    name: 'Extra',
    color: 0,
    hoist: false,
    mentionable: false,
    managed: false,
    permissions: { bitfield: 0n },
    position: 1,
    delete: async () => calls.push('delete-extra'),
  };
  const guild = {
    id: '999999999999999999',
    roles: {
      cache: new Map([
        [adminRole.id, adminRole],
        [normalRole.id, normalRole],
        [extraRole.id, extraRole],
      ]),
      create: async (opts) => {
        createdRoles.push(opts);
        return { id: '444444444444444444', ...opts };
      },
    },
    channels: {
      cache: new Map(),
      create: async (opts) => {
        createdChannels.push(opts);
        return { id: `77777777777777777${createdChannels.length}`, ...opts };
      },
    },
  };
  const snap = {
    takenAt: 1,
    guildId: guild.id,
    roles: [
      {
        id: adminRole.id,
        name: 'Admins',
        color: 0,
        hoist: false,
        mentionable: false,
        managed: false,
        permissions: '8',
        position: 10,
      },
      {
        id: normalRole.id,
        name: 'Normal',
        color: 2,
        hoist: true,
        mentionable: false,
        managed: false,
        permissions: '0',
        position: 5,
      },
      {
        id: '555555555555555555',
        name: 'Gone',
        color: 3,
        hoist: false,
        mentionable: true,
        managed: false,
        permissions: '16',
        position: 3,
      },
    ],
    channels: [
      {
        id: '666666666666666666',
        name: 'general2',
        type: 0,
        parentId: '600000000000000000',
        position: 1,
        topic: null,
        nsfw: false,
      },
      { id: '600000000000000000', name: 'main-cat', type: 4, parentId: null, position: 0, topic: null, nsfw: false },
    ],
  };
  const r = await backup.restore(app, guild, snap);
  eq(r.roles.skippedAdmin, 1, 'admin role skipped');
  eq(r.roles.updated, 1, 'changed normal role edited back');
  eq(r.roles.recreated, 1, 'deleted role recreated');
  // Default restore is non-destructive: a role added after the snapshot stays.
  eq(r.roles.deleted, 0, 'extra role kept by a normal restore');
  eq(r.roles.kept, 1, 'extra role reported as kept');
  assert(!calls.includes('delete-extra'), 'normal restore never deletes an extra role');
  assert(!calls.includes('edit-admin'), 'admin role was never edited');
  eq(createdRoles[0].name, 'Gone');
  eq(createdChannels[0].type, 4, 'category recreated before its children');
  eq(createdChannels[1].parent, '777777777777777771', 'child re-parented under the recreated category');
  // An exact restore is the only thing that removes roles added after the snapshot.
  const r2 = await backup.restore(app, guild, snap, { exact: true });
  eq(r2.roles.deleted, 1, 'exact restore deletes the extra role');
  assert(calls.includes('delete-extra'), 'exact restore removed the extra role');
  const cap = backup.capture(guild);
  assert(JSON.stringify(cap), 'snapshot is JSON-safe (permissions stored as strings)');
  eq(typeof cap.roles.find((x) => x.id === adminRole.id).permissions, 'string');
  const storedSnap = backup.takeSnapshot(app, guild);
  eq(storedSnap.roles.length, 3);
  eq(backup.getSnapshot(app, guild.id).roles.length, 3, 'snapshot persisted in the DB');
  store.flush();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('temp voice panel: every control on both cards has its custom emoji in config', () => {
  // The room card is rows plus a member menu now, so the room's own controls are
  // just Close and Delete; everything else lives on the settings card.
  eq(TV_ACTIONS.map((a) => a.action).sort(), ['close', 'delete'], 'the room card controls');
  eq(new Set(TV_ACTIONS.map((a) => a.action)).size, TV_ACTIONS.length, 'actions are unique');
  for (const def of TV_ACTIONS)
    assert(config.emojis[def.emojiKey], `emoji configured for ${def.action} (${def.emojiKey})`);
  assert(TV_SETTINGS_ACTIONS.length >= 10, `the settings card keeps its controls (${TV_SETTINGS_ACTIONS.length})`);
  for (const def of TV_SETTINGS_ACTIONS)
    assert(config.emojis[def.emojiKey], `emoji configured for ${def.action} (${def.emojiKey})`);
  eq(TV_ACTIONS.find((a) => a.action === 'close').emojiKey, 'tvClose');
  eq(TV_SETTINGS_ACTIONS.find((a) => a.action === 'name').emojiKey, 'tvName');
});

test('raw ID mentions: findIds strips mentions/URLs, dedupes, keeps order', () => {
  eq(findIds('الروم دي 1565806595785625700'), ['1565806595785625700']);
  eq(
    findIds(
      'رول <@&1563089554028634132> و <#1560996836808855593> https://discord.com/channels/1/2/1560996836808855593',
    ),
    [],
    'already-mentions and URLs are ignored',
  );
  eq(
    findIds('1563089554028634132 و 1563089554028634132 و 1581564564628185159'),
    ['1563089554028634132', '1581564564628185159'],
    'deduped in order',
  );
  eq(findIds('no ids here 12345'), [], 'short numbers are not snowflakes');
});

test('token shape validation', () => {
  assert(!isValidToken(''));
  assert(!isValidToken('a.b'));
  assert(!isValidToken('a.b.c'));
  assert(isValidToken(`${'a'.repeat(24)}.${'b'.repeat(6)}.${'c'.repeat(30)}`));
});

test('cooldowns are per user + command', () => {
  const c = new Cooldowns();
  eq(c.hit('u', 'a', 3, 1000), 0);
  assert(c.hit('u', 'a', 3, 2000) > 0);
  eq(c.hit('u', 'b', 3, 2000), 0);
  eq(c.hit('v', 'a', 3, 2000), 0);
  eq(c.hit('u', 'a', 3, 4001), 0);
});

test('parseMessage: prefix, mention prefix, no-prefix, two-word, say rules', async () => {
  const w = createWorld();
  const app = w.app;
  const p = (c) => parseMessage(app, c, app.registry);
  eq(p('.ban @x').command.name, 'ban');
  eq(p('<@900000000000000001> ban x').command.name, 'ban');
  eq(p('<@!900000000000000001> help').command.name, 'help');
  eq(p('ban x').prefixed, false);
  eq(p('.وارن كلو <@1>').command.name, 'وارن كلو');
  eq(p('.وارن <@1> reason').command.name, 'وارن');
  eq(p('.say hello  world').rest, 'hello  world');
  assert(p('`say hi').command.name === 'say');
  assert(p('`ban x').command === null && p('`ban x').prefixed === false);
  eq(p('.nothing').command, null);
  eq(p('.r').command.name, 'رول');
  eq(p('.say!').command.name, 'say');
  eq(p('.ban, @x').command.name, 'ban');
  eq(p('.help.').command.name, 'help');
  eq(p('.ban?').command.name, 'ban');
  eq(p('.lv2').command.name, 'lvl');
  eq(p('.color').command.name, 'clr');
  assert(p('hello there').command === null && p('hello there').prefixed === false);
  app.store.setPath('settings.prefix', '!');
  eq(p('!help').command.name, 'help');
  w.cleanup();
});

test('resolveTarget: mention, raw id, reply, name', async () => {
  const w = createWorld();
  const msg = w.say(w.admin, w.chat, '');
  let t = await resolveTarget(w.app, msg, [`<@${w.user.id}>`, 'x']);
  eq([t.id, t.consumed, t.source], [w.user.id, 1, 'mention']);
  t = await resolveTarget(w.app, msg, [w.user2.id]);
  eq([t.id, t.source], [w.user2.id, 'id']);
  const target = w.say(w.user, w.chat, 'hi');
  const replyMsg = w.say(w.admin, w.chat, '', { reference: target });
  t = await resolveTarget(w.app, replyMsg, ['10m']);
  eq([t.id, t.consumed, t.source], [w.user.id, 0, 'reply']);
  t = await resolveTarget(w.app, msg, ['regularuser']);
  eq([t.id, t.source], [w.user.id, 'name']);
  t = await resolveTarget(w.app, msg, ['other']);
  eq(t.id, w.user2.id);
  eq(await resolveTarget(w.app, msg, ['zzzz-nobody']), null);
  w.cleanup();
});

test('assets: magic bytes decide the type, not the extension', async () => {
  const dir = tmp();
  const c = createCanvas(30, 30);
  c.getContext('2d').fillRect(0, 0, 30, 30);
  fs.writeFileSync(path.join(dir, 'lv1.gif'), c.toBuffer('image/jpeg'));
  fs.writeFileSync(path.join(dir, 'fake.png'), Buffer.from('this is not an image at all'));
  const assets = new Assets({ assets: { dir, fonts: {} } }, '/');
  eq(detectImageType(fs.readFileSync(path.join(dir, 'lv1.gif'))), 'jpeg');
  assert((await assets.loadImage('lv1.gif')) !== null, 'jpeg named .gif decodes');
  eq(await assets.loadImage('fake.png'), null);
  eq(await assets.loadImage('absent.png'), null);
  assert(assets.missing.has('fake.png') && assets.missing.has('absent.png'));
  eq(detectImageType(pngBuffer()), 'png');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('emoji resolve: cache <- application <- guild <- raw id; text never prints raw ids', async () => {
  const w = createWorld();
  const { client, guild } = w;
  eq(await emojiUtil.resolveEmoji(client, '5550000000000000001', guild), '5550000000000000001');
  client.application.emojis.cache.set('5550000000000000002', {
    id: '5550000000000000002',
    name: 'app',
    animated: false,
  });
  eq(await emojiUtil.resolveEmoji(client, '5550000000000000002', guild), '<:app:5550000000000000002>');
  guild.emojis.cache.set('5550000000000000003', { id: '5550000000000000003', name: 'gld', animated: true });
  eq(await emojiUtil.resolveEmoji(client, '5550000000000000003', guild), '<a:gld:5550000000000000003>');
  eq(await emojiUtil.resolveEmojiText(client, '5550000000000000009', guild), '');
  await w.loadEmojis();
  assert((await emojiUtil.resolveEmojiText(client, w.config.emojis.coins, guild)).startsWith('<:'));
  w.cleanup();
});

test('text XP: real messages only, +1 message, +3 XP, 2s cooldown, level from XP; rewards not repeated after restart', async () => {
  const w = createWorld();
  const { levels } = w.app;
  const m = w.say(w.user, w.chat, 'hello there');
  const t0 = 1_000_000;
  await levels.handleText(m, t0);
  eq(levels.user(w.guild.id, w.user.id).messages, 1);
  eq(levels.user(w.guild.id, w.user.id).xp, 3);
  await levels.handleText(m, t0 + 1000);
  eq(levels.user(w.guild.id, w.user.id).messages, 1, 'cooldown blocks');
  // Level 1 costs 50 XP on the default curve = 17 counted messages at 3 XP.
  for (let i = 1; i <= 16; i += 1) await levels.handleText(m, t0 + 3000 * (i + 1));
  const rec = levels.user(w.guild.id, w.user.id);
  eq([rec.messages, rec.level, rec.xp], [17, 1, 51]);
  eq(rec.rewardsGiven, ['level:1']);
  eq(w.app.coins.balance(w.guild.id, w.user.id), 100);
  assert(w.user.roles.cache.has(w.config.levelSystem.levelRoles['1']), 'level 1 role granted');
  w.store.flush();
  const again = new Store(w.dbPath);
  eq(again.getPath(`levels.${w.guild.id}.${w.user.id}.rewardsGiven`), ['level:1']);
  const r2 = await levels.applyLevelRewards(w.guild, w.user);
  eq(r2.coins, 0, 'no repeat reward');
  eq(w.app.coins.balance(w.guild.id, w.user.id), 100);
  w.cleanup();
});

test('XP rules (anti-exploit): emoji/link/mention spam, one-liners and commands never count', async () => {
  const w = createWorld();
  const { levels } = w.app;
  const { isXpWorthy, meaningfulText, dayKey } = require('../src/systems/xpRules');
  // Pure rules.
  assert(isXpWorthy('hello there'), 'normal chat counts');
  assert(isXpWorthy('أهلاً بيك في سيرفر جلوري'), 'Arabic chat counts');
  assert(!isXpWorthy(''), 'empty never counts');
  assert(!isXpWorthy('   '), 'whitespace never counts');
  assert(!isXpWorthy('a'), 'one character never counts');
  assert(!isXpWorthy('ok'), 'two characters never counts');
  assert(!isXpWorthy('🔥🔥🔥'), 'emoji-only spam never counts');
  assert(!isXpWorthy('https://discord.gg/spam https://google.com'), 'link dumps never count');
  assert(!isXpWorthy('<@123456789012345678> <@&1563602392958898236>'), 'mention spam never counts');
  assert(!isXpWorthy('.help'), 'commands never count');
  assert(!isXpWorthy('`.help'), 'backtick commands never count');
  assert(meaningfulText('hi 😀 <@1> ok!').length >= 3, 'meaningfulText keeps only typed words');
  eq(typeof dayKey(Date.now()), 'string');
  assert(/^\d{4}-\d{2}-\d{2}$/.test(dayKey(Date.now())), 'dayKey is a UTC date');

  // Through handleText: the record must not move for worthless messages.
  const t0 = 1_000_000;
  for (const content of ['🔥', 'https://a.b/c', '<@123456789012345678>', 'ok', '.help']) {
    await levels.handleText(w.say(w.user, w.chat, content), t0);
  }
  eq(levels.user(w.guild.id, w.user.id).messages, 0, 'spam never moves the counter');
  eq(levels.user(w.guild.id, w.user.id).xp, 0, 'spam never grants XP');
  // Daily cap: after dailyMessageCap counted messages the day, nothing more counts.
  const cap = w.config.levelSystem.xpRules.dailyMessageCap;
  for (let i = 0; i < cap + 5; i += 1)
    await levels.handleText(w.say(w.user, w.chat, 'real words here'), t0 + 3000 * (i + 1));
  const rec = levels.user(w.guild.id, w.user.id);
  eq(rec.messages, cap, `exactly ${cap} messages count per day`);
  // Next UTC day: the cap resets.
  const nextDay = t0 + 3000 * (cap + 10) + 24 * 60 * 60 * 1000;
  await levels.handleText(w.say(w.user, w.chat, 'real words here'), nextDay);
  eq(levels.user(w.guild.id, w.user.id).messages, cap + 1, 'a new day starts a fresh cap');
  w.cleanup();
});

test('level rewards: roles (highest kept), permanent at >=10, MAX at 100, status roles never granted', async () => {
  const w = createWorld();
  const { levels } = w.app;
  const roles = w.config.levelSystem.levelRoles;
  const grant = async (level) => {
    const rec = levels.user(w.guild.id, w.user.id);
    rec.xp = levels.math.xpForLevel(level);
    return levels.applyLevelRewards(w.guild, w.user);
  };
  await grant(1);
  assert(w.user.roles.cache.has(roles['1']));
  const r10 = await grant(10);
  assert(w.user.roles.cache.has(roles['10']) && !w.user.roles.cache.has(roles['1']), 'lower role removed');
  assert(w.user.roles.cache.has(w.config.roles.levelPermanent), 'permanent role at 10');
  eq([r10.rewards.bonus, r10.coins > 0], [true, true]);
  await grant(30);
  assert(w.user.roles.cache.has(roles['25']) && !w.user.roles.cache.has(roles['10']));
  assert(w.user.roles.cache.has(w.config.roles.levelPermanent), 'permanent role never removed');
  assert(!w.user.roles.cache.has(w.config.roles.max));
  await grant(100);
  assert(w.user.roles.cache.has(w.config.roles.max) && w.user.roles.cache.has(roles['100']), 'MAX at level 100');
  await grant(101);
  const forbidden = [w.config.roles.status100DisplayOnly, ...w.config.levelSystem.statusTiers.map((t) => t.roleId)];
  assert(!w.user.roleOps.some(([, id]) => forbidden.includes(id)), 'status roles are display-only');
  eq(levels.user(w.guild.id, w.user.id).rewardsGiven.length, 101);
  w.cleanup();
});

test('level rewards: a failed higher-role grant never strips lower level roles', async () => {
  const w = createWorld();
  const { levels } = w.app;
  const roles = w.config.levelSystem.levelRoles;
  let rec = levels.user(w.guild.id, w.user.id);
  rec.xp = levels.math.xpForLevel(1);
  await levels.applyLevelRewards(w.guild, w.user);
  assert(w.user.roles.cache.has(roles['1']), 'level 1 role held');
  // The level 10 role becomes unavailable (deleted / above the bot / protected).
  w.guild.roles.cache.delete(roles['10']);
  rec = levels.user(w.guild.id, w.user.id);
  rec.xp = levels.math.xpForLevel(10);
  const r = await levels.applyLevelRewards(w.guild, w.user);
  eq(r.level, 10);
  eq(r.rewards.levelRole, null, 'higher role was not granted');
  assert(w.user.roles.cache.has(roles['1']), 'lower level role is kept when the new highest role cannot be granted');
  // Once the role is available again the next recalculation grants it and drops the old one.
  w.guild.roles.cache.set(roles['10'], {
    id: roles['10'],
    name: 'Level 10',
    position: 11,
    managed: false,
    color: 0,
    permissions: { bitfield: 0n },
  });
  const again = await levels.applyLevelRewards(w.guild, w.user);
  eq(again.rewards.levelRole, roles['10'], 'higher role granted once available');
  assert(
    w.user.roles.cache.has(roles['10']) && !w.user.roles.cache.has(roles['1']),
    'lower role removed after a successful grant',
  );
  w.cleanup();
});

test('voice sessions: join/leave/move, voiceMs, and XP only while not alone', async () => {
  const w = createWorld();
  const { levels } = w.app;
  const st = (member, channelId) => ({ member, guild: w.guild, channelId });
  const t0 = 5_000_000;

  // Alone: time is tracked but earns nothing.
  levels.handleVoiceState(st(w.user, null), st(w.user, 'a'), t0);
  levels.handleVoiceState(st(w.user, 'a'), st(w.user, null), t0 + 200_000);
  const alone = levels.user(w.guild.id, w.user.id);
  eq([alone.voiceMs, levels.voiceMinutes(alone), alone.xp], [200_000, 3, 0]);

  // With company: only the shared time is credited and paid per whole minute.
  levels.handleVoiceState(st(w.user, null), st(w.user, 'a'), t0);
  levels.handleVoiceState(st(w.user2, null), st(w.user2, 'a'), t0 + 1_000);
  levels.handleVoiceState(st(w.user, 'a'), st(w.user, null), t0 + 180_000);
  const paid = levels.user(w.guild.id, w.user.id);
  eq(paid.xp, 2 * w.config.levelSystem.voiceXpPerMinute, '179 shared seconds pay two minutes');
  eq(paid.voiceCreditedMs, 120_000, 'credited time is whole minutes only');
  assert(levels.user(w.guild.id, w.user2.id).voiceMs > 0, 'the other member is tracked too');

  // A session shorter than the minimum earns nothing even with company.
  levels.handleVoiceState(st(w.user, null), st(w.user, 'b'), t0);
  levels.handleVoiceState(st(w.user2, null), st(w.user2, 'b'), t0 + 10_000);
  levels.handleVoiceState(st(w.user, 'b'), st(w.user, null), t0 + 20_000);
  eq(levels.user(w.guild.id, w.user.id).xp, paid.xp, 'a 20s session pays nothing');

  // Bots are ignored, and flushing an open session keeps it open.
  const before = levels.sessions.size;
  levels.handleVoiceState(st(w.bot, null), st(w.bot, 'a'), t0);
  eq(levels.sessions.size, before, 'bots are ignored');
  levels.voiceJoin(w.guild.id, w.user.id, t0, 'a');
  levels.flushVoice(t0 + 61_000, true);
  assert(levels.sessions.has(`${w.guild.id}:${w.user.id}`), 'keepOpen leaves the session running');
  levels.flushVoice(t0 + 122_000);
  eq(levels.sessions.has(`${w.guild.id}:${w.user.id}`), false, 'a plain flush closes it');
  w.cleanup();
});

test('level-up card: a text container with the member, level, tier and progress, no image', async () => {
  const w = createWorld();
  await w.loadEmojis();
  const { levels } = w.app;
  const rec = levels.user(w.guild.id, w.user.id);
  rec.xp = levels.math.xpForLevel(10);
  await levels.applyLevelRewards(w.guild, w.user);
  const cardMsgs = w.sentTo(w.config.channels.levelUpGif);
  eq(cardMsgs.length, 2, 'one level-up card + Add *photo* in the level room');
  const payload = cardMsgs[0].payload;
  assert(payload.flags & 32768, 'the card is a text container');
  assert(!payload.embeds, 'no classic embeds on the card');
  // The picture is one generated image (banner + circular avatar). A member
  // with no avatar to draw gets no picture at all, never an empty block.
  assert((payload.files || []).length <= 1, 'at most one image on the card');
  const json = JSON.stringify(payload.components.map((c) => c.toJSON()));
  const pills = [];
  const walk = (node) => {
    if (node.accessory && node.accessory.label) pills.push(node.accessory.label);
    (node.components || []).forEach(walk);
  };
  payload.components.map((c) => c.toJSON()).forEach(walk);
  // The member's identity - name, handle, level and tier - is drawn into the one
  // generated picture, so the text carries the facts as rows, each with a pill.
  eq((payload.files || []).length, 1, 'exactly one picture on the card');
  assert(pills.length >= 3, `every row carries a pill: ${pills}`);
  assert(pills.includes('Yellow'), `the tier is a pill: ${pills}`);
  assert(json.includes('XP'), 'the XP row is on the card');
  assert(json.includes('To next level'), 'the progress row is present');
  assert(!json.includes('<@&'), 'no role mention on the level card');
  eq(payload.allowedMentions.users, [w.user.id]);
  eq(cardMsgs[1].payload.content, 'Add *photo*');
  w.cleanup();
});

test('level-up: a level-1 card mentions no role, and no card pings one', async () => {
  const w = createWorld();
  await w.loadEmojis();
  const levelCard = await w.app.levelUp.buildCard({
    guild: w.guild,
    member: w.user,
    level: 1,
    result: { rewards: { levelRole: w.config.levelSystem.levelRoles['1'] }, coins: 0 },
  });
  const json = JSON.stringify(levelCard.components.map((c) => c.toJSON()));
  // Level 1 is the role everyone starts with: it is never mentioned.
  assert(!json.includes('<@&'), `no role mention on a level-1 card: ${json.slice(0, 400)}`);
  assert(!json.includes(`<@&${w.guild.id}>`), 'the everyone role is never mentioned');
  assert(json.includes('Tier'), 'the tier row is still on the card');
  eq(levelCard.allowedMentions.roles, [], 'the level card pings no role');

  const rank = await require('../src/systems/rankCard').buildRankMessage(w.app, w.user);
  const rankJson = JSON.stringify(rank.components.map((c) => c.toJSON()));
  assert(!rankJson.includes('<@&'), `no role mention on a level-1 rank card: ${rankJson.slice(0, 400)}`);
  eq(rank.allowedMentions.roles, [], 'the rank card pings no role');
  w.cleanup();
});

test('level-up: two levels in one award make one card, pay both rewards and grant the highest role', async () => {
  const w = createWorld();
  await w.loadEmojis();
  const { levels } = w.app;
  const rec = levels.user(w.guild.id, w.user.id);
  rec.xp = levels.math.xpForLevel(2) + 5; // crosses levels 1 and 2 in one award
  const r = await levels.applyLevelRewards(w.guild, w.user);
  eq([r.prev, r.level, r.levels], [0, 2, 2]);
  eq(r.coins, 200, 'level 1 + level 2 rewards, each paid once');
  eq(w.app.coins.balance(w.guild.id, w.user.id), 200);
  assert(w.user.roles.cache.has(w.config.levelSystem.levelRoles['1']), 'the highest ladder role for level 2');
  const cards = w.sentTo(w.config.channels.levelUpGif);
  eq(cards.length, 1, 'one card for both levels');
  const body = JSON.stringify(cards[0].payload.components.map((c) => c.toJSON()));
  eq((cards[0].payload.files || []).length, 1, 'the new level is drawn into the picture');
  assert(body.includes('+200'), 'the card shows both coin rewards');
  w.cleanup();
});

test('level-up announcement falls back to the gif room when the embed room is missing', async () => {
  const w = createWorld();
  await w.loadEmojis();
  w.app.config.channels.levelUpEmbed = '999999999999999999';
  const { levels } = w.app;
  const rec = levels.user(w.guild.id, w.user.id);
  rec.xp = levels.math.xpForLevel(1);
  await levels.applyLevelRewards(w.guild, w.user);
  const cardMsgs = w.sentTo(w.config.channels.levelUpGif);
  assert(cardMsgs.length >= 1, 'announcement fell back to the gif room');
  const fallbackJson = JSON.stringify(cardMsgs[0].payload.components.map((c) => c.toJSON()));
  eq((cardMsgs[0].payload.files || []).length, 1, 'the announcement carries the member picture');
  assert(fallbackJson.includes('Tier') || fallbackJson.includes('XP'), 'the announcement carries the rows');
  eq(w.sentTo('999999999999999999').length, 0);
  w.cleanup();
});

test('rank card: palette from asset pixels, fallback colors, single png without fields', async () => {
  const w = createWorld();
  // synthetic bar asset: left half fill, right half track
  const dir = tmp();
  const c = createCanvas(200, 20);
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgb(200,30,30)';
  ctx.fillRect(0, 0, 100, 20);
  ctx.fillStyle = 'rgb(20,20,90)';
  ctx.fillRect(100, 0, 100, 20);
  fs.writeFileSync(path.join(dir, 'bar.1.png'), c.toBuffer('image/png'));
  w.app.assets.dir = dir;
  const band = w.config.levelSystem.barBands[0];
  const pal = await barPalette(w.app, band);
  eq([pal.source, pal.fill, pal.track], ['asset', [200, 30, 30], [20, 20, 90]]);
  const missing = await barPalette(w.app, w.config.levelSystem.barBands[2]);
  eq([missing.source, missing.fill, missing.track], ['fallback', [11, 144, 253], [43, 43, 43]]);

  const rec = w.app.levels.user(w.guild.id, w.user.id);
  rec.xp = math.xpForLevel(1) + 30;
  w.app.coins.add(w.guild.id, w.user.id, 77);
  const card = await renderRankCard(w.app, w.user);
  eq(detectImageType(card.buffer), 'png', 'rank card renders a static png (no gif)');
  eq([card.tier.name, card.progress.level], ['Yellow', math.levelFromXp(rec.xp)]);
  const msg = await buildRankMessage(w.app, w.user);
  assert(!msg.files.some((f) => f.name === 'rank-banner.png'), 'banner image removed from rank');
  assert(!msg.embeds, 'cv2 message has no classic embeds');
  assert(msg.flags & 32768, 'components v2 flag set');
  const rankPills = [];
  const walkRank = (node) => {
    if (node.accessory && node.accessory.label) rankPills.push(node.accessory.label);
    (node.components || []).forEach(walkRank);
  };
  msg.components.map((c) => c.toJSON()).forEach(walkRank);
  const rankJson = JSON.stringify(msg.components.map((c) => c.toJSON()));
  eq((msg.files || []).length, 1, 'the rank card carries one picture with the member on it');
  assert(rankPills.length >= 4, `every row carries a pill: ${rankPills}`);
  // The level comes from the XP formula and sits in the card subtitle, and the
  // XP line carries the same numbers.
  // The level is drawn into the picture; the rows carry the XP pair the formula
  // produced, so the numbers on the card are still the live ones.
  assert(
    rankPills.some((p) => /\d[\d,]* \/ \d/.test(p)),
    `the XP row carries the formula numbers: ${rankPills}`,
  );
  assert(rankJson.includes('XP'), 'the card carries the XP row');
  eq(msg.allowedMentions.users, [w.user.id]);
  // fallback when rendering fails (first progress read throws, the fallback
  // path's own read succeeds)
  let progressCalls = 0;
  const origProgress = w.app.levels.math.progress;
  w.app.levels.math.progress = (...a) => {
    progressCalls += 1;
    if (progressCalls === 1) throw new Error('boom');
    return origProgress(...a);
  };
  const fb = await buildRankMessage(w.app, w.user);
  w.app.levels.math.progress = origProgress;
  assert(fb.fallback, 'the render failure takes the text fallback');
  const fbJson = JSON.stringify(fb.embeds[0].toJSON());
  assert(fbJson.includes('**XP**'), 'the fallback writes the XP line');
  eq(
    (fb.files || []).map((f) => f.name),
    [],
    'the fallback carries no image',
  );
  fs.rmSync(dir, { recursive: true, force: true });
  w.cleanup();
});

test('welcome: real animated GIF (24 frames, 70ms, infinite loop)', async () => {
  const w = createWorld({ small: false });
  const gif = await renderWelcomeGif(w.app, w.user);
  eq(gif.slice(0, 6).toString(), 'GIF89a');
  eq(countGifFrames(gif), 24);
  assert(gif.includes(Buffer.from('NETSCAPE2.0')), 'loop extension present');
  const idx = gif.indexOf(Buffer.from([0x21, 0xf9, 0x04]));
  eq(gif.readUInt16LE(idx + 4), 7, 'delay 70ms = 7 centiseconds');
  const bg = await w.app.assets.loadImage('wlc.png');
  eq(gif.readUInt16LE(6), bg.width, 'canvas follows the background natural width (old layout)');
  eq(gif.readUInt16LE(8), bg.height, 'canvas follows the background natural height');
  w.cleanup();
});

test('welcome cooldown: same member welcomed once per minute, force (.wlc) bypasses', async () => {
  const w = createWorld();
  await w.loadEmojis();
  const first = await sendWelcome(w.app, w.user);
  assert(!first.skipped && first.card && first.gif, 'the welcome card is sent with the gif');
  const second = await sendWelcome(w.app, w.user);
  eq(second.skipped, true);
  eq(second.cooldown, true, 'immediate rejoin is not welcomed again');
  const forced = await sendWelcome(w.app, w.user, { force: true });
  assert(!forced.skipped && forced.card, 'force bypasses the cooldown');
  w.cleanup();
});

test('forum thanks: once per thread, owner from starter message, catch-up for offline posts', async () => {
  const w = createWorld();
  await w.loadEmojis();
  const sent = [];
  const thread = {
    id: 't1',
    parentId: w.config.channels.forumThanks,
    ownerId: w.user.id,
    guild: w.guild,
    createdTimestamp: Date.now(),
    send: async (p) => sent.push(p),
  };
  eq(await handleThreadCreate(w.app, thread), true);
  eq(await handleThreadCreate(w.app, thread), false, 'second thanks for the same thread is suppressed');
  eq(sent.length, 1);

  // Owner resolved from the starter message when ownerId is missing.
  const noOwner = {
    id: 't9',
    parentId: w.config.channels.forumThanks,
    guild: w.guild,
    createdTimestamp: Date.now(),
    fetchStarterMessage: async () => ({ author: { id: w.user2.id } }),
    send: async (p) => sent.push(p),
  };
  eq(await handleThreadCreate(w.app, noOwner), true);
  assert(sent.at(-1).content.includes(w.user2.id), 'thanks mentions the starter author');

  // Catch-up on startup: recent unthanked posts get thanked, old ones do not, and it is idempotent.
  const recent = {
    id: 't2',
    parentId: w.config.channels.forumThanks,
    ownerId: w.user2.id,
    guild: w.guild,
    createdTimestamp: Date.now() - 3600e3,
    send: async (p) => sent.push(p),
  };
  const old = {
    id: 't3',
    parentId: w.config.channels.forumThanks,
    ownerId: w.user.id,
    guild: w.guild,
    createdTimestamp: Date.now() - 48 * 3600e3,
    send: async (p) => sent.push(p),
  };
  w.ch('forumThanks').threads = {
    fetchActive: async () => ({
      threads: new Map([
        ['t2', recent],
        ['t3', old],
      ]),
    }),
  };
  eq(await catchUpForumThanks(w.app), 1, 'only the recent unthanked post gets thanks');
  eq(await catchUpForumThanks(w.app), 0, 'catch-up does not repeat');
  w.cleanup();
});

test('forum thanks: grants booster role, 5000 coins, level 10 and explains the x2 XP in one embed', async () => {
  const w = createWorld();
  await w.loadEmojis();
  const sent = [];
  const thread = {
    id: 'tb1',
    parentId: w.config.channels.forumThanks,
    ownerId: w.user2.id,
    guild: w.guild,
    createdTimestamp: Date.now(),
    send: async (p) => sent.push(p),
  };
  eq(await handleThreadCreate(w.app, thread), true);
  assert(w.user2.roles.cache.has(w.config.forum.boosterRoleId), 'booster role granted to the poster');
  const desc = sent[0].embeds[0].data.description;
  assert(desc.startsWith('Thanks for the boost'), 'thanks line first');
  assert(desc.includes(`<@${w.user2.id}>`), 'mentions the poster');
  assert(desc.includes('Because of you we are at 1 boosts'), 'post count shown');
  assert(desc.includes(`Here is <@&${w.config.forum.boosterRoleId}>`), 'role presented with a mention');
  assert(desc.includes('You level up faster'), 'x2 XP explained');
  const fields = sent[0].embeds[0].data.fields;
  eq(
    fields.map((f) => f.name),
    ['Level up', 'Rewards', 'Status'],
  );
  assert(fields[0].value.includes('**10**'), 'level raised to 10 shown');
  assert(fields[1].value.includes('Coins: +5000'), '5000 coins reward line');
  eq(w.app.levels.user(w.guild.id, w.user2.id).level, 10, 'stored level raised to 10');
  eq(w.app.coins.balance(w.guild.id, w.user2.id), 6000, '5000 post coins + 1000 level rewards');

  const thread2 = { ...thread, id: 'tb2' };
  eq(await handleThreadCreate(w.app, thread2), true);
  assert(sent[1].embeds[0].data.description.includes('Here is'), 'role line still shown for existing holders');
  eq(w.app.coins.balance(w.guild.id, w.user2.id), 11000, 'another 5000 for the second post');
  w.cleanup();
});

test('forum thanks: a configured booster role with privileged permissions is never auto-granted', async () => {
  const w = createWorld();
  await w.loadEmojis();
  const { PermissionFlagsBits } = require('discord.js');
  const role = w.guild.roles.cache.get(w.config.forum.boosterRoleId);
  role.permissions = { bitfield: PermissionFlagsBits.Administrator };
  const sent = [];
  const thread = {
    id: 'tbp',
    parentId: w.config.channels.forumThanks,
    ownerId: w.user2.id,
    guild: w.guild,
    createdTimestamp: Date.now(),
    send: async (p) => sent.push(p),
  };
  eq(await handleThreadCreate(w.app, thread), true, 'thanks message still posts');
  assert(!w.user2.roles.cache.has(w.config.forum.boosterRoleId), 'privileged role is not handed out automatically');
  assert(
    !w.user2.roleOps.some(([op, id]) => op === 'add' && id === w.config.forum.boosterRoleId),
    'no add attempt for the privileged role',
  );
  const desc = sent[0].embeds[0].data.description;
  assert(!desc.includes(`اتفضل <@&${w.config.forum.boosterRoleId}>`), 'message does not claim the role was granted');
  eq(w.app.coins.balance(w.guild.id, w.user2.id), 6000, 'other post rewards still apply');
  w.cleanup();
});

test('forum booster role doubles text XP', async () => {
  const w = createWorld();
  const { levels } = w.app;
  w.user.roles.cache.set(w.config.forum.boosterRoleId, { id: w.config.forum.boosterRoleId });
  const m = w.say(w.user, w.chat, 'hello there');
  await levels.handleText(m, 1_000_000);
  eq(levels.user(w.guild.id, w.user.id).xp, 6, 'text XP doubled for booster role holders');
  w.cleanup();
});

test('command parsing forgives trailing punctuation and fullwidth dot prefix', async () => {
  const w = createWorld();
  const { parseMessage } = require('../src/commands');
  eq(parseMessage(w.app, '.bost.', w.app.registry)?.command?.name, 'bost');
  eq(parseMessage(w.app, '．bost', w.app.registry)?.command?.name, 'bost');
  eq(parseMessage(w.app, '.boost', w.app.registry)?.command?.name, 'bost');
  w.cleanup();
});

test('daily stats: joins/leaves/messages tracked, embed sent once to the stats channel', async () => {
  const w = createWorld();
  await w.loadEmojis();
  recordJoin(w.app, w.guild.id);
  recordJoin(w.app, w.guild.id);
  recordLeave(w.app, w.guild.id);
  recordMessage(w.app, w.guild.id, w.user.id);
  recordMessage(w.app, w.guild.id, w.user.id);
  recordMessage(w.app, w.guild.id, w.user.id);
  recordMessage(w.app, w.guild.id, w.user2.id);

  eq(await sendDailyStats(w.app, w.guild), true);
  const sent = w.lastSent(w.config.channels.dailyStats);
  assert(sent, 'stats embed sent to the daily stats channel');
  const e = sent.payload.embeds[0].data;
  assert(e.title.includes('Today stats'), `title: ${e.title}`);
  assert(
    e.fields.some((f) => f.value === '2'),
    'joins counted',
  );
  assert(
    e.fields.some((f) => f.value === '1'),
    'leaves counted',
  );
  assert(
    e.fields.some((f) => f.value === '4'),
    'messages counted',
  );
  assert(
    e.fields.some((f) => f.value === '2'),
    'active members counted',
  );
  const top = e.fields.find((f) => f.name.includes('Most active'));
  assert(top.value.includes(`<@${w.user.id}>`), 'most active member listed first');
  assert(top.value.indexOf(w.user.id) < top.value.indexOf(w.user2.id), 'top members sorted by activity');
  eq(await sendDailyStats(w.app, w.guild), false, 'second send on the same day is suppressed');
  w.cleanup();
});

test('relay: loop guard, text/embends/attachments/stickers re-sent, original deleted', async () => {
  const w = createWorld();
  const relayCh = w.ch('relay');
  const link = 'https://example.com/a';
  const embeds = [
    { url: link, title: 'dup', toJSON: () => ({ title: 'dup', url: link }), data: { title: 'dup', url: link } },
    {
      url: 'https://other',
      toJSON: () => ({ title: 'keep', url: 'https://other' }),
      data: { title: 'keep', url: 'https://other' },
    },
  ];
  const m = w.say(w.user, relayCh, `look ${link}`, {
    embeds,
    attachments: [{ url: 'https://cdn.test/f.txt', name: 'f.txt' }],
    stickers: [{ id: 's1' }, { id: 's2' }, { id: 's3' }, { id: 's4' }],
  });
  const res = await handleRelay(w.app, m);
  eq(res, { inRelay: true, relayed: true });
  const out = w.lastSent(relayCh.id).payload;
  eq(out.content, `look ${link}`);
  eq(out.embeds.length, 1, 'embed whose link is in the text is skipped');
  eq(out.files[0].name, 'f.txt');
  assert(Buffer.isBuffer(out.files[0].attachment));
  eq(out.stickers, ['s1', 's2', 's3']);
  eq(out.allowedMentions, { parse: [] });
  assert(m.deleted && w.app.ignoreDeleted.has(m.id));
  const bot = w.say(w.bot, relayCh, 'bot message');
  eq(await handleRelay(w.app, bot), { inRelay: true, relayed: false });
  const hook = w.say(w.user, relayCh, 'hook');
  hook.webhookId = '123';
  eq((await handleRelay(w.app, hook)).relayed, false);
  eq((await handleRelay(w.app, w.say(w.user, w.chat, 'elsewhere'))).inRelay, false);
  w.cleanup();
});

test('auto emoji: add/remove/list/reset and message matching', async () => {
  const w = createWorld();
  eq(autoEmoji.add(w.app, 'Hello', 'emoji', '🔥').added, true);
  eq(autoEmoji.add(w.app, 'hello', 'emoji', '🔥').added, false);
  autoEmoji.add(w.app, 'hello', 'emoji', '👍');
  autoEmoji.add(w.app, 'sticky', 'sticker', '749054660769218631');
  eq(autoEmoji.list(w.app).length, 3);
  const m = w.say(w.user, w.chat, 'well HELLO there sticky');
  eq(await autoEmoji.handleMessage(w.app, m), 3);
  eq(m.reactionsAdded, ['🔥', '👍']);
  eq(w.lastSent(w.chat.id).payload.stickers, ['749054660769218631']);
  eq(autoEmoji.remove(w.app, 'hello', '👍'), 1);
  eq(autoEmoji.remove(w.app, 'hello'), 1);
  eq(autoEmoji.reset(w.app), 1);
  eq(autoEmoji.list(w.app), []);
  w.cleanup();
});

test('shop: seeded catalogue, buy deducts then grants, stock/limit, refund on grant failure', async () => {
  const w = createWorld();
  const { shop, coins } = w.app;
  const g = w.guild.id;
  const items = shop.items();
  eq(items.length, 5);
  eq(items[0].id, '1566541164138594324');
  eq([items[0].kind, items[0].price, items[0].category], ['role', 5000, 'roles']);
  eq(shop.categories().length, 1, 'legacy rows land in one section');
  eq((await shop.buy(w.guild, w.user, '1566541164138594324')).ok, false);
  coins.add(g, w.user.id, 6000);
  const ok = await shop.buy(w.guild, w.user, '1566541164138594324');
  eq([ok.ok, ok.balance], [true, 1000]);
  assert(w.user.roles.cache.has('1566541164138594324'));
  eq(w.store.getPath(`inventories.${g}.${w.user.id}`), ['1566541164138594324']);
  eq(shop.inventory(g, w.user.id).length, 1, 'the item is in the inventory');
  const dup = await shop.buy(w.guild, w.user, '1566541164138594324');
  assert(!dup.ok && /already own/.test(dup.reason));
  eq(coins.balance(g, w.user.id), 1000);
  // A failed grant refunds the wallet in full.
  coins.add(g, w.user2.id, 10000);
  w.roleFail.add('1565079697614704752');
  const bad = await shop.buy(w.guild, w.user2, '1565079697614704752');
  eq([bad.ok, bad.refunded, coins.balance(g, w.user2.id)], [false, true, 10000]);
  // Admin path: add, price, remove.
  assert(shop.add('900000000000000099', 7) && !shop.add('900000000000000099', 7));
  assert(shop.setPrice('900000000000000099', 9) && shop.find('900000000000000099').price === 9);
  assert(shop.remove('900000000000000099'));
  eq(coins.remove(g, w.user.id, 99999), { removed: 1000, balance: 0 });
  const panel = await shop.panelPayload(w.guild);
  const panelJson = JSON.stringify(panel.components.map((c) => c.toJSON()));
  assert(panel.flags & 32768, 'the panel is a Components V2 container');
  assert(panelJson.includes('## ') && panelJson.includes('Shop'), 'the panel carries its title block');
  assert(panelJson.includes('coins'), 'each item price sits in its own pill');
  assert(panelJson.includes('shop:open'), 'the panel carries its way in');

  // A double-click on Buy must never charge twice.
  const raceItem = '1566541164138594324';
  const beforeRace = coins.balance(g, w.user2.id);
  const [b1, b2] = await Promise.all([shop.buy(w.guild, w.user2, raceItem), shop.buy(w.guild, w.user2, raceItem)]);
  eq([b1, b2].filter((r) => r.ok).length, 1, `exactly one concurrent buy succeeds: ${JSON.stringify([b1, b2])}`);
  assert(
    [b1, b2].some((r) => !r.ok && /in progress/.test(r.reason || '')),
    'second concurrent buy rejected as in progress',
  );
  eq(coins.balance(g, w.user2.id), beforeRace - 5000, 'coins deducted exactly once');
  w.cleanup();
});

test('tickets panel: one button per type in order, staff hidden when off, no picture', async () => {
  const w = createWorld();
  await w.loadEmojis();

  // The panel is a select menu now: one container with the title, the banner and
  // a single select (id ticket:select). Options carry the English type labels
  // with the bot's configured custom emojis.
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
  const optionsOf = (payload) => {
    const menu = menuOf(payload);
    assert(menu, 'the panel carries a select menu');
    eq(menu.custom_id, 'ticket:select', 'the select keeps the ticket:select id');
    return menu.options.map((o) => [o.label, o.value, o.emoji?.id || null]);
  };

  // Staff applications are closed by default, so the Staff option is hidden.
  let payload = await w.app.tickets.panelPayload();
  eq(
    optionsOf(payload),
    [
      ['Support', 'support', '1579914677754929222'],
      ['Female Verification', 'female_verification', '1579914521336610856'],
      ['Partner', 'partner', '1579914656670162965'],
    ],
    'staff hidden when applications are closed',
  );

  w.app.store.setPath('settings.staffApplicationsOpen', true);
  payload = await w.app.tickets.panelPayload();
  eq(
    optionsOf(payload),
    [
      ['Support', 'support', '1579914677754929222'],
      ['Staff Application', 'staff', '1579914612801937449'],
      ['Female Verification', 'female_verification', '1579914521336610856'],
      ['Partner', 'partner', '1579914656670162965'],
    ],
    'full panel order when staff is open',
  );

  // The strip: one container, one title line, then the buttons. No paragraph,
  // no embeds, no picture.
  // The panel now carries the owner's banner as a real file inside the card.
  eq((payload.files || []).length, 1, 'one banner file on the panel');
  eq(payload.files[0].name, 'glory-banner.jpg', 'the banner is the shipped asset');
  eq(payload.embeds, undefined, 'the panel carries no embeds');
  eq(payload.flags, 1 << 15, 'IsComponentsV2');
  const strip = payload.components.map((c) => c.toJSON());
  eq(strip.length, 1, 'one container');
  eq(strip[0].type, 17, 'container');
  const lines = strip[0].components.filter((c) => c.type === 10);
  eq(lines.length, 1, 'exactly one title line');
  eq(lines[0].content.trim().split('\n').length, 1, 'the title line is a single line');
  assert(lines[0].content.includes('Tickets'), 'the title line names the panel');
  eq(strip[0].components.filter((c) => c.type === 12).length, 1, 'one banner gallery above the select');
  assert(!/999999999999999999/.test(JSON.stringify(payload)), 'no raw emoji id in the payload');
  w.cleanup();
});

test('slash payload: required options always come before optional ones', async () => {
  const { validateCommandPayload, definitions } = require('../src/slash');
  eq(validateCommandPayload(definitions()), [], 'the real payload is valid');
  const broken = [
    {
      name: 'demo',
      options: [
        { name: 'sub', type: 1, options: [{ name: 'a', type: 3, required: false }, { name: 'b', type: 3, required: true }] },
      ],
    },
  ];
  const problems = validateCommandPayload(broken);
  eq(problems.length, 1, 'one problem is reported');
  assert(problems[0].includes('/demo/sub'), `the problem names the path: ${problems[0]}`);
});

test('color panel: V2 rows — accent container, emoji + role name (never a ping), count pill button', async () => {
  const w = createWorld();
  await w.loadEmojis();
  // The classic text renderer is kept for old saved panels.
  const content = await w.app.reactionRoles.panelContent(w.guild);
  eq(content.split('\n').length, 5);
  for (const [role, emoji] of Object.entries(w.config.reactionRoles)) {
    assert(
      content.split('\n').some((l) => l.startsWith(`❖│<@&${role}>˚₊⊹ <:`) && l.endsWith(`${emoji}>`)),
      `line for ${role}`,
    );
  }
  const [firstRole] = Object.keys(w.config.reactionRoles);
  w.user.roles.cache.set(firstRole, w.guild.roles.cache.get(firstRole)); // one wearer -> pill shows 1
  const payload = await w.app.reactionRoles.panelPayload(w.guild);
  eq(payload.flags, 1 << 15, 'IsComponentsV2');
  // Owner request: role mentions were pinging the whole server, so the panel
  // carries plain role names and no allow-list at all.
  eq(payload.allowedMentions, { parse: [] }, 'no role allow-list: the panel must not ping anyone');
  eq(payload.allowedMentions.parse, []);
  const json = payload.components.map((c) => c.toJSON());
  eq(json.length, 6, 'header + five rows');
  eq(json[0].type, 17, 'header container');
  assert(!JSON.stringify(json).includes('اضغط على كبسولة'), 'the hint line is gone from the color banner');
  eq(
    json[0].components[0].content.includes('\n'),
    false,
    'the color banner header is the title only, no hint line under it',
  );
  const row = json[1];
  eq(row.type, 17, 'one container (left accent bar) per row');
  const section = row.components[0];
  eq(section.type, 9, 'section = text left, button right');
  // Owner request: no role mentions in the panel (they pinged everyone), so the
  // row carries the plain role name instead of <@&…>.
  assert(!section.components[0].content.includes('<@&'), 'the row shows the role name, never a mention');
  assert(
    section.components[0].content.includes(w.guild.roles.cache.get(firstRole)?.name || firstRole),
    'role name in the row',
  );
  assert(section.components[0].content.startsWith('<:'), 'emoji leads the row');
  eq(section.accessory.type, 2, 'the pill is a button');
  eq(section.accessory.custom_id, `color:toggle:${firstRole}`);
  eq(section.accessory.label, '1', 'pill label = members wearing the role');
  const sent = await w.app.reactionRoles.sendPanel(w.chat);
  eq(sent.payload.allowedMentions, { parse: [] }, 'sending the panel must not ping the roles');
  eq(sent.payload.components.length, 6);
  w.cleanup();
});

test('rank message: text container, XP caption, plain-number level pill, no attachment', async () => {
  const w = createWorld();
  await w.loadEmojis();
  w.user.roles.cache.set('1566541164138594324', w.guild.roles.cache.get('1566541164138594324')); // good.png role
  const { card, ...payload } = await buildRankMessage(w.app, w.user);
  // The rank card may carry one generated picture (banner + circular avatar);
  // it never carries more than that.
  assert((payload.files || []).length <= 1, 'at most one image attachment on the rank message');
  const json = JSON.stringify(payload.components[0].toJSON());
  assert(json.includes('XP'), 'caption writes the XP line as numbers');
  assert(!json.includes('📊'), 'the level pill is a plain number, no emoji');
  assert(json.includes('"label":"0"'), 'level pill label is the plain number');
  w.cleanup();
});

// A log card is a Components V2 row layout now; this reads it into
// { title, fields: [{ value }] } so the logging assertions stay readable.
const logCardData = (payload) => {
  if (payload.embeds) return payload.embeds[0].data;
  const json = payload.components[0].toJSON();
  const texts = [];
  const pills = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.content === 'string') texts.push(node.content);
    if (typeof node.label === 'string') {
      texts.push(node.label);
      if (node.style === 2) pills.push(node.label);
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') walk(value);
  };
  walk(json);
  // The card has no heading any more: the event is the first row, so its value
  // pill is the title.
  const heading = texts.find((text) => text.startsWith('## ')) || '';
  const title = (heading ? heading.replace(/^## /, '') : pills[0] || '')
    .replace(/<a?:\w+:\d+>\s*/g, '')
    .trim();
  return { title, fields: [{ value: texts.join('\n') }] };
};

test('logging: every event routes through one dispatcher to its category room', async () => {
  const w = createWorld();
  const catalog = require('../src/logs/catalog');
  const toggles = require('../src/logs/toggles');
  eq(catalog.CATEGORIES.length, 8, 'eight categories');
  for (const category of catalog.CATEGORIES) {
    assert(toggles.categoryChannel(w.app, category.key), `${category.key} resolves a room from config.json`);
  }
  for (const key of Object.values(ROUTES)) assert(ROUTE_KEYS.includes(key), key);
  eq(Object.keys(ROUTES).length, 21, 'the legacy route map is unchanged');

  const { handlers } = require('../src/logs/events');
  const title = (channelId) => logCardData(w.lastSent(channelId).payload).title;
  const messagesRoom = toggles.categoryChannel(w.app, 'messages');
  const rolesRoom = toggles.categoryChannel(w.app, 'roles');
  const modRoom = toggles.categoryChannel(w.app, 'mod');
  const membersRoom = toggles.categoryChannel(w.app, 'members');
  const actionsRoom = toggles.categoryChannel(w.app, 'actions');

  await handlers.messageDelete(w.app, w.say(w.user, w.chat, 'deleted text'));
  eq(title(messagesRoom), 'message deleted', 'message delete lands in the messages category');
  await handlers.roleCreate(w.app, w.guild.roles.cache.get(w.config.roles.admin));
  eq(title(rolesRoom), 'role created', 'role create lands in the roles category');
  await handlers.guildBanAdd(w.app, { guild: w.guild, user: w.user.user, reason: 'r' });
  eq(title(modRoom), 'member banned', 'ban lands in the mod category');
  await handlers.guildMemberAdd(w.app, w.user);
  eq(title(membersRoom), 'member joined', 'join lands in the members category');
  await handlers.inviteCreate(w.app, {
    guild: w.guild,
    code: 'abc123',
    inviter: w.user.user,
    channel: w.chat,
    maxUses: 5,
  });
  eq(title(actionsRoom), 'invite created', 'invite create lands in the actions category');
  w.cleanup();
});

test('logging: every log emoji id is a real application emoji', async () => {
  const { LOG_EMOJI_IDS } = require('../src/logs/logEmojis');
  const owned = new Set(require('../docs/application-emojis.json').emojis.map((e) => String(e.id)));
  const entries = Object.entries(LOG_EMOJI_IDS);
  assert(entries.length > 0);
  for (const [key, id] of entries) assert(owned.has(String(id)), `${key}: ${id} is not an application emoji`);
});

test('logging: member profile, voice flags and emoji changes each log once', async () => {
  const w = createWorld();
  const toggles = require('../src/logs/toggles');
  const { handlers } = require('../src/logs/events');
  const dispatch = require('../src/logs/dispatch');
  dispatch._resetDedupe();
  const membersRoom = toggles.categoryChannel(w.app, 'members');
  const voiceRoom = toggles.categoryChannel(w.app, 'voice');
  const actionsRoom = toggles.categoryChannel(w.app, 'actions');
  const titlesIn = (channelId) => w.sentTo(channelId).map((s) => logCardData(s.payload).title);

  // Profile changes: nickname, avatar and timeout are separate cards, one each.
  const oldM = {
    guild: w.guild,
    id: w.user.id,
    roles: w.user.roles,
    nickname: 'old',
    communicationDisabledUntilTimestamp: 0,
    premiumSinceTimestamp: null,
    user: { ...w.user.user, username: 'oldname', avatar: null },
  };
  const newM = {
    ...oldM,
    nickname: 'new',
    communicationDisabledUntilTimestamp: Date.now() + 60000,
    user: { ...oldM.user, username: 'newname', avatar: 'abc' },
  };
  await handlers.guildMemberUpdate(w.app, oldM, newM);
  eq(titlesIn(membersRoom).filter((t) => t === 'nickname updated').length, 1, 'one nickname card');
  eq(titlesIn(membersRoom).filter((t) => t === 'server avatar changed').length, 1, 'one avatar card');
  // A timeout is a mod action, so its card belongs to the mod category.
  eq(
    titlesIn(toggles.categoryChannel(w.app, 'mod')).filter((t) => t === 'member timed out').length,
    1,
    'one timeout card',
  );
  const nicknameCard = logCardData(
    w.sentTo(membersRoom).find((s) => logCardData(s.payload).title === 'nickname updated').payload,
  );
  assert(
    nicknameCard.fields[0].value.includes('old') && nicknameCard.fields[0].value.includes('new'),
    'before -> after',
  );

  // A mute change inside the same channel is a voice card, not a join/leave.
  await handlers.voiceStateUpdate(
    w.app,
    { guild: w.guild, member: w.user, channelId: w.chat.id, serverMute: false, selfDeaf: false },
    { guild: w.guild, member: w.user, channelId: w.chat.id, serverMute: true, selfDeaf: false },
  );
  eq(titlesIn(voiceRoom), ['server muted'], 'only the mute card');

  // Emoji changes: one added, one renamed, one removed.
  const before = new Map([
    ['1', { id: '1', name: 'old', guild: w.guild }],
    ['2', { id: '2', name: 'gone', guild: w.guild }],
  ]);
  const after = new Map([
    ['1', { id: '1', name: 'renamed', guild: w.guild }],
    ['3', { id: '3', name: 'added', guild: w.guild }],
  ]);
  await handlers.guildEmojisUpdate(w.app, before, after);
  const emojiCards = w.sentTo(actionsRoom).map((s) => JSON.stringify(logCardData(s.payload).fields));
  eq(emojiCards.length, 3, 'one card per emoji change');
  const all = emojiCards.join(' ');
  assert(all.includes('added') && all.includes('gone') && all.includes('old'), 'added/removed/renamed all reported');
  w.cleanup();
});

test('moderation log carries moderator, target, reason, channel and time', async () => {
  const w = createWorld();
  const toggles = require('../src/logs/toggles');
  const dispatch = require('../src/logs/dispatch');
  dispatch._resetDedupe();
  await logModeration(w.app, {
    guild: w.guild,
    moderator: w.mod.user,
    target: w.user.user,
    command: 'ban',
    reason: 'spam',
    channel: w.chat,
  });
  // A moderation action is one mod-category card in the row layout: a title,
  // then one row per fact with the label on the left and the value in a pill.
  const data = logCardData(w.lastSent(toggles.categoryChannel(w.app, 'mod')).payload);
  eq(data.title, 'member banned', 'the mod category title');
  eq(data.fields.length, 1);
  const body = data.fields[0].value;
  assert(!body.startsWith('> '), 'the card is rows, not one quoted sentence');
  assert(body.includes(w.mod.id) && body.includes(w.user.id), 'moderator and target named');
  assert(body.includes('spam'), 'the reason is in the card');
  assert(body.includes(w.chat.id), 'the channel is named');
  assert(/<t:\d{9,11}/.test(body), 'the time is a Discord timestamp');
  assert(!data.footer, 'no footer');
  w.cleanup();
});

test('forum thanks embed for threads under the forum channel only', async () => {
  const w = createWorld();
  await w.loadEmojis();
  const sent = [];
  const thread = {
    parentId: w.config.channels.forumThanks,
    ownerId: w.user.id,
    guild: w.guild,
    send: async (p) => sent.push(p),
  };
  eq(await handleThreadCreate(w.app, thread), true);
  eq(sent[0].embeds[0].data.color, 0xffc817, 'embed border uses the Yellow tier color at level 10');
  assert(sent[0].embeds[0].data.description.startsWith('Thanks for the boost'));
  assert(sent[0].embeds[0].data.description.includes(`<@${w.user.id}>`));
  assert(sent[0].embeds[0].data.description.includes('Because of you we are at 1 boosts'));
  assert(sent[0].content.includes(w.user.id));
  eq(await handleThreadCreate(w.app, { ...thread, parentId: '1' }), false);
  w.cleanup();
});

function storedZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

test('start.js self-update: zip parser + preserved paths (.env/data/node_modules never overwritten)', () => {
  const { parseZip, isPreservedPath } = require('../start');
  const zip = storedZip([
    ['Goaz-main/index.js', 'console.log(1)'],
    ['Goaz-main/src/voice/voice.js', 'code'],
    ['Goaz-main/assets/voice.png', Buffer.from([0x89, 0x50])],
  ]);
  const entries = parseZip(zip);
  eq(entries.length, 3);
  eq(entries[0].name, 'Goaz-main/index.js');
  eq(entries[0].data.toString(), 'console.log(1)');
  eq(isPreservedPath('.env'), true);
  eq(isPreservedPath('data/milan-db.json'), true);
  eq(isPreservedPath('node_modules/discord.js/package.json'), true);
  eq(isPreservedPath('src/voice/voice.js'), false);
  eq(isPreservedPath('config.json'), false);
});

test('store: rotating backups and corrupt-file recovery', () => {
  const dir = tmp();
  const dbPath = path.join(dir, 'milan-db.json');
  const s = new Store(dbPath, { backupIntervalMs: 0, backupKeep: 3 });
  s.setPath('coins.g.u', 42);
  s.flush(); // snapshots the previous file, then writes 42
  const wait = Date.now() + 8;
  while (Date.now() < wait) {
    /* ensure a newer mtime for the next backup */
  }
  s.setPath('coins.g.u', 99);
  s.flush(); // snapshots 42, then writes 99
  const backupDir = path.join(dir, 'backups');
  assert(
    fs.readdirSync(backupDir).some((f) => f.startsWith('milan-db.json.') && f.endsWith('.bak')),
    'rotating backup exists',
  );

  // Corrupt the main database: it is moved aside and the newest valid backup is restored.
  fs.writeFileSync(dbPath, '{not json');
  const recovered = new Store(dbPath, { backupIntervalMs: 60000, backupKeep: 3 });
  eq(recovered.getPath('coins.g.u'), 42, 'recovered data comes from the latest valid backup');
  assert(
    fs.readdirSync(dir).some((f) => f.startsWith('milan-db.json.corrupt-')),
    'corrupt file kept for inspection',
  );
  eq(JSON.parse(fs.readFileSync(dbPath, 'utf8')).coins.g.u, 42, 'recovered file written back atomically');

  // Rotation keeps only the configured number of snapshots.
  const backupsApi = require('../src/database/backups');
  for (const f of fs.readdirSync(dir)) {
    if (f.startsWith('milan-db.json.corrupt-')) fs.rmSync(path.join(dir, f), { force: true });
  }
  for (let i = 0; i < 6; i += 1) backupsApi.createFileBackup(dbPath, { keep: 2 });
  eq(fs.readdirSync(backupDir).filter((f) => f.endsWith('.bak')).length, 2, 'backup rotation honors keep');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('music logger: rotates the daily file and stats it once per file, not once per line', () => {
  const dir = tmp();
  const today = new Date().toISOString().slice(0, 10);
  const file = path.join(dir, `bot-${today}.log`);
  fs.writeFileSync(file, 'x'.repeat(2 * 1024 * 1024)); // already at the cap before the first write
  const logger = createLogger({ dir, level: 'info', console: false });
  const realStat = fs.statSync;
  let stats = 0;
  fs.statSync = function (p, ...rest) {
    if (String(p).startsWith(dir)) stats += 1;
    return realStat.call(fs, p, ...rest);
  };
  try {
    logger.info('after rotate');
    const rotated = fs.readdirSync(dir).filter((f) => /^bot-\d{4}-\d{2}-\d{2}\.\d{4}-/.test(f));
    eq(rotated.length, 1, 'oversized day file rotated once');
    eq(
      fs.readFileSync(path.join(dir, rotated[0]), 'utf8').length,
      2 * 1024 * 1024,
      'rotated file keeps the earlier bytes',
    );
    assert(fs.statSync(file).size < 1024, 'fresh file starts small');
    assert(fs.readFileSync(file, 'utf8').includes('after rotate'), 'new line goes to the fresh file');
    const afterRotate = stats;
    for (let i = 0; i < 20; i += 1) logger.info(`line ${i}`);
    eq(stats - afterRotate, 0, 'no statSync per log line once the file size is tracked');
    eq(fs.readFileSync(file, 'utf8').trim().split('\n').length, 21, 'every line reached the fresh file');
    fs.statSync = realStat;
  } finally {
    fs.statSync = realStat;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sqlite backups: snapshot and restore keep the original data', () => {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch (_) {
    return; // older Node without node:sqlite (engines now requires >=22.5)
  }
  const backupsApi = require('../src/database/backups');
  const dir = tmp();
  const dbPath = path.join(dir, '777.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE kv (k TEXT PRIMARY KEY, v INTEGER)');
  db.prepare('INSERT INTO kv (k, v) VALUES (?, ?)').run('coins', 10);
  const dest = backupsApi.backupSqlite(db, dbPath, { label: '777', keep: 2 });
  assert(dest && fs.existsSync(dest), 'sqlite snapshot created');
  db.prepare('UPDATE kv SET v = ? WHERE k = ?').run(99, 'coins');
  db.close();
  backupsApi.restoreSqliteBackup(dbPath, dest);
  const db2 = new DatabaseSync(dbPath);
  const row = db2.prepare('SELECT v FROM kv WHERE k = ?').get('coins');
  eq(Number(row.v), 10, 'restored sqlite has the snapshot value');
  db2.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('start.js safe updater: staging, validation, rollback, removed files', () => {
  const { applyUpdate, normalizeEntryPath } = require('../start');
  const root = tmp();
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const oldJs = 'module.exports = "old";';
  const newJs = 'module.exports = "new";';
  const brokenJs = 'module.exports = "broken-update";';
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=keep');
  fs.writeFileSync(path.join(root, 'badwords.json'), JSON.stringify({ seeded: true, words: ['keep-me'] }, null, 2));
  fs.writeFileSync(path.join(root, 'index.js'), oldJs);
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"old"}');
  const mk = (files) => files.map(([name, content]) => ({ name: `Goaz-main/${name}`, data: Buffer.from(content) }));
  const quiet = { root, log: () => {} };

  eq(normalizeEntryPath('Goaz-main/src/app.js').rel, 'src/app.js');
  eq(normalizeEntryPath('Goaz-main/../evil.js'), null, 'traversal rejected');
  eq(normalizeEntryPath('/abs/evil.js'), null, 'absolute path rejected');
  eq(normalizeEntryPath('Goaz-main/C:/evil.js'), null, 'drive path rejected');

  let res = applyUpdate(
    mk([
      ['index.js', newJs],
      ['package.json', '{"name":"x"}'],
      ['config.json', '{"guildId":"1"}'],
      ['.env', 'HACKED'],
      ['badwords.json', '{"seeded":true,"words":["overwrite-attempt"]}'],
      ['data/milan-db.json', '{}'],
      ['src/a.js', 'module.exports = 1;'],
      ['src/extra.js', 'module.exports = 2;'],
    ]),
    quiet,
  );
  eq(res.written, 5, 'changed files written; preserved .env/data/badwords skipped');
  eq(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), newJs);
  eq(fs.readFileSync(path.join(root, '.env'), 'utf8'), 'SECRET=keep', '.env never overwritten');
  eq(
    JSON.parse(fs.readFileSync(path.join(root, 'badwords.json'), 'utf8')).words,
    ['keep-me'],
    'badwords.json never overwritten',
  );
  assert(!fs.existsSync(path.join(root, 'data', 'milan-db.json')), 'data files in archive are skipped');
  assert(
    JSON.stringify(JSON.parse(fs.readFileSync(path.join(root, 'data', '.update-manifest.json'), 'utf8'))).includes(
      'src/extra.js',
    ),
    'manifest tracks archive files',
  );

  res = applyUpdate(
    mk([
      ['index.js', newJs],
      ['package.json', '{"name":"x"}'],
      ['config.json', '{"guildId":"1"}'],
      ['src/a.js', 'module.exports = 3;'],
    ]),
    quiet,
  );
  eq(res.removed, 1, 'file dropped from the archive is removed');
  assert(!fs.existsSync(path.join(root, 'src', 'extra.js')), 'removed file cleaned up');
  eq(fs.readFileSync(path.join(root, 'src', 'a.js'), 'utf8'), 'module.exports = 3;');

  // Invalid JS never reaches the live tree.
  let threw = false;
  try {
    applyUpdate(
      mk([
        ['index.js', 'function ('],
        ['package.json', '{}'],
      ]),
      quiet,
    );
  } catch (err) {
    threw = true;
    assert(/syntax check/i.test(err.message), `syntax error reported: ${err.message}`);
  }
  assert(threw, 'syntax-invalid update rejected');
  eq(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), newJs, 'live file untouched after validation failure');

  // Unsafe entry names abort before anything is written.
  threw = false;
  try {
    applyUpdate(
      [
        { name: 'Goaz-main/../evil.js', data: Buffer.from('x') },
        { name: 'Goaz-main/index.js', data: Buffer.from('module.exports = "pwn";') },
        { name: 'Goaz-main/package.json', data: Buffer.from('{}') },
      ],
      quiet,
    );
  } catch (_) {
    threw = true;
  }
  assert(threw, 'unsafe archive rejected');
  assert(!fs.existsSync(path.join(root, '..', 'evil.js')), 'nothing written outside root');
  eq(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), newJs, 'live tree untouched after path rejection');

  // A failure while committing rolls every applied file back.
  const manifestPath = path.join(root, 'data', '.update-manifest.json');
  fs.rmSync(manifestPath, { recursive: true, force: true });
  fs.mkdirSync(manifestPath);
  threw = false;
  try {
    applyUpdate(
      mk([
        ['index.js', brokenJs],
        ['package.json', '{"name":"y"}'],
      ]),
      quiet,
    );
  } catch (_) {
    threw = true;
  }
  assert(threw, 'commit failure surfaces');
  eq(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), newJs, 'applied file rolled back');
  eq(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), '{"name":"x"}', 'second applied file rolled back');
  fs.rmSync(root, { recursive: true, force: true });
});

test('start.js updater rejects bad archive versions and never touches .env/data', () => {
  const { applyUpdate } = require('../start');
  const root = tmp();
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=keep');
  fs.writeFileSync(path.join(root, 'badwords.json'), '{"seeded":true,"words":["keep"]}');
  fs.writeFileSync(path.join(root, 'data', 'milan-db.json'), '{"ok":true}');
  fs.writeFileSync(path.join(root, 'index.js'), 'module.exports = "live";');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"live"}');
  const mk = (files) => files.map(([name, content]) => ({ name: `Goaz-main/${name}`, data: Buffer.from(content) }));
  const quiet = { root, log: () => {} };

  const bads = [
    mk([
      ['index.js', 'module.exports = "broken"'],
      ['package.json', '{bad json'],
    ]),
    mk([
      ['index.js', 'function('],
      ['package.json', '{"name":"x"}'],
    ]),
    mk([
      ['index.js', 'module.exports = 1;'],
      ['package.json', '{"name":"x"}'],
      ['config.json', '{bad'],
    ]),
  ];
  for (const entries of bads) {
    let threw = false;
    try {
      applyUpdate(entries, quiet);
    } catch (_) {
      threw = true;
    }
    assert(threw, 'bad archive must be rejected');
  }

  eq(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), 'module.exports = "live";', 'live code untouched');
  eq(fs.readFileSync(path.join(root, '.env'), 'utf8'), 'SECRET=keep', '.env untouched');
  eq(
    fs.readFileSync(path.join(root, 'badwords.json'), 'utf8'),
    '{"seeded":true,"words":["keep"]}',
    'badwords untouched',
  );
  eq(fs.readFileSync(path.join(root, 'data', 'milan-db.json'), 'utf8'), '{"ok":true}', 'data untouched');
  fs.rmSync(root, { recursive: true, force: true });
});

test('ticket model: schema v3 migration is idempotent and state machine is strict', () => {
  const model = require('../src/tickets/model');
  const types = require('../src/tickets/types');
  const now = 1700000000000;
  const legacy = {
    legacy: {
      channelId: '111',
      channelName: 'support-old',
      guildId: 'g1',
      userId: 'u1',
      type: 'support',
      number: 7,
      status: 'open',
      claimedBy: null,
      escalated: false,
      added: ['u2', 'u2', '', 5],
      createdAt: now - 5000,
      details: null,
    },
    closedLegacy: {
      userId: 'u3',
      status: 'closed',
      closedBy: 's1',
      closedAt: now - 1000,
      deleteAt: now + 2000,
      createdAt: now - 9000,
      autoDeleted: true,
    },
    v2Record: {
      schemaVersion: 2,
      channelId: '333',
      channelName: 'support-v2',
      guildId: 'g1',
      userId: 'u4',
      type: 'support',
      number: 8,
      status: 'closed',
      closedBy: 's2',
      closedAt: now - 1500,
      createdAt: now - 2000,
      priority: 'urgent',
      customField: 'keep me',
    },
    invalid: 'not a record',
  };
  const plan = model.planTicketMigration(legacy, { now, guildId: 'fallback-g' });
  eq(plan.changed, 3);
  eq(plan.total, 4);
  const rec = plan.records.legacy;
  eq(rec.schemaVersion, 3);
  eq(rec.lastActivityAt, now - 5000);
  eq(rec.added, ['u2']);
  eq(rec.updatedAt, now - 5000);
  eq(rec.priority, 'normal');
  eq(rec.notes, []);
  eq(
    [rec.locked, rec.messageId, rec.firstResponseAt, rec.reopenCount, rec.rating, rec.reminderSentAt],
    [false, null, null, 0, null, null],
  );
  const v2 = plan.records.v2Record;
  eq(v2.schemaVersion, 3);
  eq(v2.priority, 'urgent', 'known v2 values survive the upgrade');
  eq(v2.customField, 'keep me', 'unknown fields survive the upgrade');
  eq(v2.notes, []);
  eq([v2.locked, v2.reopenCount, v2.rating], [false, 0, null]);
  assert(!('lastActivityAt' in legacy.legacy), 'planning does not mutate input');
  const closed = plan.records.closedLegacy;
  eq(closed.channelId, 'closedLegacy');
  eq(closed.status, 'closed');
  eq(closed.lastActivityAt, now - 1000);
  eq(closed.guildId, 'fallback-g');
  eq(closed.deleteAt, now + 2000);
  eq(plan.records.invalid, 'not a record', 'invalid values are kept untouched');
  const again = model.planTicketMigration(plan.records, { now: now + 10 });
  eq(again.changed, 0, 'second migration is a no-op');

  assert(model.canTransition('open', 'closed'));
  assert(model.canTransition('closed', 'open'));
  assert(!model.canTransition('closed', 'closed'));
  assert(!model.canTransition('deleted', 'open'));
  const r = model.createTicketRecord({
    channelId: 'c',
    channelName: 'support-x',
    guildId: 'g',
    userId: 'u',
    type: 'support',
    number: 1,
    now,
  });
  eq(r.schemaVersion, 3);
  eq(r.status, 'open');
  eq(r.lastActivityAt, now);
  eq([r.priority, r.locked, r.reopenCount], ['normal', false, 0]);
  eq(r.notes, []);
  eq([r.messageId, r.firstResponseAt, r.rating], [null, null, null]);
  assert(model.isPriority('HIGH'));
  assert(!model.isPriority('bogus'));
  eq(model.normalizePriority('bogus'), 'normal');
  eq(model.normalizeNotes([{ by: 'a', at: 5, text: ' hi ' }, { text: '' }, null, 'x'], now), [
    { by: 'a', at: 5, text: 'hi' },
  ]);
  eq(model.normalizeRating({ stars: 6, by: 'a' }), null);
  eq(model.normalizeRating({ stars: 4, by: 'a', at: 9 }), { stars: 4, by: 'a', at: 9 });
  model.transition(r, 'closed', { at: now + 5 });
  eq([r.status, r.updatedAt], ['closed', now + 5]);
  let threw = false;
  try {
    model.transition(r, 'deleted');
    model.transition(r, 'open');
  } catch (err) {
    threw = err.code === 'ERR_TICKET_TRANSITION';
  }
  assert(threw, 'transition out of deleted is rejected');

  const app = {
    settings: { role: (k) => (k === 'support' ? 'role-support' : null) },
    config: {
      buyBotId: 'role-buy',
      ticketOptions: {
        support: { label: 'Support', roleIds: ['role-support'] },
        staff: { label: 'Staff', roleIds: ['role-admin', 'role-staff'] },
        female_verification: { label: 'Female Verification', roleIds: ['role-fv'] },
        buyBot: { label: 'Buy Bot' },
        partner: { label: 'Partner', roleId: 'role-partner', mentionRoleId: 'role-partner', roleIds: ['role-partner'] },
      },
    },
  };
  eq(types.hasType('support'), true);
  eq(types.hasType('staff'), true);
  eq(types.hasType('female_verification'), true);
  eq(types.hasType('nope'), false);
  eq(types.typeLabel(app, 'buy_bot'), 'Buy Bot');
  eq(types.channelPrefix('buy_bot'), 'buy-bot');
  eq(types.channelPrefix('staff'), 'staff');
  eq(types.channelPrefix('female_verification'), 'verify');
  eq(types.staffRoleFor(app, 'partner'), 'role-partner');
  eq(types.staffRolesFor(app, 'support'), ['role-support']);
  eq(types.staffRolesFor(app, 'staff'), ['role-admin', 'role-staff']);
  eq(types.staffRolesFor(app, 'female_verification'), ['role-fv']);
  eq(types.staffRolesFor(app, 'partner'), ['role-partner']);
  eq(types.displayRoleFor(app, 'support'), 'role-support');
  eq(types.panelTypeKeys(), ['support', 'staff', 'female_verification', 'partner']);
  const appNoRoles = { config: { ticketOptions: {} }, settings: { role: () => null } };
  eq(types.displayRoleFor(appNoRoles, 'support'), '1565446860359868508', 'support keeps escalation fallback');
});

test('ticket stats: aggregates by type/staff/rating and normalizes missing fields', () => {
  const ticketStats = require('../src/tickets/stats');
  const values = new Map();
  const app = {
    store: {
      getPath: (p, fallback) => (values.has(p) ? values.get(p) : fallback),
      setPath: (p, v) => values.set(p, JSON.parse(JSON.stringify(v))),
    },
  };
  const rec = { guildId: 'g1', type: 'support' };
  ticketStats.recordOpen(app, rec);
  ticketStats.recordFirstResponse(app, rec, 1200);
  ticketStats.recordClaim(app, rec, 's1');
  ticketStats.recordClose(app, rec, { by: 's1' });
  ticketStats.recordDeleted(app, rec);
  ticketStats.recordReopen(app, rec);
  ticketStats.recordEscalated(app, rec);
  ticketStats.recordRating(app, { guildId: 'g1' }, 5);
  const s = ticketStats.read(app, 'g1');
  eq([s.opened, s.closed, s.deleted, s.reopened, s.escalated], [1, 1, 1, 1, 1]);
  eq(s.byType.support, { opened: 1, closed: 1 });
  eq(s.byStaff.s1, { claimed: 1, closed: 1 });
  eq(s.responseMs, { total: 1200, samples: 1 });
  eq([s.ratings.count, s.ratings.total, s.ratings.byStars[5]], [1, 5, 1]);
  ticketStats.recordClose(app, rec, { by: null, auto: true });
  eq(ticketStats.read(app, 'g1').autoClosed, 1);
  const bad = ticketStats.normalize({
    opened: '3',
    byType: null,
    byStaff: { s2: { claimed: '2' } },
    ratings: { count: 2, total: 9, byStars: { 5: 2 } },
  });
  eq(bad.opened, 3);
  eq(bad.byStaff.s2, { claimed: 2, closed: 0 });
  eq(Object.keys(bad.byStaff), ['s2']);
  eq(bad.ratings.byStars[5], 2);
  eq(bad.ratings.byStars[1], 0);
  eq(Object.keys(bad.byType).sort(), ['buy_bot', 'female_verification', 'partner', 'staff', 'support']);
});

test('embed style: every EmbedBuilder serializes its fields as one quoted house-style block', () => {
  const { EmbedBuilder } = require('discord.js');
  const { applyHouseStyle } = require('../src/utils/embedStyle');
  const e = new EmbedBuilder()
    .setTitle('Rules')
    .setDescription('Short line')
    .setColor(0xf0b232)
    .setFooter({ text: 'Glory' })
    .addFields({ name: 'First', value: 'one', inline: true }, { name: 'Second', value: 'two' });
  const expected = '> **First**\n> one\n> **Second**\n> two';
  const j1 = e.toJSON();
  eq(j1.title, 'rules', 'title kept, in the house lowercase');
  eq(j1.description, 'Short line', 'description kept');
  eq(j1.color, 0xf0b232, 'color kept');
  eq(j1.footer.text, 'Glory', 'footer kept');
  eq(j1.fields, [{ name: '\u200b', value: expected }], 'fields folded into one quoted body');
  eq(e.toJSON(), j1, 'serializing again never double-quotes');
  const styled = applyHouseStyle(e);
  eq(styled.toJSON(), j1, 'applyHouseStyle matches the serializer');
  eq(applyHouseStyle(styled).toJSON(), j1, 'applyHouseStyle is idempotent');
  const plain = new EmbedBuilder().setDescription('only text').toJSON();
  eq(plain.description, 'only text', 'description-only embed untouched');
  eq(plain.fields, undefined);
  const prequoted = new EmbedBuilder().addFields({ name: '\u200b', value: '> **A**\n> 1' }).toJSON();
  eq(prequoted.fields, [{ name: '\u200b', value: '> **A**\n> 1' }], 'pre-quoted body is not quoted twice');
});

test('embed variants: sections have bold headings + description, blank line between them, and survive the global hook', () => {
  const { buildEmbed } = require('../src/utils/embedStyle');
  const embed = buildEmbed(
    'error',
    {
      title: 'Command failed',
      intro: 'Could not run `ban`.',
      sections: [
        { heading: 'Missing permissions', text: 'The bot needs **Ban Members**.' },
        { heading: 'Need help?', text: 'Use `.help ban`.' },
      ],
      footer: 'Extra note',
      thumbnail: 'https://example.test/thumb.png',
      image: 'https://example.test/image.png',
      author: { name: 'Glory' },
      url: 'https://example.test/msg',
      timestamp: '2026-12-25T08:00:00.000Z',
    },
    {},
  );
  const data = embed.toJSON();
  eq(data.title, 'command failed', 'no emoji unless the theme sets one, lowercase house style');
  eq(data.description, 'Could not run `ban`.', 'short intro is the description');
  eq(data.fields.length, 1, 'all sections live in one quoted field');
  eq(data.fields[0].name, '\u200b');
  eq(
    data.fields[0].value,
    ['> **Missing permissions**', '> The bot needs **Ban Members**.', '> **Need help?**', '> Use `.help ban`.'].join(
      '\n',
    ),
    'bold headings, description under each, sections sit tight with no blank quoted line',
  );
  eq(data.footer.text, 'Extra note • Glory', 'context footer + branding');
  eq(data.thumbnail.url, 'https://example.test/thumb.png');
  eq(data.image.url, 'https://example.test/image.png');
  eq(data.author.name, 'Glory');
  eq(data.url, 'https://example.test/msg');
  assert(data.timestamp, 'timestamp kept');
  eq(embed.toJSON(), data, 'serializing through the global hook never double-quotes a sectioned body');
  eq(
    require('../src/utils/embedStyle').applyHouseStyle(embed).toJSON(),
    data,
    'applyHouseStyle is idempotent on sectioned bodies',
  );
});

test('embed theme: colors, footer, branding and emojis come from one configurable place', () => {
  const {
    buildEmbed,
    configureEmbedStyle,
    getTheme,
    resetTheme,
    EmbedLimitError,
    LIMITS,
  } = require('../src/utils/embedStyle');
  const { validateConfig } = require('../src/utils/config');
  resetTheme();
  configureEmbedStyle({
    embedStyle: {
      branding: 'GOAZ',
      footer: '{branding} • House',
      colors: { info: '#112233', error: '#ff0000' },
      emojis: { error: '!', info: '' },
    },
  });
  eq(getTheme().colors.info, 0x112233);
  eq(getTheme().colors.success, 0x57f287, 'unspecified variant colors keep the defaults');
  const err = buildEmbed('error', { title: 'Boom', intro: 'Short', sections: ['Broken'] }).toJSON();
  eq(err.color, 0xff0000);
  eq(err.title, '! boom', 'variant emoji prefixes the title, lowercase');
  eq(err.footer.text, 'GOAZ • House', '{branding} token expands in the footer');
  const info = buildEmbed('info', {
    title: 'Rules',
    sections: [{ heading: 'One', text: 'two' }],
    footer: 'Context',
  }).toJSON();
  eq(info.color, 0x112233);
  eq(info.title, 'rules');
  eq(info.footer.text, 'Context • GOAZ • House');

  // Header limits never truncate silently.
  const throws = (fn, label) => {
    let got = null;
    try {
      fn();
    } catch (e) {
      got = e;
    }
    assert(got instanceof EmbedLimitError, label);
  };
  throws(() => buildEmbed('info', { title: 'x'.repeat(LIMITS.title + 1) }), 'oversize title throws');
  throws(() => buildEmbed('info', { title: 'T', intro: 'x'.repeat(LIMITS.description + 1) }), 'oversize intro throws');
  throws(() => buildEmbed('nope', { title: 'T' }), 'unknown variant throws');

  // Config validation rejects bad embedStyle entries.
  const cfg = loadConfig(ROOT);
  eq(validateConfig(cfg), [], 'repo config passes validation');
  const bad = validateConfig({
    ...cfg,
    embedStyle: { ...cfg.embedStyle, colors: { info: 'blue' }, emojis: { info: 5 } },
  });
  assert(
    bad.some((p) => p.includes('embedStyle.colors.info')),
    'bad color reported',
  );
  assert(
    bad.some((p) => p.includes('embedStyle.emojis.info')),
    'bad emoji reported',
  );
  configureEmbedStyle(cfg);
});

test('embed limits: long bodies split into pages without losing text; overflow throws instead of truncating', () => {
  const { buildEmbed, buildEmbeds, EmbedLimitError, LIMITS, serializedEmbedSize } = require('../src/utils/embedStyle');
  const longText = `start ${'abcdefghij'.repeat(520)} end`;
  const pages = buildEmbeds('paginated', {
    title: 'Long card',
    intro: 'Split across pages.',
    sections: [{ heading: 'Long section', text: longText }],
  });
  assert(pages.length > 1 && pages.length <= LIMITS.embedsPerMessage, 'long text is split across embeds');
  let rebuilt = '';
  for (const [i, embed] of pages.entries()) {
    const data = embed.toJSON();
    eq(data.fields.length, 1);
    assert(data.fields[0].value.length <= LIMITS.fieldValue, 'every body fits one field');
    assert(serializedEmbedSize(data) <= LIMITS.total, 'every embed stays under the 6000-character total');
    assert(data.footer.text.includes(`Page ${i + 1}/${pages.length}`), 'page indicator shows position');
    if (i > 0) eq(data.description, undefined, 'intro only appears once');
    rebuilt += data.fields[0].value
      .split('\n')
      .map((line) => line.slice(2))
      .join('');
  }
  eq(rebuilt, `**Long section**${longText}`, 'no character is dropped while splitting');
  let threw = null;
  try {
    buildEmbed('paginated', { title: 'Long', sections: [{ heading: 'S', text: longText }] });
  } catch (e) {
    threw = e;
  }
  assert(threw instanceof EmbedLimitError, 'single-embed builder refuses to drop extra pages');
  threw = null;
  try {
    buildEmbeds('info', { title: 'Huge', sections: [{ heading: 'S', text: 'z'.repeat(30000) }] });
  } catch (e) {
    threw = e;
  }
  assert(
    threw instanceof EmbedLimitError && /10 embeds/.test(threw.message),
    'more than 10 pages throws instead of truncating',
  );
});

test('badwords: stored in its own badwords.json file, not in the database, with a one-time migration backup', () => {
  const bw = require('../src/systems/badwords');
  const w = createWorld();
  const fresh = bw.listBadWords(w.app);
  assert(fresh.length > 0, 'configured defaults are seeded');
  assert(fs.existsSync(w.badwordsFile), 'badwords.json created in the bot folder location');
  const doc = JSON.parse(fs.readFileSync(w.badwordsFile, 'utf8'));
  eq(doc.seeded, true);
  eq(doc.words, fresh);
  eq(w.store.getPath('badwords'), undefined, 'fresh world stores nothing in the database');
  eq(bw.addBadWord(w.app, 'tmpword').added, true);
  assert(JSON.parse(fs.readFileSync(w.badwordsFile, 'utf8')).words.includes('tmpword'), 'add writes the file');
  eq(w.store.getPath('badwords'), undefined, 'add does not touch the database');
  assert(bw.removeBadWord(w.app, 'tmpword'), 'remove works');
  assert(!JSON.parse(fs.readFileSync(w.badwordsFile, 'utf8')).words.includes('tmpword'), 'remove writes the file');
  w.cleanup();

  // Legacy database entries migrate once into the file, with a backup, then leave the database.
  const w2 = createWorld();
  w2.store.setPath('badwords', ['legacyone', 'legacy two']);
  w2.store.setPath('meta.badwordsSeeded', true);
  w2.store.flush();
  eq(bw.listBadWords(w2.app), ['legacyone', 'legacy two']);
  eq(JSON.parse(fs.readFileSync(w2.badwordsFile, 'utf8')).words, ['legacyone', 'legacy two']);
  eq(w2.store.getPath('badwords'), undefined, 'legacy list removed from the database');
  eq(w2.store.getPath('meta.badwordsSeeded'), undefined);
  const bdir = path.join(path.dirname(w2.dbPath), 'backups');
  const migrations = () => fs.readdirSync(bdir).filter((f) => f.includes('pre-badwords-file-migration'));
  eq(migrations().length, 1, 'a pre-migration backup is kept');
  const backup = JSON.parse(fs.readFileSync(path.join(bdir, migrations()[0]), 'utf8'));
  eq(backup.badwords, ['legacyone', 'legacy two']);
  // Idempotent: a second load makes no further backup, and file changes survive a reload.
  eq(bw.listBadWords(w2.app), ['legacyone', 'legacy two']);
  eq(migrations().length, 1);
  bw.addBadWord(w2.app, 'persisted');
  bw.removeBadWord(w2.app, 'legacyone');
  const reloaded = { badwordsFile: w2.badwordsFile, config: w2.app.config, store: w2.store };
  eq(bw.listBadWords(reloaded), ['legacy two', 'persisted']);
  eq(w2.store.getPath('badwords'), undefined, 'reload does not write the list back to the database');
  w2.cleanup();
});

test('badwords: word-bounded matching avoids substring false positives and keeps prefixes/phrases', () => {
  const bw = require('../src/systems/badwords');
  const w = createWorld();
  try {
    bw.addBadWords(w.app, ['كس', 'دين', 'زب', 'نيك', 'خول']);
    // Normal words that merely contain a short bad word as a substring.
    for (const normal of ['كساولي', 'ديناصور', 'زبدة', 'زبون', 'نيكل', 'خوليو', 'دخول', 'مدين']) {
      eq(bw.findBadWord(w.app, normal), null, `no false positive for ${normal}`);
    }
    // Standalone words and common attached Arabic clitics/articles still match.
    eq(bw.findBadWord(w.app, 'كس'), 'كس');
    eq(bw.findBadWord(w.app, 'وكس'), 'كس');
    eq(bw.findBadWord(w.app, 'الدين'), 'دين');
    eq(bw.findBadWord(w.app, 'بالدين'), 'دين');
    eq(bw.findBadWord(w.app, 'يا زب'), 'زب');
    // Multi-word stored entries match across whitespace and punctuation.
    eq(bw.findBadWord(w.app, 'يا كسمك'), 'كسمك');
    eq(bw.findBadWord(w.app, 'كسمك،'), 'كسمك');
    eq(bw.findBadWord(w.app, 'كس أمك'), 'كس أمك');
    // Latin words are matched as whole tokens too.
    bw.addBadWord(w.app, 'badword');
    eq(bw.findBadWord(w.app, 'badwordxyz'), null);
    eq(bw.findBadWord(w.app, 'الbadword'), 'badword');
    eq(bw.findBadWord(w.app, 'badword!'), 'badword');
  } finally {
    w.cleanup();
  }
});

test('badwords: third warning note is truthful and does not claim a wipe/role removal', async () => {
  const bw = require('../src/systems/badwords');
  const w = createWorld();
  fs.writeFileSync(w.badwordsFile, JSON.stringify({ seeded: true, words: ['badword'] }, null, 2));
  const member = w.makeMember('100000000000000555', { name: 'BadUser' });
  const sendWarning = async (content) => {
    const msg = w.say(member, w.chat, content);
    await bw.handleBadWordMessage(w.app, msg);
    return (
      w
        .sentTo(w.chat.id)
        .map((s) => s.payload?.embeds?.[0]?.data?.description || '')
        .filter(Boolean)
        .at(-1) || ''
    );
  };
  await sendWarning('badword one');
  await sendWarning('badword two');
  const third = await sendWarning('badword three');
  assert(third.includes('Warn #3'), `third warning tagged: ${third}`);
  assert(!third.includes('تصفير الكوينز'), `no fake wipe claim: ${third}`);
  assert(third.includes('no automatic data reset'), `truthful note: ${third}`);
  w.cleanup();
});

test('maintenance: cleans stale staging/temp files and prunes old backups/logs', () => {
  const maintenance = require('../src/utils/maintenance');
  const root = tmp();
  const data = path.join(root, 'data');
  const backups = path.join(data, 'backups');
  const logs = path.join(root, 'logs');
  const DAY_MS = 24 * 60 * 60 * 1000;
  fs.mkdirSync(backups, { recursive: true });
  fs.mkdirSync(logs, { recursive: true });
  fs.mkdirSync(path.join(data, '.update-staging-old'), { recursive: true });
  fs.writeFileSync(path.join(data, '.update-staging-old', 'x.txt'), 'x');
  fs.writeFileSync(path.join(data, 'milan-db.json.123.tmp'), 'tmp');
  // old yt-dlp/music temp files in data/tmp
  fs.mkdirSync(path.join(data, 'tmp'), { recursive: true });
  fs.writeFileSync(path.join(data, 'tmp', 'old-audio.part'), 'abc');
  fs.writeFileSync(path.join(data, 'tmp', 'new-audio.part'), 'def');
  // old backup + recent backup (all valid JSON objects)
  for (let i = 0; i < 12; i += 1) {
    const p = path.join(backups, `milan-db.json.pre-${String(i).padStart(2, '0')}-2026-01-01T00-00-00-000Z.bak`);
    fs.writeFileSync(p, JSON.stringify({ i }));
    const t = Date.now() - i * DAY_MS;
    fs.utimesSync(p, t / 1000, t / 1000);
  }
  // old log
  for (let i = 0; i < 16; i += 1) {
    const p = path.join(logs, `bot-2026-01-${String(i + 1).padStart(2, '0')}.log`);
    fs.writeFileSync(p, 'x'.repeat(2000));
    const t = Date.now() - i * DAY_MS;
    fs.utimesSync(p, t / 1000, t / 1000);
  }
  // make staging/temp old
  const old = (Date.now() - 2 * DAY_MS) / 1000;
  fs.utimesSync(path.join(data, '.update-staging-old'), old, old);
  fs.utimesSync(path.join(data, 'milan-db.json.123.tmp'), old, old);
  fs.utimesSync(path.join(data, 'tmp', 'old-audio.part'), old, old);

  const res = maintenance.runMaintenance({ rootDir: root, dataDir: data, logsDir: logs });
  assert(res.stagingRemoved >= 1, 'stale staging removed');
  assert(res.tempRemoved >= 1, 'stale tmp removed');
  assert(res.dataTmpRemoved >= 1, 'stale data/tmp removed');
  assert(fs.existsSync(path.join(data, 'milan-db.json.123.tmp')) === false, 'tmp gone');
  assert(fs.existsSync(path.join(data, '.update-staging-old')) === false, 'staging gone');
  assert(fs.existsSync(path.join(data, 'tmp', 'old-audio.part')) === false, 'old data/tmp gone');
  assert(fs.existsSync(path.join(data, 'tmp', 'new-audio.part')) === true, 'new data/tmp kept');
  const backupFiles = fs.readdirSync(backups).filter((f) => f.endsWith('.bak'));
  assert(backupFiles.length <= 10, `backups pruned: ${backupFiles.length}`);
  const logFiles = fs.readdirSync(logs);
  assert(logFiles.length <= 14, `logs pruned: ${logFiles.length}`);
  fs.rmSync(root, { recursive: true, force: true });
});

test('maintenance: keeps newest valid backup per data file even when very old', () => {
  const maintenance = require('../src/utils/maintenance');
  const root = tmp();
  const backups = path.join(root, 'data', 'backups');
  const DAY_MS = 24 * 60 * 60 * 1000;
  fs.mkdirSync(backups, { recursive: true });
  const old = path.join(backups, 'milan-db.json.pre-old-2020-01-01T00-00-00-000Z.bak');
  fs.writeFileSync(old, JSON.stringify({ ok: true }));
  const veryOld = (Date.now() - 365 * DAY_MS) / 1000;
  fs.utimesSync(old, veryOld, veryOld);
  // corrupted newer backup should not be treated as the kept valid one
  const bad = path.join(backups, 'milan-db.json.pre-bad-2026-01-01T00-00-00-000Z.bak');
  fs.writeFileSync(bad, '{broken');
  const newer = (Date.now() - 10 * DAY_MS) / 1000;
  fs.utimesSync(bad, newer, newer);
  maintenance.runMaintenance({ rootDir: root, dataDir: path.join(root, 'data'), logsDir: path.join(root, 'logs') });
  assert(fs.existsSync(old), 'oldest valid backup is kept');
  fs.rmSync(root, { recursive: true, force: true });
});

test('maintenance: cleans yt-dlp temp dirs, music logs, corrupt copies and rollback leftovers', () => {
  const maintenance = require('../src/utils/maintenance');
  const root = tmp();
  const data = path.join(root, 'data');
  const musicLogs = path.join(data, 'music-logs');
  const tmpDir = path.join(data, 'tmp');
  const DAY_MS = 24 * 60 * 60 * 1000;
  try {
    fs.mkdirSync(musicLogs, { recursive: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
    // Stale yt-dlp extraction / per-process dirs and a fresh one that must stay.
    for (const name of ['_MEIold', 'ytdlp-old']) {
      const d = path.join(tmpDir, name);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'payload.bin'), 'x'.repeat(64));
      const old = (Date.now() - 2 * DAY_MS) / 1000;
      fs.utimesSync(d, old, old);
    }
    const fresh = path.join(tmpDir, 'ytdlp-fresh');
    fs.mkdirSync(fresh, { recursive: true });
    fs.writeFileSync(path.join(fresh, 'chunk.bin'), 'new');

    // More than 5 daily music log files; the old ones must go.
    for (let i = 1; i <= 9; i += 1) {
      const p = path.join(musicLogs, `bot-2025-12-0${i}.log`);
      fs.writeFileSync(p, 'x'.repeat(100));
      const t = (Date.now() - (30 - i) * 1000) / 1000;
      fs.utimesSync(p, t, t);
    }

    // Corrupt safety copies are capped per data file (newest 2 kept).
    for (const [ts, offset] of [
      [1000, 50000],
      [2000, 40000],
      [3000, 30000],
    ]) {
      const p = path.join(data, `milan-db.json.corrupt-${ts}`);
      fs.writeFileSync(p, '{}');
      const t = (Date.now() - offset) / 1000;
      fs.utimesSync(p, t, t);
    }

    // Stale rollback directory with no pending boot marker.
    const rollback = path.join(data, '.update-rollback');
    fs.mkdirSync(path.join(rollback, 'files'), { recursive: true });
    fs.writeFileSync(path.join(rollback, 'manifest.json'), '{}');
    const old = (Date.now() - 2 * DAY_MS) / 1000;
    fs.utimesSync(rollback, old, old);

    const res = maintenance.runMaintenance({ rootDir: root, dataDir: data, logsDir: path.join(root, 'logs') });
    assert(res.dataTmpRemoved >= 2, 'stale yt-dlp dirs removed');
    assert(!fs.existsSync(path.join(tmpDir, '_MEIold')), 'stale _MEI dir removed');
    assert(!fs.existsSync(path.join(tmpDir, 'ytdlp-old')), 'stale ytdlp-* dir removed');
    assert(fs.existsSync(fresh), 'fresh yt-dlp dir kept');
    const logsLeft = fs.readdirSync(musicLogs);
    assert(logsLeft.length <= 5, `music logs capped: ${logsLeft.length}`);
    const corruptLeft = fs.readdirSync(data).filter((f) => f.includes('.corrupt-'));
    eq(corruptLeft.length, 2, 'only newest two corrupt copies kept');
    assert(!fs.existsSync(path.join(data, 'milan-db.json.corrupt-1000')), 'oldest corrupt copy removed');
    assert(res.rollbackRemoved === 1, 'stale rollback dir removed');
    assert(!fs.existsSync(rollback), 'rollback dir gone');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('maintenance: rollback copy is kept while an update boot is pending', () => {
  const maintenance = require('../src/utils/maintenance');
  const root = tmp();
  const data = path.join(root, 'data');
  const DAY_MS = 24 * 60 * 60 * 1000;
  try {
    const rollback = path.join(data, '.update-rollback');
    fs.mkdirSync(path.join(rollback, 'files'), { recursive: true });
    fs.writeFileSync(path.join(data, '.update-pending.json'), '{"at":1}');
    const old = (Date.now() - 2 * DAY_MS) / 1000;
    fs.utimesSync(rollback, old, old);
    const res = maintenance.runMaintenance({ rootDir: root, dataDir: data, logsDir: path.join(root, 'logs') });
    eq(res.rollbackRemoved, 0, 'pending rollback untouched');
    assert(fs.existsSync(rollback), 'rollback dir kept for pending boot');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('music process temp isolation: child TMPDIR is private and removed after exit, timeout and kill', async () => {
  const { runCommand, startProcess } = require('../src/musicbot/utils/process');
  const root = tmp();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitEmpty = async () => {
    for (let i = 0; i < 100 && fs.readdirSync(root).length; i += 1) await sleep(25);
  };
  try {
    // Normal metadata call: child sees a private dir that is gone afterwards.
    const out = await runCommand(process.execPath, ['-e', 'console.log(process.env.TMPDIR)'], {
      tmpRoot: root,
      timeoutMs: 10000,
    });
    const used = out.stdout.trim();
    assert(used.startsWith(root), 'TMPDIR points under tmpRoot');
    assert(!fs.existsSync(used), 'temp dir removed after normal exit');
    eq(fs.readdirSync(root).length, 0, 'no temp dirs left after command');

    // Timed-out search: SIGKILL still cleans the temp directory.
    let timeoutErr = null;
    try {
      await runCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { tmpRoot: root, timeoutMs: 250 });
    } catch (err) {
      timeoutErr = err;
    }
    assert(timeoutErr && /timed out/.test(timeoutErr.message), 'hung command timed out');
    await waitEmpty();
    eq(fs.readdirSync(root).length, 0, 'temp dir removed after timeout kill');

    // Streaming child (skipped/stopped song): kill removes its private dir too.
    const handle = startProcess(
      process.execPath,
      [
        '-e',
        'require("node:fs").writeFileSync(require("node:path").join(process.env.TMPDIR, "chunk.bin"), "x"); process.stdout.write(process.env.TMPDIR); setInterval(() => {}, 1000)',
      ],
      { tmpRoot: root },
    );
    const closed = new Promise((resolve) => handle.onExit(() => resolve()));
    const streamTmp = await new Promise((resolve, reject) => {
      let buf = '';
      handle.stdout.on('data', (chunk) => {
        buf += chunk.toString();
        if (buf.includes(root)) resolve(buf.trim());
      });
      handle.onError(reject);
    });
    assert(fs.existsSync(path.join(streamTmp, 'chunk.bin')), 'stream wrote inside its own temp dir');
    handle.kill();
    await closed;
    await waitEmpty();
    assert(!fs.existsSync(streamTmp), 'stream temp dir removed after kill');
    eq(fs.readdirSync(root).length, 0, 'no temp dirs left after kill');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('music logger: daily prune caps log files even when no file reaches the rotation size', () => {
  const dir = tmp();
  try {
    for (let i = 1; i <= 8; i += 1) {
      const p = path.join(dir, `bot-2025-12-0${i}.log`);
      fs.writeFileSync(p, 'old');
      const t = (Date.now() - (30 - i) * 1000) / 1000;
      fs.utimesSync(p, t, t);
    }
    const logger = createLogger({ dir, level: 'info', console: false });
    logger.info('new day line');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.log'));
    eq(files.length, 5, 'old daily files pruned to keep count');
    assert(files.includes(`bot-${new Date().toISOString().slice(0, 10)}.log`), "today's file kept");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('process handlers: unhandledRejection logs and continues; uncaughtException exits', async () => {
  const { handleUnhandledRejection, handleUncaughtException } = require('../src/utils/processHandlers');
  const logs = [];
  const logger = { error: (...a) => logs.push(a.join(' ')) };
  const unknown = Object.assign(new Error('Unknown Message'), { code: 10008 });
  const missing = Object.assign(new Error('Missing Permissions'), { code: 50013 });
  const r1 = handleUnhandledRejection(unknown, logger);
  const r2 = handleUnhandledRejection(missing, logger);
  eq(r1.exited, false);
  eq(r2.exited, false);
  assert(logs.some((l) => l.includes('unhandledRejection') && l.includes('Unknown Message')));
  assert(logs.some((l) => l.includes('Missing Permissions')));

  let exited = null;
  let shutdowns = 0;
  await handleUncaughtException(new Error('boom'), {
    logger,
    noteCrashFn: () => ({ count: 1 }),
    crashLimit: 3,
    crashWindowMs: 5000,
    crashLoopDelayMs: 0,
    shutdownFn: async () => {
      shutdowns += 1;
    },
    exit: (code) => {
      exited = code;
    },
    setTimeoutFn: (fn) => fn(),
  });
  eq(exited, 1);
  eq(shutdowns, 1);
});

test('start.js runtime rollback: failed boot restores previous version and skips same commit', async () => {
  const start = require('../start');
  const root = tmp();
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'index.js'), 'module.exports = "old";\n');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"x"}\n');
  const mk = (files) => files.map(([name, content]) => ({ name: `Goaz-main/${name}`, data: Buffer.from(content) }));
  const quiet = { root, log: () => {} };

  const res = start.applyUpdate(
    mk([
      ['index.js', 'module.exports = "new";\n'],
      ['package.json', '{"name":"x"}\n'],
    ]),
    quiet,
  );
  eq(res.written, 1);
  start.markPendingBoot(root, { repo: 'fahodamoh-stack/Goaz', ref: 'main', commit: 'abc1234def' });
  eq(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), 'module.exports = "new";\n');

  const rb = start.rollbackPendingBoot(root, () => {});
  assert(rb.rolledBack, 'rollback happened');
  eq(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), 'module.exports = "old";\n', 'previous version restored');
  const skip = start.readSkipUpdate(root);
  eq(skip.commit, 'abc1234def', 'bad commit recorded');

  let fetched = false;
  const out = await start.selfUpdate({
    root,
    env: { GLORY_UPDATE_COMMIT: 'abc1234def', GLORY_AUTO_UPDATE: '1' },
    fetchImpl: async () => {
      fetched = true;
      throw new Error('should not fetch');
    },
  });
  assert(out.skipped, 'update skipped');
  eq(fetched, false, 'same bad commit was not downloaded again');
  fs.rmSync(root, { recursive: true, force: true });
});

test('start.js updater: optional SHA-256 pin rejects mismatched archives and accepts matching ones', async () => {
  const start = require('../start');
  const crypto = require('node:crypto');
  const root = tmp();
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'index.js'), 'module.exports = "old";\n');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"x"}\n');
  const zip = storedZip([
    ['Goaz-main/index.js', 'module.exports = "new";\n'],
    ['Goaz-main/package.json', '{"name":"x"}\n'],
  ]);
  const good = crypto.createHash('sha256').update(zip).digest('hex');
  let fetchCount = 0;
  const fetchImpl = async () => {
    fetchCount += 1;
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength),
    };
  };

  // Malformed digest is rejected before any network request.
  let badFormat = null;
  try {
    await start.selfUpdate({ root, env: { GLORY_AUTO_UPDATE: '1', GLORY_UPDATE_SHA256: 'not-a-sha' }, fetchImpl });
  } catch (err) {
    badFormat = err;
  }
  assert(badFormat && /64-character hex/.test(badFormat.message), 'invalid digest format rejected');
  eq(fetchCount, 0, 'no download for malformed digest');

  // A mismatched digest aborts before any file is touched.
  let rejected = null;
  try {
    await start.selfUpdate({
      root,
      env: { GLORY_AUTO_UPDATE: '1', GLORY_UPDATE_BRANCH: 'main', GLORY_UPDATE_SHA256: '0'.repeat(64) },
      fetchImpl,
    });
  } catch (err) {
    rejected = err;
  }
  assert(rejected && /SHA-256 mismatch/.test(rejected.message), 'mismatched digest rejected');
  eq(
    fs.readFileSync(path.join(root, 'index.js'), 'utf8'),
    'module.exports = "old";\n',
    'files untouched after mismatch',
  );

  // The matching digest applies the update.
  const ok = await start.selfUpdate({
    root,
    env: { GLORY_AUTO_UPDATE: '1', GLORY_UPDATE_BRANCH: 'main', GLORY_UPDATE_SHA256: good },
    fetchImpl,
  });
  eq(ok.written, 1, 'matching digest applies update');
  eq(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), 'module.exports = "new";\n');
  fs.rmSync(root, { recursive: true, force: true });
});

test('config validation: optional IDs, nested sections and non-object input are covered', () => {
  eq(validateConfig(config), []);
  eq(validateConfig(null), ['config must be an object']);
  eq(validateConfig('nope'), ['config must be an object']);
  eq(validateConfig({ ...config, guildId: '0' }), [], 'guildId "0" sentinel remains valid');
  const cases = [
    [{ autoroleId: 'nope' }, /autoroleId/],
    [{ botAutoroleId: '123' }, /botAutoroleId/],
    [{ allRoleId: 'abc' }, /allRoleId/],
    [{ pictureRoleId: 'abc' }, /pictureRoleId/],
    [{ badwordsExemptChannels: ['abc'] }, /badwordsExemptChannels\[0\]/],
    [{ badwordsExemptUsers: ['abc'] }, /badwordsExemptUsers\[0\]/],
    [{ imageAllowedChannels: 'not-array' }, /imageAllowedChannels/],
    [{ defaultBadwords: ['ok', ''] }, /defaultBadwords\[1\]/],
    [{ roleImages: { ...config.roleImages, roles: { notarole: 'x.png' } } }, /roleImages\.roles\.notarole/],
    [
      { roleImages: { ...config.roleImages, roles: { [config.roles.admin]: 5 } } },
      /roleImages\.roles\..*non-empty string/,
    ],
    [{ games: { roles: [{ roleId: 'bad', emojiId: config.emojis.coins }] } }, /games\.roles\[0\]\.roleId/],
    [{ games: { roles: 'nope' } }, /games\.roles must be an array/],
    [{ forum: { boosterRoleId: 'bad' } }, /forum\.boosterRoleId/],
    [
      { ticketOptions: { ...config.ticketOptions, partner: { ...config.ticketOptions.partner, roleId: 'bad' } } },
      /ticketOptions\.partner\.roleId/,
    ],
    [
      {
        ticketOptions: { ...config.ticketOptions, partner: { ...config.ticketOptions.partner, mentionRoleId: 'bad' } },
      },
      /ticketOptions\.partner\.mentionRoleId/,
    ],
    [{ levelSystem: { ...config.levelSystem, curve: { scale: -1 } } }, /levelSystem\.curve\.scale/],
    [
      {
        levelSystem: {
          ...config.levelSystem,
          statusTiers: [{ min: 1, max: 2, name: '', roleId: config.roles.support }],
        },
      },
      /levelSystem\.statusTiers\[0\]\.name/,
    ],
    [
      { levelSystem: { ...config.levelSystem, rewardTiers: [{ min: 1, max: 2, coins: -1 }] } },
      /levelSystem\.rewardTiers\[0\]\.coins/,
    ],
    [{ levelSystem: { ...config.levelSystem, barTrackFallback: [1, 2] } }, /levelSystem\.barTrackFallback/],
    [{ levelSystem: { ...config.levelSystem, levelRoles: { x: config.roles.support } } }, /levelSystem\.levelRoles\.x/],
    [{ welcome: { ...config.welcome, width: 'wide' } }, /welcome\.width/],
    [{ rankCard: { ...config.rankCard, gifFrames: -1 } }, /rankCard\.gifFrames/],
    [{ voice: { ...config.voice, watchdogMs: 'soon' } }, /voice\.watchdogMs/],
    [{ levelUp: { ...config.levelUp, frames: 'many' } }, /levelUp\.frames/],
    [{ assets: { ...config.assets, fonts: 'nope' } }, /assets\.fonts must be an object/],
    [{ assets: { ...config.assets, bars: [5] } }, /assets\.bars\[0\]/],
    [{ tickets: { ...config.tickets, deleteDelaySeconds: -5 } }, /tickets\.deleteDelaySeconds/],
    [{ cooldowns: { ...config.cooldowns, default: -1 } }, /cooldowns\.default/],
    [{ permissions: { ...config.permissions, roleManagerRoles: 'x' } }, /permissions\.roleManagerRoles/],
    [{ shop: { items: { [Object.keys(config.shop.items)[0]]: -1 } } }, /shop\.items/],
    [{ channels: { ...config.channels, relay: 'abc' } }, /channels\.relay/],
    [{ tempVoicePanelHidden: 'yes' }, /tempVoicePanelHidden/],
    [
      { tempVoice: { ...config.tempVoice, types: [{ key: 'x', defaults: { chat: 'nope' } }] } },
      /tempVoice\.types\[0\]\.defaults\.chat/,
    ],
    [
      { tempVoice: { ...config.tempVoice, types: [1, 2, 3, 4, 5, 6].map((i) => ({ key: `k${i}` })) } },
      /at most five room types/,
    ],
    [
      { tempVoice: { ...config.tempVoice, types: [{ key: 'x', emojiKey: 'tvNope' }] } },
      /tempVoice\.types\[0\]\.emojiKey/,
    ],
    [{ activity: 5 }, /activity/],
  ];
  for (const [patch, pattern] of cases) {
    const problems = validateConfig({ ...config, ...patch });
    assert(
      problems.some((p) => pattern.test(p)),
      `expected ${pattern} in ${JSON.stringify(problems)}`,
    );
  }
  eq(
    validateConfig({ ...config, channels: { ...config.channels, relay: 'abc' } }).length,
    1,
    'single bad channel still yields exactly one problem',
  );
});

test('backup: permission overwrites are captured, sanitized, mapped to recreated roles and restored safely', async () => {
  const { PermissionFlagsBits: PF, Collection } = require('discord.js');
  const dir = tmp();
  const store = new Store(path.join(dir, 'db.json'));
  const app = { config: { ...config, roles: { ...config.roles, admin: '111111111111111111' } }, store };
  const adminId = '111111111111111111';
  const existingRoleId = '222222222222222222';
  const extraRoleId = '333333333333333333';
  const goneRoleId = '555555555555555555';
  const recreatedRoleId = '444444444444444444';
  const guildId = '999999999999999999';
  const cachedMemberId = '100000000000000004';
  const uncachedMemberId = '100000000000000005';
  const unknownRoleId = '888888888888888888';
  const makeRole = (id, name, position, bits = 0n) => ({
    id,
    name,
    position,
    managed: false,
    color: 0,
    hoist: false,
    mentionable: false,
    permissions: { bitfield: bits },
    edit: async () => {},
  });
  const adminRole = makeRole(adminId, 'Admins', 10, PF.Administrator);
  const existingRole = makeRole(existingRoleId, 'Existing', 5, 0n);
  const extraRole = makeRole(extraRoleId, 'Extra', 1, 0n);
  const createdRoles = [];
  const createdChannels = [];

  function makeManager(initial = []) {
    const cache = new Collection();
    const calls = { set: [], edit: [], delete: [] };
    const toEntry = (o) => ({
      id: String(o.id),
      type: Number(o.type) || 0,
      allow: { bitfield: BigInt(o.allow ?? 0) },
      deny: { bitfield: BigInt(o.deny ?? 0) },
    });
    const manager = {
      cache,
      async set(list) {
        calls.set.push(
          list.map((o) => ({
            id: String(o.id),
            type: Number(o.type) || 0,
            allow: BigInt(o.allow),
            deny: BigInt(o.deny),
          })),
        );
        cache.clear();
        for (const o of list) cache.set(String(o.id), toEntry(o));
      },
      async edit(id, opts) {
        calls.edit.push({ id: String(id), opts });
      },
      async delete(id) {
        calls.delete.push(String(id));
        cache.delete(String(id));
      },
    };
    for (const o of initial) cache.set(String(o.id), toEntry(o));
    return { manager, cache, calls };
  }

  // Capture: overwrites are serialized as strings and JSON-safe.
  const capManager = makeManager([
    { id: guildId, type: 0, allow: PF.ViewChannel, deny: PF.SendMessages },
    { id: existingRoleId, type: 0, allow: 0n, deny: PF.ViewChannel },
    { id: cachedMemberId, type: 1, allow: PF.Connect, deny: 0n },
  ]);
  const capGuild = {
    id: guildId,
    roles: { cache: new Map([[existingRole.id, existingRole]]) },
    channels: {
      cache: new Map([
        [
          '666666666666666666',
          {
            id: '666666666666666666',
            name: 'general2',
            type: 0,
            parentId: null,
            position: 0,
            topic: null,
            nsfw: false,
            permissionOverwrites: capManager.manager,
          },
        ],
      ]),
    },
  };
  const cap = backup.capture(capGuild);
  eq(cap.channels[0].overwrites, [
    { id: guildId, type: 0, allow: PF.ViewChannel.toString(), deny: PF.SendMessages.toString() },
    { id: existingRoleId, type: 0, allow: '0', deny: PF.ViewChannel.toString() },
    { id: cachedMemberId, type: 1, allow: PF.Connect.toString(), deny: '0' },
  ]);
  assert(JSON.stringify(cap), 'snapshot with overwrites is JSON-safe');

  // Restore: existing channel has an uncached member overwrite that must be preserved.
  const existingOverwrites = makeManager([{ id: uncachedMemberId, type: 1, allow: PF.ViewChannel, deny: 0n }]);
  const existingChannel = {
    id: '666666666666666666',
    name: 'general2',
    type: 0,
    parentId: null,
    topic: null,
    nsfw: false,
    permissionOverwrites: existingOverwrites.manager,
    edit: async () => {},
    setParent: async () => {},
  };
  const recreatedManagers = [];
  const guild = {
    id: guildId,
    roles: {
      cache: new Map([
        [adminRole.id, adminRole],
        [existingRole.id, existingRole],
        [extraRole.id, extraRole],
      ]),
      create: async (opts) => {
        const r = makeRole(recreatedRoleId, opts.name, opts.position ?? 3);
        createdRoles.push(opts);
        guild.roles.cache.set(r.id, r);
        return r;
      },
    },
    channels: {
      cache: new Map([[existingChannel.id, existingChannel]]),
      create: async (opts) => {
        const mgr = makeManager();
        recreatedManagers.push(mgr);
        const ch = {
          id: `77777777777777776${createdChannels.length}`,
          name: opts.name,
          type: opts.type,
          parentId: opts.parent || null,
          permissionOverwrites: mgr.manager,
          guild,
        };
        createdChannels.push(ch);
        return ch;
      },
    },
    members: { cache: new Map([[cachedMemberId, { id: cachedMemberId }]]) },
  };
  existingChannel.guild = guild;

  const snap = {
    takenAt: 1,
    guildId,
    roles: [
      {
        id: adminId,
        name: 'Admins',
        color: 0,
        hoist: false,
        mentionable: false,
        managed: false,
        permissions: PF.Administrator.toString(),
        position: 10,
      },
      {
        id: existingRoleId,
        name: 'Existing',
        color: 0,
        hoist: false,
        mentionable: false,
        managed: false,
        permissions: '0',
        position: 5,
      },
      {
        id: goneRoleId,
        name: 'Gone',
        color: 0,
        hoist: false,
        mentionable: false,
        managed: false,
        permissions: '0',
        position: 3,
      },
    ],
    channels: [
      {
        id: existingChannel.id,
        name: 'general2',
        type: 0,
        parentId: null,
        position: 0,
        topic: null,
        nsfw: false,
        overwrites: [
          { id: guildId, type: 0, allow: (PF.ViewChannel | PF.Connect).toString(), deny: PF.SendMessages.toString() },
          {
            id: existingRoleId,
            type: 0,
            allow: (
              PF.SendMessages |
              PF.Administrator |
              PF.ManageRoles |
              PF.KickMembers |
              PF.BanMembers |
              PF.ManageGuild
            ).toString(),
            deny: PF.ViewChannel.toString(),
          },
          { id: goneRoleId, type: 0, allow: PF.ViewChannel.toString(), deny: '0' },
          { id: cachedMemberId, type: 1, allow: '0', deny: PF.ViewChannel.toString() },
          { id: unknownRoleId, type: 0, allow: PF.ViewChannel.toString(), deny: '0' },
        ],
      },
      {
        id: '667777777777777777',
        name: 'new-room',
        type: 0,
        parentId: null,
        position: 1,
        topic: null,
        nsfw: false,
        overwrites: [
          { id: existingRoleId, type: 0, allow: PF.ViewChannel.toString(), deny: '0' },
          { id: unknownRoleId, type: 0, allow: PF.ViewChannel.toString(), deny: '0' },
        ],
      },
    ],
  };
  const r = await backup.restore(app, guild, snap);
  eq(r.roles.recreated, 1, 'missing role recreated');
  eq(r.channels.overwrites, 2, 'both existing and recreated channels synced overwrites');
  const setCall = existingOverwrites.calls.set.at(-1);
  assert(setCall, 'existing channel overwrites applied through permissionOverwrites.set');
  const byId = new Map(setCall.map((o) => [o.id, o]));
  assert(byId.has(guildId), '@everyone overwrite restored');
  assert(byId.has(existingRoleId), 'known role overwrite restored');
  assert(byId.has(recreatedRoleId) && !byId.has(goneRoleId), 'recreated role id mapped; old snapshot id skipped');
  assert(byId.has(cachedMemberId), 'cached member overwrite restored');
  assert(!byId.has(unknownRoleId), 'unknown role target skipped');
  assert(byId.get(uncachedMemberId)?.allow === PF.ViewChannel, 'uncached member current overwrite preserved');
  for (const o of setCall)
    assert((o.allow & backup.DANGEROUS_OVERWRITE_BITS) === 0n, `dangerous allow bits stripped for ${o.id}`);
  for (const o of setCall)
    assert((o.deny & backup.DANGEROUS_OVERWRITE_BITS) === 0n, `dangerous deny bits stripped for ${o.id}`);
  assert((byId.get(existingRoleId).allow & PF.SendMessages) === PF.SendMessages, 'safe allow bit kept');
  assert((byId.get(guildId).allow & PF.Connect) === PF.Connect, 'safe allow bit kept for @everyone');
  assert((byId.get(existingRoleId).deny & PF.ViewChannel) === PF.ViewChannel, 'safe deny bit kept');
  eq(recreatedManagers.length, 1, 'one channel recreated');
  const newSet = recreatedManagers[0].calls.set.at(-1);
  assert(
    newSet && newSet.some((o) => o.id === existingRoleId) && newSet.every((o) => o.id !== unknownRoleId),
    'recreated channel gets sanitized overwrites',
  );

  // Legacy snapshots without overwrite data never touch channel permissions.
  existingOverwrites.calls.set.length = 0;
  existingOverwrites.calls.edit.length = 0;
  existingOverwrites.calls.delete.length = 0;
  await backup.restoreChannels(app, guild, { channels: [{ ...snap.channels[0], overwrites: undefined }] }, new Map());
  eq(
    existingOverwrites.calls.set.length + existingOverwrites.calls.edit.length + existingOverwrites.calls.delete.length,
    0,
    'legacy snapshot skips overwrites',
  );

  // Fallback when permissionOverwrites.set is unavailable: per-overwrite edit/delete.
  const fallbackCache = new Collection();
  fallbackCache.set(guildId, { id: guildId, type: 0, allow: { bitfield: PF.SendMessages }, deny: { bitfield: 0n } });
  const fallbackCalls = { edit: [], delete: [] };
  const fallbackChannel = {
    id: '661111111111111111',
    name: 'fallback',
    type: 0,
    parentId: null,
    topic: null,
    nsfw: false,
    permissionOverwrites: {
      cache: fallbackCache,
      async edit(id, opts) {
        fallbackCalls.edit.push({ id, opts });
      },
      async delete(id) {
        fallbackCalls.delete.push(id);
      },
    },
  };
  const fallbackGuild = {
    ...guild,
    channels: { cache: new Map([[fallbackChannel.id, fallbackChannel]]), create: guild.channels.create },
  };
  await backup.restoreChannels(
    app,
    fallbackGuild,
    {
      channels: [
        {
          id: fallbackChannel.id,
          name: 'fallback',
          type: 0,
          parentId: null,
          position: 0,
          topic: null,
          nsfw: false,
          overwrites: [
            { id: existingRoleId, type: 0, allow: (PF.ViewChannel | PF.Administrator).toString(), deny: '0' },
          ],
        },
      ],
    },
    new Map(),
  );
  const editCall = fallbackCalls.edit.find((e) => e.id === existingRoleId);
  assert(editCall, 'fallback uses per-overwrite edit');
  assert(
    (BigInt(editCall.opts.allow) & PF.Administrator) === 0n &&
      (BigInt(editCall.opts.allow) & PF.ViewChannel) === PF.ViewChannel,
    'fallback edit strips dangerous bits',
  );
  assert(fallbackCalls.delete.includes(guildId), 'fallback deletes stale overwrites');
  store.flush();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('start.js updater hardening: commit pin, strict folder match, zip integrity and bounded body', async () => {
  const start = require('../start');
  const root = tmp();
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'index.js'), 'module.exports = "old";\n');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"x"}\n');
  const goodZip = storedZip([
    ['Goaz-main/index.js', 'module.exports = "branch";\n'],
    ['Goaz-main/package.json', '{"name":"x"}\n'],
  ]);
  let fetchCount = 0;
  const fetchZip = (zip) => async () => {
    fetchCount += 1;
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength),
    };
  };

  // Malformed commit pin is rejected before any network request.
  let err = null;
  try {
    await start.selfUpdate({
      root,
      env: { GLORY_AUTO_UPDATE: '1', GLORY_UPDATE_COMMIT: 'not-hex!' },
      fetchImpl: fetchZip(goodZip),
    });
  } catch (e) {
    err = e;
  }
  assert(err && /7-40 character hex/.test(err.message), `malformed commit error: ${err?.message}`);
  eq(fetchCount, 0, 'no download for malformed commit pin');

  // A branch archive does not match a pinned commit.
  err = null;
  try {
    await start.selfUpdate({
      root,
      env: { GLORY_AUTO_UPDATE: '1', GLORY_UPDATE_COMMIT: 'abcdef1' },
      fetchImpl: fetchZip(goodZip),
    });
  } catch (e) {
    err = e;
  }
  assert(err && /does not match pinned commit/.test(err.message), `pinned mismatch error: ${err?.message}`);
  eq(fetchCount, 1, 'archive downloaded once');
  eq(
    fs.readFileSync(path.join(root, 'index.js'), 'utf8'),
    'module.exports = "old";\n',
    'files untouched on pin mismatch',
  );

  // Short pin matches GitHub's full hash folder and applies the update.
  const full = 'abcdef1234567890abcdef1234567890abcdef12';
  const pinnedZip = storedZip([
    [`Goaz-${full}/index.js`, 'module.exports = "pinned";\n'],
    [`Goaz-${full}/package.json`, '{"name":"x"}\n'],
  ]);
  const ok = await start.selfUpdate({
    root,
    env: { GLORY_AUTO_UPDATE: '1', GLORY_UPDATE_COMMIT: 'abcdef1' },
    fetchImpl: fetchZip(pinnedZip),
  });
  eq(ok.written, 1, 'matching pinned archive applied');
  eq(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), 'module.exports = "pinned";\n');
  start.clearPendingBoot(root);
  assert(!fs.existsSync(path.join(root, 'data', '.update-rollback')), 'rollback copy removed after successful boot');

  // Mixed top-level folders make commit pinning untrustworthy.
  const mixedZip = storedZip([
    [`Goaz-${full}/index.js`, 'module.exports = "evil";\n'],
    [`Evil-${full}/package.json`, '{"name":"x"}\n'],
  ]);
  err = null;
  try {
    await start.selfUpdate({
      root,
      env: { GLORY_AUTO_UPDATE: '1', GLORY_UPDATE_COMMIT: 'abcdef1' },
      fetchImpl: fetchZip(mixedZip),
    });
  } catch (e) {
    err = e;
  }
  assert(err && /does not match pinned commit/.test(err.message), 'mixed top folders rejected');
  eq(
    fs.readFileSync(path.join(root, 'index.js'), 'utf8'),
    'module.exports = "pinned";\n',
    'files untouched on mixed archive',
  );

  // Malformed central directory signature throws instead of silently returning partial entries.
  const zip = storedZip([
    ['Goaz-main/index.js', 'a'],
    ['Goaz-main/package.json', '{}'],
  ]);
  const cdOffset = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert(cdOffset > 0, 'central directory found in fixture');
  const badSig = Buffer.from(zip);
  badSig[cdOffset] = 0x00;
  let threw = false;
  try {
    start.parseZip(badSig);
  } catch (e) {
    threw = /central directory/.test(e.message);
  }
  assert(threw, 'bad central directory signature rejected');

  // Encrypted entries are rejected.
  const encrypted = Buffer.from(zip);
  encrypted.writeUInt16LE(1, cdOffset + 8);
  threw = false;
  try {
    start.parseZip(encrypted);
  } catch (e) {
    threw = /encrypted/.test(e.message);
  }
  assert(threw, 'encrypted zip entry rejected');

  // Duplicate entry names (case-insensitive) are rejected.
  const duplicate = storedZip([
    ['Goaz-main/index.js', 'a'],
    ['Goaz-main/INDEX.js', 'b'],
  ]);
  threw = false;
  try {
    start.parseZip(duplicate);
  } catch (e) {
    threw = /duplicate/.test(e.message);
  }
  assert(threw, 'duplicate zip entries rejected');

  // Bounded body reader stops oversized streams and cancels the reader.
  let cancelled = false;
  const chunkList = [Buffer.from('12345'), Buffer.from('67890'), Buffer.from('x')];
  const streamRes = {
    headers: { get: () => null },
    body: {
      getReader() {
        let i = 0;
        return {
          async read() {
            if (i < chunkList.length) return { done: false, value: new Uint8Array(chunkList[i++]) };
            return { done: true, value: undefined };
          },
          async cancel() {
            cancelled = true;
          },
          releaseLock() {},
        };
      },
    },
  };
  let bigErr = null;
  try {
    await start.readResponseLimited(streamRes, 8);
  } catch (e) {
    bigErr = e;
  }
  assert(bigErr && /too large/.test(bigErr.message), 'oversized stream rejected');
  assert(cancelled, 'oversized stream reader cancelled');

  // Declared oversized content-length is rejected before reading the body.
  let readBody = false;
  let declaredErr = null;
  try {
    await start.readResponseLimited(
      {
        headers: { get: (k) => (k === 'content-length' ? '999999999' : null) },
        arrayBuffer: async () => {
          readBody = true;
          return new ArrayBuffer(0);
        },
      },
      10,
    );
  } catch (e) {
    declaredErr = e;
  }
  assert(declaredErr && /too large/.test(declaredErr.message), 'declared oversized body rejected');
  eq(readBody, false, 'body not read when content-length is too large');

  // Stream within the limit is concatenated intact.
  chunkList.length = 2;
  const small = await start.readResponseLimited(
    {
      headers: { get: () => null },
      body: {
        getReader() {
          let i = 0;
          return {
            async read() {
              if (i < 2) return { done: false, value: new Uint8Array(chunkList[i++]) };
              return { done: true, value: undefined };
            },
            async cancel() {},
            releaseLock() {},
          };
        },
      },
    },
    10,
  );
  eq(small.toString(), '1234567890', 'stream chunks concatenated');
  fs.rmSync(root, { recursive: true, force: true });
});

test('start.js updater hardening: invalid JSON rejected in staging and rollback removes created files', () => {
  const start = require('../start');
  const root = tmp();
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'index.js'), 'module.exports = "old";\n');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"x"}\n');
  const mk = (files) => files.map(([name, content]) => ({ name: `Goaz-main/${name}`, data: Buffer.from(content) }));
  const quiet = { root, log: () => {} };

  let threw = false;
  try {
    start.applyUpdate(
      mk([
        ['index.js', 'module.exports = "new";\n'],
        ['package.json', '{"name":"x"}\n'],
        ['src/data.json', '{broken'],
      ]),
      quiet,
    );
  } catch (e) {
    threw = /invalid JSON in src\/data\.json/.test(e.message);
  }
  assert(threw, 'invalid non-root JSON rejected during staging validation');
  eq(
    fs.readFileSync(path.join(root, 'index.js'), 'utf8'),
    'module.exports = "old";\n',
    'live tree untouched after JSON failure',
  );

  const res = start.applyUpdate(
    mk([
      ['index.js', 'module.exports = "new";\n'],
      ['package.json', '{"name":"x"}\n'],
      ['src/newfile.js', 'module.exports = 42;\n'],
    ]),
    quiet,
  );
  eq(res.written, 2, 'changed index and new file written');
  const rollbackManifest = JSON.parse(
    fs.readFileSync(path.join(root, 'data', '.update-rollback', 'manifest.json'), 'utf8'),
  );
  assert(rollbackManifest.files.includes('index.js'), 'replaced file backup recorded');
  assert(rollbackManifest.created.includes('src/newfile.js'), 'created file recorded in rollback manifest');
  start.markPendingBoot(root, { repo: 'fahodamoh-stack/Goaz', commit: 'abcdef123456' });
  const rb = start.rollbackPendingBoot(root, () => {});
  assert(rb.rolledBack, 'rollback ran');
  eq(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), 'module.exports = "old";\n', 'replaced file restored');
  assert(!fs.existsSync(path.join(root, 'src', 'newfile.js')), 'newly created file removed on rollback');
  assert(!fs.existsSync(path.join(root, 'data', '.update-rollback')), 'rollback copy removed after rollback');
  fs.rmSync(root, { recursive: true, force: true });
});

run('unit tests');
