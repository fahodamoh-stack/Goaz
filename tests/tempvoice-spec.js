'use strict';

// TempVoice spec tests: the features added on top of the existing room system —
// room types with their own creation rooms and presets, mute/deafen everyone,
// the speaker allowlist, join-muted with exempt roles, chat open/locked/none
// with clear, per-owner memory, the 11-event log with toggles, room stats,
// staff control of locked rooms and the one-click setup with its restore path.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp777 = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-tvspec-777-'));
process.env.GLORY_777_DB_PATH = path.join(tmp777, '777.db');
process.env.GLORY_DISABLE_DATA_BACKUP = '1';
process.on('exit', () => {
  try {
    fs.rmSync(tmp777, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
});

const { Collection } = require('discord.js');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const interactionCreate = require('../src/events/interactionCreate');
const { ACTIONS, VOICE_ACTIONS, PANEL_TEXT } = require('../src/systems/tempVoice');
const { types, typeByKey, PRESETS, CHAT_MODES, chatLabel } = require('../src/systems/tempVoiceTypes');
const { LOG_EVENTS, states: logStates, setEnabled: setLogEvent } = require('../src/systems/tempVoiceLog');
const tvStats = require('../src/systems/tempVoiceStats');
const tvSetup = require('../src/systems/tempVoiceSetup');

const newWorld = async (opts) => {
  const w = createWorld(opts);
  await w.loadEmojis();
  return w;
};
const act = (w, i) => interactionCreate.execute(w.app, i);

// A room owner who can be moved between voice channels.
function makeOwner(w, id = '100000000000000201', name = 'TVSpecOwner') {
  const owner = w.makeMember(id, { name });
  owner.voice.setChannel = async (ch) => {
    owner.voice.channelId = ch.id;
  };
  return owner;
}

// Puts `members` inside a channel the way Discord would, with voice setters.
function fillRoom(channel, members) {
  const calls = [];
  const entries = members.map((member) => {
    member.voice.setMute = async (value) => calls.push([member.id, 'mute', value]);
    member.voice.setDeaf = async (value) => calls.push([member.id, 'deaf', value]);
    return [member.id, member];
  });
  channel.members = new Collection(entries);
  return calls;
}

const press = (w, room, action, member) =>
  w.interaction('button', { customId: `tv:${action}:${room.id}`, user: member.user, member, channel: room });
const submit = (w, room, action, member, fields) =>
  w.interaction('modal', {
    customId: `tvmodal:${action}:${room.id}`,
    user: member.user,
    member,
    channel: room,
    fields,
  });

async function createRoom(w, owner, { typeKey = null, creator = null } = {}) {
  const from = creator || w.ch('tempVoiceCreator');
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: owner, channelId: null },
    { guild: w.guild, member: owner, channelId: from.id },
  );
  const rooms = (w.created || []).filter((ch) => ch.createOpts?.type === 2 && w.app.tempVoice.getRecord(ch.id));
  const room = rooms[rooms.length - 1];
  if (!room) throw new Error('no temp room was created');
  if (typeKey) eq(w.app.tempVoice.getRecord(room.id).typeKey, typeKey, 'room carries the type it was opened as');
  return room;
}

test('tempvoice spec: five room types, each with its own defaults and the event/squad/private presets', async () => {
  const w = await newWorld();
  const list = types(w.app);
  eq(list.length, 5, 'five room types');
  eq(
    list.map((t) => t.key),
    ['public', 'squad', 'event', 'private', 'quiet'],
    'built-in types',
  );
  const event = typeByKey(w.app, 'event');
  eq(event.defaults.joinMuted, PRESETS.event.joinMuted, 'event preset applies');
  eq(typeByKey(w.app, 'squad').defaults.limit, PRESETS.squad.limit, 'squad preset applies');
  const priv = typeByKey(w.app, 'private');
  eq(priv.defaults.locked, true, 'private preset locks the room');
  eq(priv.defaults.chat, 'locked', 'private preset locks the chat');
  eq(priv.defaults.waiting, true, 'private preset turns the waiting room on');
  for (const type of list) {
    assert(w.config.emojis[type.emojiKey], `${type.key} uses a configured emoji`);
    assert(type.emojiKey.startsWith('tv'), `${type.key} reuses an existing tv emoji (${type.emojiKey})`);
  }
  // No new emojis: every action button maps onto the existing tv set.
  for (const def of [...ACTIONS, ...VOICE_ACTIONS]) {
    assert(w.config.emojis[def.emojiKey], `${def.action} uses a configured emoji`);
    assert(def.emojiKey.startsWith('tv'), `${def.action} uses a tv emoji (${def.emojiKey})`);
  }
  eq(ACTIONS.length, 18, 'the original 18-button control card is untouched');
  assert(PANEL_TEXT.room.startsWith('### '), 'panel headings are ### lines');
  w.cleanup();
});

test('tempvoice spec: each type has its own creation room and opens rooms with its defaults', async () => {
  const w = await newWorld();
  const creator = w.makeChannel('600000000000000201', { name: 'create-private', voice: true });
  w.config.tempVoice.types = w.config.tempVoice.types.map((t) =>
    t.key === 'private' ? { ...t, creationChannelId: creator.id } : t,
  );
  const owner = makeOwner(w);
  const room = await createRoom(w, owner, { typeKey: 'private', creator });
  const rec = w.app.tempVoice.getRecord(room.id);
  eq(rec.locked, true, 'private room opens locked');
  eq(rec.chatMode, 'locked', 'private room opens with a locked chat');
  eq(rec.limit, 5, 'private room opens with its limit');
  eq(room.createOpts.userLimit, 5, 'the limit is applied to the channel');
  const everyone = room.createOpts.permissionOverwrites.find((o) => o.id === w.guild.id);
  eq(everyone.deny, ['Connect'], '@everyone cannot connect to a locked room');
  assert(rec.waitingRoomId, 'the private preset created its waiting room');
  assert(
    (w.created || []).some((ch) => ch.name.endsWith('waiting')),
    'the waiting room is a real channel',
  );
  w.cleanup();
});

test('tempvoice spec: the lobby offers every type with its tv emoji and picking one opens that room', async () => {
  const w = await newWorld();
  const panelCh = w.ch('tempVoicePanel');
  const panel = await w.app.tempVoice.ensurePanelChannel();
  const json = JSON.stringify(panel.message.components[0].toJSON());
  assert(json.includes('"custom_id":"tvtype"'), 'lobby has the room-type select menu');
  for (const type of types(w.app)) assert(json.includes(type.key), `lobby lists the ${type.key} type`);
  assert(json.includes(w.config.emojis.tvPrivacy), 'the private option carries its tv emoji');
  eq(json.split('"custom_id":"tvtype"').length - 1, 1, 'exactly one type menu');

  const owner = makeOwner(w, '100000000000000202', 'PickerOwner');
  owner.voice.channelId = w.voiceChannel.id;
  const i = w.interaction('select', {
    customId: 'tvtype',
    values: ['event'],
    user: owner.user,
    member: owner,
    channel: panelCh,
  });
  await act(w, i);
  const room = (w.created || []).filter((ch) => ch.createOpts?.type === 2).pop();
  assert(room, 'picking a type creates a room');
  const rec = w.app.tempVoice.getRecord(room.id);
  eq(rec.typeKey, 'event', 'the picked type is recorded');
  eq(rec.joinMuted, true, 'the event preset starts join-muted');
  w.cleanup();
});

test('tempvoice spec: mute and deafen everyone with one press, and undo it the same way', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  const guest = w.makeMember('100000000000000203', { name: 'TVGuest' });
  const guest2 = w.makeMember('100000000000000204', { name: 'TVGuest2' });
  const calls = fillRoom(room, [owner, guest, guest2, w.admin]);

  let i = press(w, room, 'muteall', owner);
  await act(w, i);
  const rec = w.app.tempVoice.getRecord(room.id);
  eq(rec.allMuted, true, 'mute-all recorded');
  eq(rec.allDeafened, true, 'deafen-all recorded');
  for (const id of [owner.id, guest.id, guest2.id]) {
    assert(
      calls.some(([mid, kind, value]) => mid === id && kind === 'mute' && value === true),
      `${id} was muted`,
    );
    assert(
      calls.some(([mid, kind, value]) => mid === id && kind === 'deaf' && value === true),
      `${id} was deafened`,
    );
  }
  assert(!calls.some(([mid]) => mid === w.admin.id), 'staff are never muted by mute-all');
  assert(i.last().content.includes('كتم'), 'the owner is told what happened');

  i = press(w, room, 'unmuteall', owner);
  await act(w, i);
  eq(w.app.tempVoice.getRecord(room.id).allMuted, false, 'un-mute recorded');
  assert(
    calls.some(([mid, kind, value]) => mid === guest.id && kind === 'mute' && value === false),
    'the same press un-mutes everyone',
  );
  assert(
    calls.some(([mid, kind, value]) => mid === guest.id && kind === 'deaf' && value === false),
    'the same press un-deafens everyone',
  );
  // The second card shows the new state.
  const voiceCard = w.sentTo(room.id).find((s) => JSON.stringify(s.payload.components || []).includes('tv:muteall'));
  assert(voiceCard, 'the voice card is posted in the room');
  assert(rec.voicePanelMessageId, 'the voice card id is recorded');
  w.cleanup();
});

test('tempvoice spec: the owner chooses which members may speak, and the rest are muted', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  const speaker = w.makeMember('100000000000000205', { name: 'Speaker' });
  const silent = w.makeMember('100000000000000206', { name: 'Silent' });
  const calls = fillRoom(room, [owner, speaker, silent]);

  const modal = submit(w, room, 'speakers', owner, { value: speaker.id });
  await act(w, modal);
  const rec = w.app.tempVoice.getRecord(room.id);
  eq(rec.speakers, [speaker.id], 'the chosen member is the only speaker');
  assert(
    calls.some(([mid, kind, value]) => mid === speaker.id && kind === 'mute' && value === false),
    'the speaker may talk',
  );
  assert(
    calls.some(([mid, kind, value]) => mid === silent.id && kind === 'mute' && value === true),
    'everyone else is muted',
  );

  const clear = press(w, room, 'clearspeakers', owner);
  await act(w, clear);
  eq(w.app.tempVoice.getRecord(room.id).speakers, [], 'the allowlist is cleared');
  assert(
    calls.some(([mid, kind, value]) => mid === silent.id && kind === 'mute' && value === false),
    'clearing the list lets everyone talk again',
  );
  w.cleanup();
});

test('tempvoice spec: join-muted mutes newcomers but never exempt roles or the owner', async () => {
  const w = await newWorld();
  w.config.tempVoice.exemptRoles = [w.config.roles.support];
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  const rec = w.app.tempVoice.getRecord(room.id);
  rec.joinMuted = true;
  w.app.tempVoice.saveRecord(rec);

  const joiner = w.makeMember('100000000000000207', { name: 'Joiner' });
  const calls = fillRoom(room, [owner, joiner]);
  joiner.voice.channelId = null;
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: joiner, channelId: null },
    { guild: w.guild, member: joiner, channelId: room.id },
  );
  assert(
    calls.some(([mid, kind, value]) => mid === joiner.id && kind === 'mute' && value === true),
    'a newcomer starts muted',
  );

  const exempt = w.makeMember('100000000000000208', { name: 'SupportMember', roleIds: [w.config.roles.support] });
  room.members.set(exempt.id, exempt);
  exempt.voice.setMute = async (value) => calls.push([exempt.id, 'mute', value]);
  exempt.voice.channelId = null;
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: exempt, channelId: null },
    { guild: w.guild, member: exempt, channelId: room.id },
  );
  assert(!calls.some(([mid]) => mid === exempt.id), 'a member with an exempt role is never auto-muted');
  w.cleanup();
});

test('tempvoice spec: chat cycles open -> locked -> none, and the owner can clear it', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  const steps = [];
  for (let step = 0; step < 3; step += 1) {
    const start = room.overwriteEdits.length;
    const i = press(w, room, 'chat', owner);
    await act(w, i);
    steps.push({
      mode: w.app.tempVoice.getRecord(room.id).chatMode,
      edits: room.overwriteEdits.slice(start),
    });
  }
  eq(CHAT_MODES, ['open', 'locked', 'none'], 'the three chat modes');
  eq(
    steps.map((s) => s.mode),
    ['locked', 'none', 'open'],
    'the chat button cycles the three modes',
  );
  assert(chatLabel('none') === 'مخفي', 'the absent mode has its Arabic label');
  const absent = steps.find((s) => s.mode === 'none');
  const noneEdit = absent.edits.find((e) => e.id === w.guild.id);
  eq(noneEdit.perms.ReadMessageHistory, false, 'the absent chat hides history from members');
  eq(noneEdit.perms.SendMessages, false, 'the absent chat is not writable by members');
  const ownerEdit = absent.edits.find((e) => e.id === owner.id);
  assert(ownerEdit.perms.ViewChannel === true, 'the owner keeps access so the panel stays usable');

  // Clear chat: member messages go, our two cards stay.
  const junk = await room.send({ content: 'hello' });
  const junk2 = await room.send({ content: 'world' });
  const i = press(w, room, 'clearchat', owner);
  await act(w, i);
  assert(junk.deleted && junk2.deleted, 'member messages are cleared');
  const rec = w.app.tempVoice.getRecord(room.id);
  const panelMsg = room.messageStore.get(rec.panelMessageId);
  const voiceMsg = room.messageStore.get(rec.voicePanelMessageId);
  assert(panelMsg && !panelMsg.deleted, 'the control panel survives a clear');
  assert(voiceMsg && !voiceMsg.deleted, 'the voice card survives a clear');
  w.cleanup();
});

test('tempvoice spec: the owner last name, limit, lock and chat choice are remembered for the next room', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  await act(w, submit(w, room, 'name', owner, { value: 'My Private Room' }));
  await act(w, submit(w, room, 'limit', owner, { value: '7' }));
  await act(w, press(w, room, 'privacy', owner));
  await act(w, press(w, room, 'chat', owner));

  const memory = w.app.tempVoice.ownerMemory(owner.id);
  eq(memory.name, 'My Private Room', 'the name is remembered');
  eq(memory.limit, 7, 'the limit is remembered');
  eq(memory.locked, true, 'the lock is remembered');
  eq(memory.chat, 'locked', 'the chat choice is remembered');

  // Delete and open a fresh room: it comes back the way they left it.
  await act(w, press(w, room, 'delete', owner));
  owner.voice.channelId = w.ch('tempVoiceCreator').id;
  const again = await createRoom(w, owner);
  const rec = w.app.tempVoice.getRecord(again.id);
  eq(again.createOpts.name, 'My Private Room', 'the new room reuses the remembered name');
  eq(again.createOpts.userLimit, 7, 'the new room reuses the remembered limit');
  eq(rec.locked, true, 'the new room reuses the remembered lock');
  eq(rec.chatMode, 'locked', 'the new room reuses the remembered chat mode');
  w.cleanup();
});

test('tempvoice spec: eleven log events with per-event toggles, naming the member with their avatar', async () => {
  const w = await newWorld();
  eq(LOG_EVENTS.length, 11, 'eleven logged events');
  eq(Object.keys(logStates(w.app)).length, 11, 'each event has a toggle');
  assert(logStates(w.app).create === true, 'every event starts on');
  const logCh = w.makeChannel('600000000000000301', { name: 'temp-voice-logs' });
  w.config.tempVoice.logChannelId = logCh.id;

  const owner = makeOwner(w);
  await createRoom(w, owner);
  const entry = w.sentTo(logCh.id).find((s) => s.payload.embeds?.length);
  assert(entry, 'opening a room writes a log entry');
  const embed = entry.payload.embeds[0].data;
  eq(embed.author.icon_url, owner.displayAvatarURL(), 'the log entry carries the member avatar');
  assert(embed.author.name.includes(owner.displayName), 'the log entry names the member');
  assert(embed.description.includes(`<@${owner.id}>`), 'the entry mentions the member');

  setLogEvent(w.app, 'create', false);
  eq(logStates(w.app).create, false, 'the create event can be turned off');
  const before = w.sentTo(logCh.id).length;
  const owner2 = makeOwner(w, '100000000000000209', 'SecondOwner');
  await createRoom(w, owner2);
  eq(w.sentTo(logCh.id).length, before, 'a disabled event writes nothing');
  w.cleanup();
});

test('tempvoice spec: room stats count rooms per day, the busiest hour and per-member hours and rooms', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  const joiner = w.makeMember('100000000000000210', { name: 'StatsJoiner' });
  fillRoom(room, [owner, joiner]);
  const now = Date.now();
  tvStats.startSession(w.app, { memberId: joiner.id, roomId: room.id, name: 'StatsJoiner', at: now - 3600000 });
  tvStats.endSession(w.app, { memberId: joiner.id, at: now });
  const data = tvStats.summary(w.app, { days: 7 });
  eq(data.totalRooms, 1, 'one room opened');
  eq(data.perDay.length, 7, 'seven days reported');
  eq(data.perDay[6].count, 1, 'today holds the room');
  assert(data.busiestHour && data.busiestHour.count >= 1, 'the busiest hour is reported');
  const member = data.members.find((m) => m.id === owner.id);
  eq(member.rooms, 1, 'the owner opened one room');
  const guest = data.members.find((m) => m.id === joiner.id);
  eq(tvStats.hours(guest.ms), 1, 'an hour in the room is an hour');
  w.cleanup();
});

test('tempvoice spec: staff roles control any room even when it is locked, and can always join it', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  await act(w, press(w, room, 'privacy', owner));
  eq(w.app.tempVoice.getRecord(room.id).locked, true, 'the room is locked');
  assert(
    room.createOpts.permissionOverwrites.some((o) => o.id === w.config.roles.admin && o.allow.includes('Connect')),
    'staff roles can connect to a locked room',
  );

  const stranger = w.makeMember('100000000000000211', { name: 'TVStranger' });
  let i = press(w, room, 'name', stranger);
  await act(w, i);
  eq(i.last().type, 'reply', 'a plain member is refused');
  assert(i.last().content.includes('Only the channel owner'), 'the refusal explains why');

  i = press(w, room, 'name', w.admin);
  await act(w, i);
  eq(i.last().type, 'modal', 'staff open the control modal in a locked room');
  const done = submit(w, room, 'name', w.admin, { value: 'Staff Renamed' });
  await act(w, done);
  eq(room.name, 'Staff Renamed', 'staff renamed the locked room');
  w.cleanup();
});

test('tempvoice spec: one-click setup builds everything, warns when a setup room is deleted and restores it', async () => {
  const w = await newWorld();
  const res = await tvSetup.runSetup(w.app, w.guild, { actorId: w.admin.id });
  assert(res.category, 'the category exists');
  eq(Object.keys(res.creators).length, 5, 'one creation room per type');
  assert(res.panel, 'the panel room exists');
  assert(res.log, 'the log room exists');
  eq(res.created.length, 8, 'category + five creation rooms + panel + log');
  eq(w.app.config.channels.tempVoicePanel, res.panel.id, 'the panel room id is applied to the config');
  eq(w.app.config.channels.tempVoiceLogs, res.log.id, 'the log room id is applied to the config');
  eq(
    w.app.config.channels.tempVoiceCreator,
    res.creators[types(w.app)[0].key],
    'the default type creation room becomes the creator channel',
  );

  const again = await tvSetup.runSetup(w.app, w.guild);
  eq(again.created, [], 'a second run creates nothing new');
  eq(again.reused.length, 8, 'a second run reuses every piece');
  eq(w.sentTo(res.log.id).length, 0, 'setup itself writes no log noise');

  // Delete a setup room: health check finds it, the warning carries the button.
  const logChannel = w.guild.channels.cache.get(res.log.id);
  await logChannel.delete();
  const missing = await tvSetup.checkHealth(w.app, w.guild);
  assert(
    missing.some((m) => m.kind === 'log'),
    'the missing log room is reported',
  );
  eq(await tvSetup.warnMissing(w.app, w.guild, missing), true, 'the warning is posted');
  const warning = w.lastSent(res.panel.id);
  const json = JSON.stringify(warning.payload.components[0].toJSON());
  assert(json.includes('### تحذير'), 'the warning uses the Arabic heading');
  assert(json.includes('tvsetup:restore'), 'the warning carries the restore button');
  assert(json.includes('روم السجل'), 'the warning names the missing room');

  // The restore button rebuilds the missing room.
  const i = w.interaction('button', {
    customId: 'tvsetup:restore',
    user: w.admin.user,
    member: w.admin,
    channel: w.guild.channels.cache.get(res.panel.id),
  });
  await act(w, i);
  eq(await tvSetup.checkHealth(w.app, w.guild), [], 'restore leaves nothing missing');
  assert(
    i.responses.some((r) => String(r.content).includes('restored')),
    'staff see the restore result',
  );

  // Only staff may restore.
  const stranger = w.makeMember('100000000000000212', { name: 'NotStaff' });
  const denied = w.interaction('button', {
    customId: 'tvsetup:restore',
    user: stranger.user,
    member: stranger,
    channel: w.guild.channels.cache.get(res.panel.id),
  });
  await act(w, denied);
  assert(denied.last().content.includes('Only staff'), 'a plain member cannot restore the setup');
  w.cleanup();
});

run('tempvoice spec tests');
