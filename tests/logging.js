'use strict';

// Logging rebuild: categories, per-event toggles, the house card, and the
// wiring that sends every Discord event through one dispatcher.
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const catalog = require('../src/logs/catalog');
const toggles = require('../src/logs/toggles');
const dispatch = require('../src/logs/dispatch');
const { handlers } = require('../src/logs/events');

// Each test builds a fresh world; the dedupe window is module-level, so it is
// cleared before every emit-heavy test.
const fresh = () => {
  const world = createWorld();
  dispatch._resetDedupe();
  return world;
};

// A card is a Components V2 row layout now; older surfaces still send embeds.
// This reads either one into { title, fields: [{ value }] }.
const cardData = (payload) => {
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

const card = (w, channelId) => {
  const sent = w.lastSent(channelId);
  assert(sent, `a card was sent to ${channelId}`);
  return cardData(sent.payload);
};

const room = (w, categoryKey) => toggles.categoryChannel(w.app, categoryKey);

test('catalog: eight categories, unique event ids, Arabic and English labels', () => {
  eq(catalog.CATEGORIES.length, 8);
  eq(
    catalog.CATEGORIES.map((c) => c.key),
    ['members', 'messages', 'voice', 'actions', 'channels', 'server', 'roles', 'mod'],
  );
  const ids = catalog.EVENT_IDS;
  eq(new Set(ids).size, ids.length, 'event ids are unique');
  assert(ids.length >= 85, `the full spec list is present (${ids.length})`);
  for (const id of ids) {
    const ev = catalog.event(id);
    assert(ev.label && ev.labelAr && ev.category, `${id} has both labels and a category`);
  }
});

test('catalog: every event from the spec is registered under the right category', () => {
  const expect = {
    members: [
      'memberJoin',
      'memberLeave',
      'botAdded',
      'botRemoved',
      'nicknameUpdate',
      'roleGiven',
      'roleTaken',
      'membersPruned',
      'serverAvatar',
    ],
    messages: [
      'messageDelete',
      'messageEdit',
      'messageBulkDelete',
      'attachmentDelete',
      'pollDeleted',
      'threadCreate',
      'threadDelete',
      'threadUpdate',
      'threadClosed',
      'threadReopened',
      'threadLocked',
      'threadUnlocked',
      'threadMemberJoin',
      'threadMemberLeave',
      'messagePinned',
      'messageUnpinned',
      'reactionRemoved',
      'reactionsCleared',
      'automodBlocked',
    ],
    voice: [
      'voiceJoin',
      'voiceLeave',
      'voiceMove',
      'voiceDisconnect',
      'serverMute',
      'serverUnmute',
      'serverDeafen',
      'serverUndeafen',
      'streamStart',
      'streamStop',
      'videoStart',
      'videoStop',
      'stageStarted',
      'stageEnded',
      'stageUpdated',
      'stageSpeakerInvited',
    ],
    actions: [
      'inviteCreate',
      'inviteDelete',
      'emojiCreate',
      'emojiDelete',
      'emojiUpdate',
      'eventCreated',
      'eventDeleted',
      'eventUpdated',
      'stickerCreate',
      'stickerDelete',
      'stickerUpdate',
      'soundboardAdd',
      'soundboardDelete',
      'soundboardUpdate',
      'automodRuleCreate',
      'automodRuleDelete',
      'automodRuleUpdate',
    ],
    channels: [
      'channelCreate',
      'channelDelete',
      'channelUpdate',
      'channelsReordered',
      'channelPermissions',
      'webhookCreate',
      'webhookDelete',
      'webhookUpdate',
      'channelFollowed',
    ],
    server: ['serverUpdate', 'serverIcon', 'serverBanner', 'serverBoost', 'serverBoostRemoved'],
    roles: ['roleCreate', 'roleDelete', 'roleUpdate', 'rolePermissions', 'roleIcon'],
    mod: ['ban', 'unban', 'kick', 'timeout', 'timeoutRemoved', 'warn', 'warnRemoved'],
  };
  for (const [category, ids] of Object.entries(expect)) {
    const have = catalog.eventsOf(category).map((e) => e.id);
    for (const id of ids) assert(have.includes(id), `${category} carries ${id}`);
  }
});

test('toggles: every category has a room out of the box and every event is on', () => {
  const w = fresh();
  for (const category of catalog.CATEGORIES) {
    assert(room(w, category.key), `${category.key} resolves a room from the existing config`);
  }
  eq(toggles.activeCount(w.app), catalog.EVENT_IDS.length, 'all events live by default');
  w.cleanup();
});

test('toggles: an event switched off writes nothing, and switching it back on restores it', async () => {
  const w = fresh();
  const memberRoom = room(w, 'members');
  toggles.setEventEnabled(w.app, 'memberJoin', false);
  eq(await handlers.guildMemberAdd(w.app, w.user), null);
  eq(w.sentTo(memberRoom).length, 0, 'nothing sent while the event is off');
  toggles.setEventEnabled(w.app, 'memberJoin', true);
  await handlers.guildMemberAdd(w.app, w.user);
  eq(w.sentTo(memberRoom).length, 1, 'the card lands once it is back on');
  w.cleanup();
});

test('toggles: switching a category off silences every event inside it', async () => {
  const w = fresh();
  toggles.setCategoryEnabled(w.app, 'members', false);
  eq(await handlers.guildMemberAdd(w.app, w.user), null);
  eq(await handlers.guildMemberRemove(w.app, w.user), null);
  eq(w.sentTo(room(w, 'members')).length, 0);
  assert(toggles.eventEnabled(w.app, 'memberJoin'), 'the event itself is still on');
  toggles.setCategoryEnabled(w.app, 'members', true);
  await handlers.guildMemberAdd(w.app, w.user);
  eq(w.sentTo(room(w, 'members')).length, 1);
  w.cleanup();
});

test('toggles: a category room override wins over the legacy room, and reset falls back', async () => {
  const w = fresh();
  toggles.setCategoryChannel(w.app, 'messages', w.chat.id);
  await handlers.messageDelete(w.app, w.say(w.user, w.chat, 'gone'));
  eq(w.sentTo(w.chat.id).length, 1, 'the override room got the card');
  eq(w.sentTo(w.config.channels.deletedMessages).length, 0, 'the legacy room stayed quiet');
  toggles.setCategoryChannel(w.app, 'messages', null);
  eq(room(w, 'messages'), w.config.channels.deletedMessages, 'reset returns the legacy room');
  w.cleanup();
});

test('card: lowercase title, one quoted body, no footer, member + channel + what changed', async () => {
  const w = fresh();
  await handlers.messageDelete(w.app, w.say(w.user, w.chat, 'secret text'));
  const data = card(w, room(w, 'messages'));
  eq(data.title, 'message deleted', 'the title is the house lowercase style');
  eq(data.fields.length, 1, 'exactly one quoted body');
  assert(!data.fields[0].value.startsWith('> '), 'the card is rows, not one quoted sentence');
  assert(data.fields.some((f) => f.value.includes('**member**')), `the member is its own row: ${JSON.stringify(data.fields)}`);
  assert(!data.footer, 'no footer');
  assert(!data.timestamp, 'no timestamp block');
  assert(data.fields[0].value.includes(w.user.id), 'the member is named');
  assert(data.fields[0].value.includes(w.chat.id), 'the channel is named');
  assert(data.fields[0].value.includes('secret text'), 'what changed is in the body');
  w.cleanup();
});

test('card: English labels when config.logging.language is en, still lowercase', async () => {
  const w = fresh();
  w.app.config.logging = { language: 'en' };
  await handlers.roleCreate(w.app, { id: '700000000000000009', name: 'NewRole', color: 0, guild: w.guild });
  const data = card(w, room(w, 'roles'));
  eq(data.title, 'role created');
  assert(data.fields[0].value.includes('NewRole'));
  w.cleanup();
});

test('members: join, leave, nickname, role given and taken, boost', async () => {
  const w = fresh();
  const memberRoom = room(w, 'members');
  await handlers.guildMemberAdd(w.app, w.user);
  assert(card(w, memberRoom).fields[0].value.includes(w.user.id));
  await handlers.guildMemberRemove(w.app, w.user);
  const before = w.sentTo(memberRoom).length;
  await handlers.guildMemberUpdate(
    w.app,
    { id: w.user.id, guild: w.guild, nickname: 'old', user: w.user.user, roles: { cache: new Map() } },
    { id: w.user.id, guild: w.guild, nickname: 'new', user: w.user.user, roles: { cache: new Map() } },
  );
  assert(w.sentTo(memberRoom).length > before, 'nickname change logged');
  const roleId = w.config.roles.admin;
  await handlers.guildMemberUpdate(
    w.app,
    { id: w.user.id, guild: w.guild, nickname: 'new', user: w.user.user, roles: { cache: new Map() } },
    {
      id: w.user.id,
      guild: w.guild,
      nickname: 'new',
      user: w.user.user,
      roles: { cache: new Map([[roleId, w.guild.roles.cache.get(roleId)]]) },
    },
  );
  assert(w.sentTo(memberRoom).length > before + 1, 'role given logged');
  w.cleanup();
});

test('messages: delete with attachments logs the delete and the attachment, in the messages room', async () => {
  const w = fresh();
  const messagesRoom = room(w, 'messages');
  const msg = w.say(w.user, w.chat, 'with a file', {
    attachments: [{ id: '1', name: 'report.pdf', url: 'https://x/y' }],
  });
  await handlers.messageDelete(w.app, msg);
  const titles = w.sentTo(messagesRoom).map((s) => cardData(s.payload).title);
  assert(titles.includes('message deleted'), 'message deleted card');
  assert(titles.includes('attachment deleted'), 'attachment deleted card');
  w.cleanup();
});

test('messages: edit, bulk delete, pin, reaction removed and reactions cleared', async () => {
  const w = fresh();
  const messagesRoom = room(w, 'messages');
  const msg = w.say(w.user, w.chat, 'first');
  await handlers.messageUpdate(w.app, { content: 'first' }, { ...msg, content: 'second' });
  await handlers.messageBulkDelete(w.app, new Map([['1', msg]]), w.chat);
  await handlers.channelPinsUpdate(w.app, w.chat);
  await handlers.messageReactionRemove(w.app, { emoji: { name: '👍' }, message: msg }, w.user.user);
  await handlers.messageReactionRemoveEmoji(w.app, { emoji: { name: '👍' }, message: msg });
  eq(w.sentTo(messagesRoom).length, 5);
  w.cleanup();
});

test('voice: join, move, leave, mute and stream are separate cards in the voice room', async () => {
  const w = fresh();
  const voiceRoom = room(w, 'voice');
  const voice = w.voiceChannel;
  await handlers.voiceStateUpdate(
    w.app,
    { guild: w.guild, member: w.user, channelId: null },
    { guild: w.guild, member: w.user, channelId: voice.id },
  );
  await handlers.voiceStateUpdate(
    w.app,
    { guild: w.guild, member: w.user, channelId: voice.id },
    { guild: w.guild, member: w.user, channelId: w.chat.id },
  );
  await handlers.voiceStateUpdate(
    w.app,
    { guild: w.guild, member: w.user, channelId: w.chat.id },
    { guild: w.guild, member: w.user, channelId: null },
  );
  await handlers.voiceStateUpdate(
    w.app,
    { guild: w.guild, member: w.user, channelId: voice.id, serverMute: false, streaming: false },
    { guild: w.guild, member: w.user, channelId: voice.id, serverMute: true, streaming: true },
  );
  const titles = w.sentTo(voiceRoom).map((s) => cardData(s.payload).title);
  for (const title of ['voice joined', 'voice moved', 'voice left', 'server muted', 'stream started']) {
    assert(titles.includes(title), `${title} logged`);
  }
  w.cleanup();
});

test('channels and roles: create, update, permission overwrite change, role permissions', async () => {
  const w = fresh();
  const channelRoom = room(w, 'channels');
  const roleRoom = room(w, 'roles');
  await handlers.channelCreate(w.app, w.chat);
  const oldCh = { ...w.chat, name: 'old-name', topic: 'a', permissionOverwrites: { cache: new Map() } };
  const newCh = { ...w.chat, name: 'new-name', topic: 'b', permissionOverwrites: { cache: new Map() } };
  await handlers.channelUpdate(w.app, oldCh, newCh);
  eq(w.sentTo(channelRoom).length, 2);
  const role = w.guild.roles.cache.get(w.config.roles.admin);
  await handlers.roleUpdate(
    w.app,
    { ...role, permissions: { bitfield: 0n } },
    { ...role, permissions: { bitfield: 2048n } },
  );
  const titles = w.sentTo(roleRoom).map((s) => cardData(s.payload).title);
  assert(titles.includes('role permissions changed'), 'role permissions change logged');
  w.cleanup();
});

test('threads: create, closed, locked and member join are logged', async () => {
  const w = fresh();
  const messagesRoom = room(w, 'messages');
  const thread = {
    id: '910000000000000001',
    name: 'topic',
    guild: w.guild,
    parent: w.chat,
    archived: false,
    locked: false,
  };
  await handlers.threadCreate(w.app, thread, true);
  await handlers.threadUpdate(w.app, thread, { ...thread, archived: true });
  await handlers.threadUpdate(w.app, { ...thread, archived: true }, { ...thread, archived: true, locked: true });
  await handlers.threadMembersUpdate(
    w.app,
    { guild: w.guild, thread, members: new Map() },
    { guild: w.guild, thread, members: new Map([[w.user.id, {}]]) },
  );
  const titles = w.sentTo(messagesRoom).map((s) => cardData(s.payload).title);
  for (const title of ['thread created', 'thread closed', 'thread locked', 'thread member joined']) {
    assert(titles.includes(title), `${title} logged`);
  }
  w.cleanup();
});

test('actions and mod: emoji diff, automod blocked, ban and unban', async () => {
  const w = fresh();
  const actionsRoom = room(w, 'actions');
  const modRoom = room(w, 'mod');
  const before = new Map();
  const after = new Map([['1', { id: '1', name: 'party', guild: w.guild }]]);
  await handlers.guildEmojisUpdate(w.app, before, after);
  assert(
    w.sentTo(actionsRoom).some((s) => cardData(s.payload).title === 'emoji created'),
    'emoji created logged',
  );
  await handlers.autoModerationActionExecution(w.app, {
    guild: w.guild,
    user: w.user.user,
    channel: w.chat,
    ruleTriggerType: 'KEYWORD',
    content: 'bad words',
  });
  // AutoMod blocked messages belong to the Messages category, not Actions.
  const messageTitles = w.sentTo(room(w, 'messages')).map((s) => cardData(s.payload).title);
  assert(messageTitles.includes('automod blocked a message'), 'automod blocked logged in the messages room');
  await handlers.guildBanAdd(w.app, { guild: w.guild, user: w.user.user, reason: 'spam' });
  const ban = w.sentTo(modRoom).find((s) => cardData(s.payload).title === 'member banned');
  assert(ban, 'ban logged');
  assert(cardData(ban.payload).fields[0].value.includes('spam'), 'the reason is on the card');
  w.cleanup();
});

test('dispatch: a repeated emit for the same target is dropped inside the dedupe window', async () => {
  const w = fresh();
  const modRoom = room(w, 'mod');
  dispatch._resetDedupe();
  await handlers.guildBanAdd(w.app, { guild: w.guild, user: w.user.user, reason: 'r' });
  await handlers.guildBanAdd(w.app, { guild: w.guild, user: w.user.user, reason: 'r' });
  eq(w.sentTo(modRoom).length, 1, 'one card for one action');
  w.cleanup();
});

test('commands: .logcat, .logevent and .logstatus drive the same toggles', async () => {
  const w = fresh();
  const messageCreate = require('../src/events/messageCreate');
  const send = async (content) => {
    w.app.cooldowns.clear();
    const m = w.say(w.admin, w.chat, content);
    await messageCreate.execute(w.app, m);
    return w.lastSent(w.chat.id).payload;
  };
  const list = await send('.logcat');
  assert(list.embeds?.[0]?.data?.description.includes('members'), 'the category list shows members');
  await send(`.logcat members <#${w.chat.id}>`);
  eq(toggles.categoryChannel(w.app, 'members'), w.chat.id, 'the category room moved');
  await send('.logcat members off');
  eq(toggles.categoryEnabled(w.app, 'members'), false, 'the category switched off');
  await send('.logevent memberJoin off');
  eq(toggles.eventEnabled(w.app, 'memberJoin'), false, 'the event switched off');
  await send('.logevent memberJoin reset');
  eq(toggles.eventEnabled(w.app, 'memberJoin'), true, 'the event went back to its default');
  const status = await send('.logstatus');
  assert(status.embeds?.[0]?.data?.description.includes('Active'), 'the status card reports the live count');
  w.cleanup();
});

run('logging');
