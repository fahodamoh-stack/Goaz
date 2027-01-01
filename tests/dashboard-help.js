'use strict';

// Superusers, the settings dashboard (gates, live writes, persistence) and the
// server identity card.
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld, ROOT } = require('./helpers/mocks');
const { Store } = require('../src/database/store');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/utils/config');
const { isAdmin, isOwner, isSuperuser, canModerate, isSuperuserOrOwner } = require('../src/utils/permissions');
const { sendLog } = require('../src/logs/logger');
const { serPayload, handleSerInteraction, AVATAR_NOTE } = require('../src/systems/serverCard');

const SUPER_ONE = '1093503191951347783';
const SUPER_TWO = '1551340851047702528';

test('superusers: both ids pass every gate and cannot be moderated', async () => {
  const w = createWorld();
  const one = w.makeMember(SUPER_ONE, { name: 'Owner', perms: [] });
  const two = w.makeMember(SUPER_TWO, { name: 'Second', perms: [] });
  eq(w.config.superusers, [SUPER_ONE, SUPER_TWO]);
  assert(isSuperuser(w.app, one) && isSuperuser(w.app, two), 'both ids are superusers');
  assert(isAdmin(one, w.app) && isAdmin(two, w.app), 'both ids pass the admin gate');
  assert(isOwner(one, w.app) && isOwner(two, w.app), 'both ids pass the owner gate');
  assert(isSuperuserOrOwner(w.app, two), 'dashboard gate');
  assert(!isAdmin(w.user, w.app), 'a plain member is still not admin');

  const blocked = canModerate(w.mod, two, w.bot, w.app);
  assert(!blocked.ok, 'a moderator cannot act on a superuser');
  const allowed = canModerate(one, w.mod, w.bot, w.app);
  assert(allowed.ok, 'a superuser can act on a moderator');
  w.cleanup();
});

test('dashboard: only superusers and the guild owner can open it or use its components', async () => {
  const w = createWorld();
  const owner = w.makeMember(SUPER_ONE, { name: 'Owner', perms: ['Administrator'] });

  await w.app.registry.get('dash').run({ app: w.app, message: w.say(w.user, w.chat, '.dash'), args: [] });
  const refusedOpen = w.lastSent(w.chat.id);
  assert(refusedOpen && /permission/i.test(refusedOpen.payload.content), 'a plain member is refused');

  const opened = await w.app.dashboard.open(w.say(owner, w.chat, '.dash'));
  assert(opened && opened.payload.components.length >= 2, 'superuser gets the panel');

  const denied = w.interaction('button', { customId: `dash:home:${w.user.id}`, member: w.user });
  await w.app.dashboard.handleInteraction(denied);
  assert(/permission|belong/i.test(denied.responses[0].content), 'plain member is refused');

  const notMine = w.interaction('button', { customId: `dash:home:${owner.id}`, member: w.user });
  await w.app.dashboard.handleInteraction(notMine);
  assert(/belongs/i.test(notMine.responses[0].content), 'someone else cannot drive it');
  w.cleanup();
});

test('dashboard: a component change is stored, live, and survives a restart', async () => {
  const w = createWorld();
  const owner = w.makeMember(SUPER_ONE, { name: 'Owner', perms: ['Administrator'] });
  const message = w.say(owner, w.chat, '.dash');
  await w.app.dashboard.open(message);

  const set = w.interaction('select', {
    customId: `dash:set:${owner.id}:welcome`,
    member: owner,
    values: ['welcome.subtitle'],
    message,
  });
  await w.app.dashboard.handleInteraction(set);
  assert(set.responses.length === 1, 'the section card re-rendered');

  const save = w.interaction('modal', {
    customId: `dash:save:${owner.id}:welcome.subtitle`,
    member: owner,
    message,
    fields: { value: 'Glory Club' },
  });
  await w.app.dashboard.handleInteraction(save);
  eq(w.app.config.welcome.subtitle, 'Glory Club', 'the live config changed');
  eq(w.store.getPath('settings.configOverrides')['welcome.subtitle'], 'Glory Club', 'the override is stored');
  assert(/Saved/.test(save.responses[0].embeds[0].data.description), 'the card confirms the save');

  // A switch works the same way.
  const off = w.interaction('button', { customId: `dash:bool:${owner.id}:welcome.enabled:0`, member: owner, message });
  await w.app.dashboard.handleInteraction(off);
  eq(w.app.config.welcome.enabled, false, 'the switch is live');

  // Reset puts the config.json value back and drops the override.
  const reset = w.interaction('button', {
    customId: `dash:clear:${owner.id}:welcome.subtitle`,
    member: owner,
    message,
  });
  await w.app.dashboard.handleInteraction(reset);
  eq(w.app.config.welcome.subtitle, 'MILAN', 'reset restores the file value');
  eq(w.store.getPath('settings.configOverrides')['welcome.subtitle'], undefined, 'reset drops the override');

  // Save again, then restart: a fresh app on the same database reads it back.
  const again = w.interaction('modal', {
    customId: `dash:save:${owner.id}:welcome.subtitle`,
    member: owner,
    message,
    fields: { value: 'Glory Club' },
  });
  await w.app.dashboard.handleInteraction(again);
  w.store.flush();
  const restartedStore = new Store(w.dbPath, { debounceMs: 1 });
  const restarted = createApp({ client: w.client, config: loadConfig(ROOT), store: restartedStore });
  eq(restarted.config.welcome.subtitle, 'Glory Club', 'the restarted bot reads the saved value');
  restartedStore.close();
  w.cleanup();
});

test('dashboard: log switches are stored and stop the route', async () => {
  const w = createWorld();
  const owner = w.makeMember(SUPER_ONE, { name: 'Owner', perms: ['Administrator'] });
  const message = w.say(owner, w.chat, '.dash');
  await w.app.dashboard.open(message);
  assert(w.app.settings.logEnabled('logs'), 'logs are on by default');

  const off = w.interaction('button', { customId: `dash:bool:${owner.id}:logEnabled.logs:0`, member: owner, message });
  await w.app.dashboard.handleInteraction(off);
  assert(!w.app.settings.logEnabled('logs'), 'the route is off');
  eq(await sendLog(w.app, 'logs', { content: 'x' }), null, 'nothing is sent while it is off');

  const on = w.interaction('button', { customId: `dash:bool:${owner.id}:logEnabled.logs:1`, member: owner, message });
  await w.app.dashboard.handleInteraction(on);
  assert(w.app.settings.logEnabled('logs'), 'the route is back on');
  w.cleanup();
});

test('ser: identity card with the server picture fallback and the nickname button', async () => {
  const w = createWorld();
  const owner = w.makeMember(SUPER_ONE, { name: 'Owner', perms: ['Administrator'] });
  w.guild.iconURL = () => null;
  const card = serPayload(w.app, w.guild, owner);
  const cardJson = JSON.stringify(card.components.map((c) => c.toJSON()));
  assert(/## \u200E?هوية السيرفر/.test(cardJson), 'the Arabic title block');
  assert(!cardJson.includes('cdn.discordapp.com'), 'no picture and no broken fallback');
  for (const label of ['👥 الأعضاء', '🚀 البوستات', '📅 اتعمل في', '👑 المالك']) {
    assert(cardJson.includes(label), `${label} row is present`);
  }
  eq(card.components.length, 1, 'superusers get the buttons');

  const plain = serPayload(w.app, w.guild, w.user);
  assert(
    !JSON.stringify(plain.components.map((c) => c.toJSON())).includes('"custom_id":"ser:'),
    'members get the card without the superuser buttons',
  );

  const nick = w.interaction('button', { customId: `ser:nick:${owner.id}`, member: owner, message: null });
  await handleSerInteraction(w.app, nick);
  eq(w.bot.nickname, 'Glory', 'the nickname follows the server name');
  eq(w.store.getPath(`settings.branding.${w.guild.id}.nickname`), 'Glory', 'and is stored for restarts');

  const icon = w.interaction('button', { customId: `ser:icon:${owner.id}`, member: owner, message: null });
  await handleSerInteraction(w.app, icon);
  assert(icon.responses[0].content === AVATAR_NOTE, 'the avatar limit is explained plainly');
  assert(
    /صورة واحدة في كل السيرفرات/.test(icon.responses[0].content),
    `the note explains the one-avatar limit: ${icon.responses[0].content}`,
  );

  const refused = w.interaction('button', { customId: `ser:nick:${owner.id}`, member: w.user, message: null });
  await handleSerInteraction(w.app, refused);
  assert(/permission|belong/i.test(refused.responses[0].content), 'non-superusers cannot rename the bot');
  w.cleanup();
});

run('dashboard/help tests');
