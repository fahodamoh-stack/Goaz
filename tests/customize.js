'use strict';

// /customize: one surface for every text, panel name and emoji the bot shows.
// Covers the engine, the slash command, and the places the text actually lands
// (welcome, tickets, levels, shop, music, moderation DMs).
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld, GUILD_ID } = require('./helpers/mocks');
const { Store } = require('../src/database/store');
const { Customize, KEYS, tokensIn, fillTokens } = require('../src/systems/customize');
const slash = require('../src/slash');
const { sendWelcome } = require('../src/welcome/welcome');
const { sendModerationDm } = require('../src/moderation/dmEmbeds');
const { buildPanel } = require('../src/musicbot/music/panel');

const GID = GUILD_ID;

function fresh() {
  const w = createWorld();
  w.app._guildId = GID;
  return w;
}

// A guild emoji the mock server owns (the bot can then be told to use it).
function addGuildEmoji(world, id, name, animated = false) {
  const emoji = { id, name, animated, toString: () => `<${animated ? 'a' : ''}:${name}:${id}>` };
  world.guild.emojis.cache.set(id, emoji);
  return emoji;
}

// ---- engine ---------------------------------------------------------------

test('customize: every key has a built-in text, English and Arabic, and known tokens', () => {
  assert(KEYS.length >= 30, `expected a real surface, got ${KEYS.length} keys`);
  const seen = new Set();
  for (const def of KEYS) {
    assert(!seen.has(def.id), `duplicate key ${def.id}`);
    seen.add(def.id);
    assert(def.builtin && def.en && def.ar, `${def.id} needs builtin/en/ar`);
    for (const text of [def.builtin, def.en, def.ar]) {
      for (const token of tokensIn(text)) {
        assert(def.tokens.includes(token), `${def.id} uses {${token}} which it does not declare`);
      }
    }
    assert(String(def.ar).length <= def.max, `${def.id}: Arabic default is over its own limit`);
  }
});

test('customize: nothing changes until an admin sets it (auto language = shipped text)', () => {
  const w = fresh();
  const c = w.app.customize;
  eq(c.language(GID), 'auto');
  for (const def of KEYS) eq(c.get(GID, def.id), def.builtin, `${def.id} keeps its shipped text`);
  eq(c.overrides(GID).length, 0);
  w.cleanup();
});

test('customize: set, render tokens, persist across a restart', () => {
  const w = fresh();
  const c = w.app.customize;
  const res = c.set(GID, 'welcome.message', 'يا هلا {user} في {server}');
  assert(res.ok, res.error);
  eq(c.get(GID, 'welcome.message'), 'يا هلا {user} في {server}');
  eq(c.render(GID, 'welcome.message', { user: '@fahd', server: 'GLORY' }), 'يا هلا @fahd في GLORY');
  // A token with no value stays visible instead of vanishing.
  eq(fillTokens('a {user} b {nope}', { user: 'x' }), 'a x b {nope}');

  w.store.flush();
  const reopened = new Store(w.dbPath, { debounceMs: 1 });
  const c2 = new Customize({ store: reopened, config: w.config, guildId: GID });
  eq(c2.get(GID, 'welcome.message'), 'يا هلا {user} في {server}', 'override survives a restart');
  reopened.close();
  w.cleanup();
});

test('customize: refuses empty text, an undeclared token, and text over the limit', () => {
  const w = fresh();
  const c = w.app.customize;
  eq(c.set(GID, 'welcome.message', '   ').ok, false, 'empty is refused');
  const bad = c.set(GID, 'welcome.message', 'hi {level}');
  eq(bad.ok, false);
  assert(bad.error.includes('{level}'), 'the error names the token');
  eq(c.set(GID, 'shop.button', 'x'.repeat(200)).ok, false, 'over the per-key limit');
  eq(c.set(GID, 'welcome.nope', 'x').ok, false, 'unknown key');
  eq(c.isOverridden(GID, 'welcome.message'), false, 'nothing was stored');
  w.cleanup();
});

test('customize: language switches the default text, overrides still win', () => {
  const w = fresh();
  const c = w.app.customize;
  eq(c.setLanguage(GID, 'ar').ok, true);
  eq(c.language(GID), 'ar');
  eq(c.get(GID, 'tickets.panelTitle'), 'التذاكر');
  eq(c.get(GID, 'welcome.message'), 'أهلاً {user} {emoji}');
  c.set(GID, 'tickets.panelTitle', 'تذاكر السيرفر');
  eq(c.get(GID, 'tickets.panelTitle'), 'تذاكر السيرفر', 'an override beats the language default');
  eq(c.setLanguage(GID, 'klingon').ok, false, 'unknown language refused');
  c.setLanguage(GID, 'en');
  eq(c.get(GID, 'tickets.panelTitle'), 'تذاكر السيرفر');
  eq(c.get(GID, 'welcome.message'), 'Welcome {user} {emoji}');
  w.cleanup();
});

test('customize: reset one key, one area, then everything', () => {
  const w = fresh();
  const c = w.app.customize;
  c.set(GID, 'welcome.message', 'A');
  c.set(GID, 'welcome.heading', 'B');
  c.set(GID, 'shop.button', 'C');
  eq(c.overrides(GID).length, 3);

  eq(c.reset(GID, { id: 'welcome.message' }).removed, 1);
  eq(c.isOverridden(GID, 'welcome.message'), false);
  eq(c.isOverridden(GID, 'welcome.heading'), true);

  eq(c.reset(GID, { area: 'welcome' }).removed, 1);
  eq(c.overrides(GID).length, 1);

  eq(c.reset(GID, {}).removed, 1);
  eq(c.overrides(GID).length, 0);
  eq(c.reset(GID, { area: 'nope' }).ok, false, 'unknown area refused');
  w.cleanup();
});

test('customize: a server emoji can replace a bot emoji, and a deleted one falls back', async () => {
  const w = fresh();
  const c = w.app.customize;
  addGuildEmoji(w, '710000000000000001', 'serverCoin');
  const set = await c.setEmoji(GID, 'coins', '<:serverCoin:710000000000000001>', w.guild);
  assert(set.ok, set.error);
  eq(set.value, '<:serverCoin:710000000000000001>');
  eq(await c.emoji(GID, 'coins', w.guild), '<:serverCoin:710000000000000001>');

  // Unicode is accepted as-is.
  eq((await c.setEmoji(GID, 'check', '✅', w.guild)).ok, true);
  eq(await c.emoji(GID, 'check', w.guild), '✅');

  // An emoji that is not in the server is refused.
  const foreign = await c.setEmoji(GID, 'coins', '<:nope:719999999999999999>', w.guild);
  eq(foreign.ok, false);
  assert(foreign.error.includes('not in this server'), foreign.error);

  // Deleted from the server since: the bot's own emoji comes back, never a raw id.
  w.guild.emojis.cache.delete('710000000000000001');
  const afterDelete = await c.emoji(GID, 'coins', w.guild);
  assert(!afterDelete.includes('710000000000000001'), 'a deleted override is not printed as an id');
  w.cleanup();
});

test('customize: emoji keys cover the bot set and the embed variants', () => {
  const w = fresh();
  const keys = w.app.customize.emojiKeys();
  assert(keys.includes('coins'), 'configured emoji key');
  assert(keys.includes('warning'), 'embed variant');
  eq(new Set(keys).size, keys.length, 'no duplicates');
  w.cleanup();
});

// ---- slash command --------------------------------------------------------

function chat(sub, options = {}, member) {
  return { commandName: 'customize', options: { sub, ...options }, member };
}

test('slash: a non-admin cannot customise, an admin can', async () => {
  const w = fresh();
  const denied = w.interaction('chat', chat('set', { area: 'shop', key: 'shop.button', value: 'X' }, w.user));
  await slash.handleSlash(w.app, denied);
  assert(String(denied.last().content).includes('permission'), 'regular member is refused');
  eq(w.app.customize.isOverridden(GID, 'shop.button'), false);

  const allowed = w.interaction('chat', chat('set', { area: 'shop', key: 'shop.button', value: 'المتجر' }, w.admin));
  await slash.handleSlash(w.app, allowed);
  eq(w.app.customize.get(GID, 'shop.button'), 'المتجر');
  assert(allowed.last().embeds, 'the admin gets a confirmation card');
  w.cleanup();
});

test('slash: set refuses a key from another area, an unknown key, and a bad token', async () => {
  const w = fresh();
  const wrongArea = w.interaction('chat', chat('set', { area: 'shop', key: 'welcome.message', value: 'x' }, w.admin));
  await slash.handleSlash(w.app, wrongArea);
  assert(String(wrongArea.last().content).includes('welcome'), 'area mismatch is explained');

  const unknown = w.interaction('chat', chat('set', { area: 'shop', key: 'shop.nope', value: 'x' }, w.admin));
  await slash.handleSlash(w.app, unknown);
  assert(String(unknown.last().content).includes('shop.nope'));

  const badToken = w.interaction(
    'chat',
    chat('set', { area: 'welcome', key: 'welcome.message', value: 'a {price}' }, w.admin),
  );
  await slash.handleSlash(w.app, badToken);
  assert(
    JSON.stringify(badToken.last().embeds?.[0]?.data || badToken.last()).includes('{price}'),
    'token error is shown',
  );
  eq(w.app.customize.overrides(GID).length, 0);
  w.cleanup();
});

test('slash: view lists a whole area and marks what was changed', async () => {
  const w = fresh();
  w.app.customize.set(GID, 'welcome.message', 'يا هلا {user}');
  const i = w.interaction('chat', chat('view', { area: 'welcome' }, w.admin));
  await slash.handleSlash(w.app, i);
  const description = i.last().embeds[0].data.description;
  assert(description.includes('welcome.message'), 'key is listed');
  assert(description.includes('يا هلا'), 'current value is shown');
  assert(description.includes('welcome.roleButton'), 'every key of the area is listed');

  const summary = w.interaction('chat', chat('view', {}, w.admin));
  await slash.handleSlash(w.app, summary);
  assert(summary.last().embeds[0].data.description.includes('Welcome'), 'summary lists the areas');
  w.cleanup();
});

test('slash: reset asks for a click before wiping everything', async () => {
  const w = fresh();
  w.app.customize.set(GID, 'shop.button', 'X');
  w.app.customize.setLanguage(GID, 'ar');
  const ask = w.interaction('chat', chat('reset', {}, w.admin));
  await slash.handleSlash(w.app, ask);
  const row = ask.last().components[0];
  assert(row, 'a confirm button row is sent');
  const id = row.components[0].data.custom_id;
  assert(id.startsWith('confirm:customize-reset:yes:'), id);
  eq(w.app.customize.isOverridden(GID, 'shop.button'), true, 'nothing was reset before confirming');

  const press = w.interaction('button', { customId: id, member: w.admin });
  await slash.handleAdminConfirm(w.app, press);
  eq(w.app.customize.overrides(GID).length, 0);
  eq(w.app.customize.language(GID), 'auto');
  w.cleanup();
});

test('slash: another member cannot press someone else’s reset button', async () => {
  const w = fresh();
  w.app.customize.set(GID, 'shop.button', 'X');
  const press = w.interaction('button', { customId: `confirm:customize-reset:yes:${w.admin.id}`, member: w.user });
  await slash.handleAdminConfirm(w.app, press);
  eq(w.app.customize.isOverridden(GID, 'shop.button'), true, 'a stranger’s click does nothing');
  w.cleanup();
});

test('slash: autocomplete offers the keys of the chosen area only', async () => {
  const w = fresh();
  const respond = [];
  const i = {
    commandName: 'customize',
    options: {
      getFocused: () => ({ name: 'key', value: 'tickets.' }),
      getSubcommand: () => 'set',
      getString: () => 'tickets',
    },
    async respond(list) {
      respond.push(...list);
    },
  };
  await slash.handleAutocomplete(w.app, i);
  assert(respond.length > 0, 'suggestions are returned');
  assert(
    respond.every((c) => c.value.startsWith('tickets.')),
    `only ticket keys: ${respond.map((c) => c.value).join(',')}`,
  );

  const emojiRespond = [];
  const j = {
    commandName: 'customize',
    options: {
      getFocused: () => ({ name: 'key', value: 'co' }),
      getSubcommand: () => 'emoji',
      getString: () => null,
    },
    async respond(list) {
      emojiRespond.push(...list);
    },
  };
  await slash.handleAutocomplete(w.app, j);
  assert(
    emojiRespond.some((c) => c.value === 'coins'),
    'emoji keys are offered',
  );
  w.cleanup();
});

test('slash: /commands lists prefix commands, slash commands and music', async () => {
  const w = fresh();
  w.app.slashHandlers = slash.handlers;
  const i = w.interaction('chat', { commandName: 'commands', options: {}, member: w.user });
  await slash.handleSlash(w.app, i);
  const fields = i.last().embeds[0].data.fields;
  const all = fields.map((f) => f.value).join('\n');
  assert(all.includes('.help'), 'prefix commands are listed');
  assert(all.includes('/customize'), 'slash commands are listed');
  assert(all.includes('/play'), 'music commands are listed');
  w.cleanup();
});

// ---- the text actually lands where the bot shows it -----------------------

test('wiring: the welcome card and chat line use the custom text', async () => {
  const w = fresh();
  await w.loadEmojis();
  w.app.customize.set(GID, 'welcome.message', 'يا هلا {user} في {server}');
  w.app.customize.set(GID, 'welcome.greeting', '## نورت {user}');
  w.app.customize.set(GID, 'welcome.roleButton', 'خد رولك');
  const res = await sendWelcome(w.app, w.user, { force: true });
  assert(!res.skipped, 'welcome sent');
  const bodies = JSON.stringify(w.sent.map((s) => s.payload));
  assert(bodies.includes('يا هلا'), 'the chat line carries the custom text');
  assert(bodies.includes('نورت'), 'the card greeting carries the custom text');
  assert(bodies.includes('خد رولك'), 'the button label is customisable');
  w.cleanup();
});

test('wiring: the ticket panel title, text and option labels are customisable', async () => {
  const w = fresh();
  await w.loadEmojis();
  w.app.customize.set(GID, 'tickets.panelTitle', 'تذاكر السيرفر');
  w.app.customize.set(GID, 'tickets.panelText', 'اختار من تحت');
  w.app.customize.set(GID, 'tickets.label.support', 'مساعدة عامة');
  const payload = await w.app.tickets.panelPayload(w.guild);
  eq(payload.embeds[0].data.title, 'تذاكر السيرفر');
  eq(payload.embeds[0].data.description, 'اختار من تحت');
  // Every ticket type is its own button now, so the labels come off the row.
  const buttons = payload.components[0].components.map((c) => c.toJSON());
  const labels = buttons.map((b) => b.label);
  assert(labels.includes('مساعدة عامة'), `support label comes from /customize: ${labels.join(',')}`);
  w.cleanup();
});

test('wiring: the shop panel title and button follow the custom name', async () => {
  const w = fresh();
  w.app.customize.set(GID, 'shop.panelTitle', 'متجر Glory');
  w.app.customize.set(GID, 'shop.button', 'افتح المتجر');
  const payload = await w.app.shop.panelPayload(w.guild);
  const panelJson = JSON.stringify(payload.components.map((c) => c.toJSON()));
  assert(panelJson.includes('## متجر Glory'), 'the custom title is used');
  assert(panelJson.includes('"label":"افتح المتجر"'), 'the custom button label is used');
  w.cleanup();
});

test('wiring: the level-up card heading and subtitle use the custom text', async () => {
  const w = fresh();
  w.app.customize.set(GID, 'levels.heading', 'لفل أب يا {user_name}!');
  w.app.customize.set(GID, 'levels.subtitle', '{user} بقى لفل **{level}**');
  const payload = await w.app.levelUp.buildCard({
    guild: w.guild,
    member: w.user,
    level: 12,
    result: { rewards: {}, coins: 0 },
  });
  const json = JSON.stringify(payload);
  assert(json.includes('لفل أب يا RegularUser!'), 'heading rendered with the member name');
  assert(json.includes('بقى لفل'), 'subtitle rendered');
  w.cleanup();
});

test('wiring: the moderation DM uses the custom title and text', async () => {
  const w = fresh();
  w.app.customize.set(GID, 'moderation.warnTitle', 'إنذار');
  w.app.customize.set(GID, 'moderation.warnText', 'خدت إنذار في **{server}** بسبب: {reason}');
  const ok = await sendModerationDm(w.app, { guild: w.guild, member: w.user, kind: 'warn', reason: 'سبام', total: 2 });
  eq(ok, true, 'DM sent');
  const dm = w.sent.find((s) => String(s.channelId).startsWith('dm:'));
  const embed = dm.payload.embeds[0];
  eq(embed.data.title, 'إنذار');
  assert(embed.data.description.includes('بسبب: سبام'), embed.data.description);
  assert(embed.data.description.includes('Glory'), 'server name filled in');
  w.cleanup();
});

test('wiring: the music panel title and footer are customisable', () => {
  const config = { embedColor: '#2b2d31', panel: { title: 'Music Panel', footer: 'Glory', showProgressBar: true } };
  const plain = JSON.stringify(buildPanel({ status: 'idle', queue: [], queueSize: 0, volume: 70 }, config));
  assert(plain.includes('Music Panel'), 'default title');
  const custom = JSON.stringify(
    buildPanel({ status: 'idle', queue: [], queueSize: 0, volume: 70 }, config, {
      title: 'لوحة الموسيقى',
      footer: 'Glory Music',
    }),
  );
  assert(custom.includes('لوحة الموسيقى'), 'custom title is used');
  assert(custom.includes('Glory Music'), 'custom footer is used');
});

test('wiring: a custom emoji reaches the bot emoji it replaced', async () => {
  const w = fresh();
  await w.loadEmojis();
  addGuildEmoji(w, '710000000000000002', 'serverCoin');
  await w.app.customize.setEmoji(GID, 'coins', '<:serverCoin:710000000000000002>', w.guild);
  eq(await w.app.customize.emoji(GID, 'coins', w.guild), '<:serverCoin:710000000000000002>');
  // The level-up card prints the coins emoji through the same resolver.
  const lines = await w.app.levelUp.buildRewardLines({ guild: w.guild, result: { rewards: {}, coins: 25 } });
  assert(lines.join(' ').includes('serverCoin'), lines.join(' '));
  w.cleanup();
});

test('customize: two servers keep separate names', () => {
  const w = fresh();
  const c = w.app.customize;
  c.set('800000000000000001', 'shop.panelTitle', 'Server A shop');
  c.set('800000000000000002', 'shop.panelTitle', 'Server B shop');
  eq(c.get('800000000000000001', 'shop.panelTitle'), 'Server A shop');
  eq(c.get('800000000000000002', 'shop.panelTitle'), 'Server B shop');
  eq(c.get('800000000000000003', 'shop.panelTitle'), 'Shop', 'a third server keeps the default');
  w.cleanup();
});

run('customize');
