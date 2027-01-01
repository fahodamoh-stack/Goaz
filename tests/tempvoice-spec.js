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
const { ACTIONS, VOICE_ACTIONS, PANEL_GROUPS } = require('../src/systems/tempVoice');
const tvDiag = require('../src/systems/tempVoiceDiag');
const { types, typeByKey, PRESETS, CHAT_MODES, chatLabel, roomNameFor } = require('../src/systems/tempVoiceTypes');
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

// The same path the CREATE VOICE button takes: a room is only ever opened by
// the button, never by joining a channel.
async function createRoom(w, owner, { typeKey = null } = {}) {
  const before = (w.created || []).length;
  const rec = await w.app.tempVoice.createForMember(w.guild, owner, { typeKey });
  const room = (w.created || []).slice(before).find((ch) => ch.id === rec.channelId);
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
  eq(
    ACTIONS.map((a) => a.action),
    ['close', 'delete'],
    'the room card keeps only what cannot live in the member menu',
  );
  eq(VOICE_ACTIONS.length, 16, 'the settings card carries the rest of the controls');
  w.cleanup();
});

test('tempvoice spec: opening a room as a type applies that type defaults', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner, { typeKey: 'private' });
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

test('tempvoice spec: the panel is his reference shape - title, invite line, trigger line, banner, four menus', async () => {
  const w = await newWorld();
  const panelCh = w.ch('tempVoicePanel');
  const panel = await w.app.tempVoice.ensurePanelChannel();
  const json = JSON.stringify(panel.message.components[0].toJSON());
  // 1. the system name with its emoji
  assert(json.includes('Temp Voice System'), 'the panel names the system');
  assert(json.includes(w.config.emojis.voice), 'the title carries the voice emoji');
  // 2. the bold line that invites the member in
  assert(json.includes('**') && json.includes('Join your own voice channel'), 'the second line invites the member in');
  // 3. the small grey line that explains the trigger channel, named as a mention
  assert(json.includes('-# '), 'the trigger line is the small grey line');
  assert(
    json.includes(`<#${w.ch('tempVoiceCreator').id}>`),
    'the grey line names the trigger channel as a real mention',
  );
  // 4. the banner filling the card
  eq(w.lastSent(panelCh.id).payload.files?.length || 0, 1, 'the banner file rides with the panel');
  assert(json.includes('attachment://glory-banner.jpg'), 'the banner is referenced from the card, not hotlinked');
  // 5. a full-width menu per group, each labelled with what it holds
  eq((json.match(/"custom_id":"tvp:/g) || []).length, 4, 'four group menus');
  eq(
    PANEL_GROUPS.map((g) => g.placeholder),
    ['Access & privacy', 'Channel settings', 'People & access', 'Moderation & ownership'],
    'the four groups are his, in his order',
  );
  for (const group of PANEL_GROUPS) assert(json.includes(group.placeholder), `${group.key} is labelled`);
  const values = (json.match(/"value":"[a-z]+"/g) || []).map((v) => v.slice('"value":'.length + 1, -1));
  eq(
    values,
    ['privacy', 'hide', 'invite', 'name', 'limit', 'bitrate', 'trusted', 'block', 'kick', 'transferown', 'claim'],
    'the eleven controls sit inside the menus, in his order',
  );
  assert(!json.includes('"custom_id":"tv:'), 'the panel carries no control buttons');
  assert(!json.includes('"custom_id":"tvtype"'), 'the panel carries no room-type menu');
  assert(json.includes('"custom_id":"tvcreate"'), 'the one button on the panel opens a room');
  assert(json.includes('Create Room'), 'and it says what it does');
  const count = countComponents(panel.message.components[0].toJSON());
  assert(count <= 40, `the panel fits 40 components (${count})`);
  for (const group of PANEL_GROUPS) {
    for (const def of group.options) {
      assert(w.config.emojis[def.emojiKey], `${def.action} uses a configured emoji`);
      assert(def.emojiKey.startsWith('tv'), `${def.action} uses a tv emoji (${def.emojiKey})`);
      assert(!/[\u0600-\u06FF]/.test(def.label({})), `${def.action} label is English`);
      assert(!/[\u0600-\u06FF]/.test(def.description({})), `${def.action} description is English`);
    }
  }

  // One press, the default room type, and the panel is inside the room.
  const owner = makeOwner(w, '100000000000000202', 'PickerOwner');
  owner.voice.channelId = w.voiceChannel.id;
  const i = w.interaction('button', {
    customId: 'tvcreate',
    user: owner.user,
    member: owner,
    channel: panelCh,
  });
  await act(w, i);
  const room = (w.created || []).filter((ch) => ch.createOpts?.type === 2).pop();
  assert(room, 'one press creates a room');
  const rec = w.app.tempVoice.getRecord(room.id);
  eq(rec.typeKey, types(w.app)[0].key, 'the room opens as the default type');
  eq(rec.ownerId, owner.id, 'the presser owns it');
  assert(rec.panelMessageId, 'its card is posted inside the room');
  assert(rec.controlPanelMessageId, 'and the panel is posted inside the room too');

  // Pressing it without being in voice names the trigger channel as a mention.
  const stray = w.makeMember('100000000000000227', { name: 'NoVoice' });
  const j = w.interaction('button', {
    customId: 'tvcreate',
    user: stray.user,
    member: stray,
    channel: panelCh,
  });
  await act(w, j);
  assert(j.last().content.includes(`<#${j.last().content.match(/\d{15,}/)?.[0] || ''}>`) || /<#\d+>/.test(j.last().content), 'the reply carries a channel link');
  eq(
    j
      .last()
      .content.replace(/<#[0-9]+>/g, '')
      .match(/\d{15,}/),
    null,
    'and prints no bare channel id',
  );
  w.cleanup();
});

test('tempvoice spec: the panel is posted inside the room too, and only the owner drives it from there', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  const rec = () => w.app.tempVoice.getRecord(room.id);
  const posted = room.messageStore.get(rec().controlPanelMessageId);
  assert(posted && !posted.deleted, 'the panel is a real message in the room chat');
  const panelJson = () =>
    JSON.stringify(posted.edits?.at(-1)?.components?.[0]?.toJSON() || posted.components[0].toJSON());
  assert(panelJson().includes('tvp:access'), 'the room panel carries the four group menus');
  assert(panelJson().includes('Temp Voice System'), 'and the same title as the panel channel');

  // A member who does not own the room is refused, exactly as on the buttons.
  const guest = w.makeMember('100000000000000228', { name: 'PanelGuest' });
  const press = (member, group, value, channel = room) =>
    w.interaction('select', {
      customId: `tvp:${group}`,
      values: [value],
      user: member.user,
      member,
      channel,
      message: channel === room ? posted : undefined,
    });
  let i = await press(guest, 'access', 'privacy');
  await act(w, i);
  assert(i.last().content.includes('Only the room owner'), 'a stranger pressing the panel is refused');
  eq(rec().locked, false, 'and the room did not change');

  // The owner locks the room from the panel in the room, and the same message
  // is edited to say what the next press does.
  i = await press(owner, 'access', 'privacy');
  await act(w, i);
  eq(rec().locked, true, 'the owner locks the room from the panel');
  assert(panelJson().includes('Unlock Room'), 'the panel now offers to open it again');

  // Rename and bitrate reach the same paths the buttons use.
  i = await press(owner, 'channel', 'name');
  await act(w, i);
  eq(i.last().type, 'modal', 'Rename opens its modal from the panel');
  i = await press(owner, 'channel', 'bitrate');
  await act(w, i);
  assert(
    JSON.stringify(i.last().components || []).includes(`tvbitrate:${room.id}`),
    'the bitrate option opens the quality list',
  );

  // The panel channel acts on the room the presser owns.
  const panelCh = w.ch('tempVoicePanel');
  i = await press(owner, 'access', 'hide', panelCh);
  await act(w, i);
  eq(rec().hidden, true, 'the same menu in the panel channel controls the presser own room');

  // A guest standing in a room whose owner left can take it over.
  const squatter = w.makeMember('100000000000000229', { name: 'Squatter' });
  squatter.voice.channelId = room.id;
  owner.voice.channelId = null;
  i = await press(squatter, 'ownership', 'claim');
  await act(w, i);
  eq(rec().ownerId, squatter.id, 'claim from the panel hands the room over once the owner is gone');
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
  assert(i.last().content.includes('Muted'), 'the owner is told what happened');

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
  const voiceCard = actionsCard(w, room);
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
  assert(chatLabel('none') === 'Hidden', 'the absent mode has its label');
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

test('tempvoice spec: staff can join a locked room but cannot change it - only the owner can', async () => {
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
  assert(i.last().content.includes('Only the room owner'), 'the refusal explains why');

  // Staff are refused too: the room belongs to its owner, not to the server.
  i = press(w, room, 'name', w.admin);
  await act(w, i);
  eq(i.last().type, 'reply', 'staff are refused the control modal');
  assert(i.last().content.includes('Only the room owner'), 'and told the same thing');
  const done = submit(w, room, 'name', w.admin, { value: 'Staff Renamed' });
  await act(w, done);
  assert(room.name !== 'Staff Renamed', 'and nothing changed');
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
  assert(json.includes('### Warning'), 'the warning uses the heading');
  assert(json.includes('tvsetup:restore'), 'the warning carries the restore button');
  assert(json.includes('Log room'), 'the warning names the missing room');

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

// ----- the rebuilt room panel -------------------------------------------

// Every object that carries a component type, nested ones included: what
// Discord counts against a Components V2 message's 40-component budget.
function countComponents(node) {
  let total = 0;
  const walk = (value) => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (typeof value.type === 'number') total += 1;
    if (value.components) walk(value.components);
    if (value.accessory) walk(value.accessory);
  };
  walk(node);
  return total;
}

const roomCard = (w, room) =>
  w.sentTo(room.id).find((s) => JSON.stringify(s.payload.components || []).includes(`tv:close:${room.id}`));
// The house card puts a left-to-right mark in front of its title (cardMessage's
// `## \u200E...`), so the lookups match the title text, not the mark.
const settingsCard = (w, room) =>
  w.sentTo(room.id).find((s) => JSON.stringify(s.payload.components || []).includes('Room Settings'));
const actionsCard = (w, room) =>
  w.sentTo(room.id).find((s) => JSON.stringify(s.payload.components || []).includes('Room actions'));
const cardJson = (entry) => JSON.stringify(entry.payload.components[0].toJSON());

test('tempvoice panel: the room card is the room name, the count, the member list and one member menu', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  const guest = w.makeMember('100000000000000270', { name: 'CardGuest' });
  fillRoom(room, [owner, guest]);
  const rec = w.app.tempVoice.getRecord(room.id);
  rec.limit = 10;
  w.app.tempVoice.saveRecord(rec);
  await w.app.tempVoice.refreshRoomPanel(room, rec);

  const posted = room.messageStore.get(rec.panelMessageId);
  const json = JSON.stringify(posted.edits.at(-1).components[0].toJSON());
  assert(json.includes(rec.name), 'the title is the room name');
  assert(json.includes('2 / 10'), 'the count is members against the limit');
  assert(json.includes('CardGuest'), 'the member list names who is inside');
  // The house row rhythm: one fact per row, label right, value in a pill left.
  for (const label of ['**Owner**', '**Members**', '**Access**', '**Limit**'])
    assert(json.includes(label), `the card carries the ${label.replace(/\*/g, '')} row`);
  assert(/"label":"Owner"/.test(json), 'the owner is a pill');
  assert(/"label":"Member"/.test(json), 'each member carries a role pill');
  assert(/"label":"Everyone"/.test(json), 'and the card states who can get in');
  assert(json.includes(`tvm:${room.id}`), 'one member menu');
  assert(json.includes(`tv:close:${room.id}`) && json.includes(`tv:delete:${room.id}`), 'close and delete stay');
  eq(json.includes('tv:privacy:'), false, 'no wall of room buttons on the card');
  const count = countComponents(posted.edits.at(-1).components[0].toJSON());
  assert(count <= 40, `the card fits 40 components (${count})`);

  // The settings card is the same list card: a row per setting, and one menu
  // for the actions that stay clickable.
  const settings = settingsCard(w, room);
  const settingsJson = cardJson(settings);
  const settingRows = ['Mute All', 'Speakers', 'Chat Mode', 'Lock', 'Hide', 'Region', 'Waiting Room', 'Auto-Delete'];
  for (const label of settingRows) assert(settingsJson.includes(`**${label}**`), `${label} is a row`);
  eq(settingRows.length, 8, 'eight rows: one per concept, nothing duplicated');
  assert(settingsJson.includes('"placeholder":"Bitrate'), 'bitrate states its value in its own menu');
  assert(settingsJson.includes('"placeholder":"Room Type'), 'and so does the room type');
  // Room actions are their own card: every action visible as a button.
  const actionsJson = cardJson(actionsCard(w, room));
  assert(!settingsJson.includes(`tvs:${room.id}`), 'the settings card no longer hides the actions in a menu');
  eq(
    actionsCard(w, room)
      .payload.components[0].toJSON()
      .components.filter((c) => c.type === 1).length,
    4,
    'four rows of actions',
  );
  for (const action of [
    'muteall',
    'joinmuted',
    'speakers',
    'clearspeakers',
    'clearchat',
    'chat',
    'privacy',
    'hide',
    'invite',
    'claim',
    'region',
    'waiting',
    'time',
    'edit',
    'name',
  ])
    assert(actionsJson.includes(`tv:${action}:${room.id}`), `${action} is a button on the actions card`);
  // One row per concept: the menu carries one of each pair, flipped by state.
  assert(!settingsJson.includes('"label":"Unmute All"'), 'mute reads as one action, not two rows');
  assert(!settingsJson.includes(`tv:privacy:${room.id}`), 'no wall of buttons on the settings card');
  assert(settingsJson.includes(`tvbitrate:${room.id}`), 'bitrate keeps its own menu');
  assert(settingsJson.includes(`tvroomtype:${room.id}`), 'and the room type menu');
  const settingsCount = countComponents(settings.payload.components[0].toJSON());
  assert(settingsCount <= 40, `the settings card fits 40 components (${settingsCount})`);
  w.cleanup();
});

test('tempvoice panel: a stranger pressing every control is refused and nothing changes', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  const stranger = w.makeMember('100000000000000221', { name: 'PanelStranger' });
  // The spam limiter is not what this test is about: every press has to reach
  // the room's own permission check.
  w.app.componentLimiter = { check: () => ({ allowed: true }) };
  // The owner is home, so CLAIM has nothing to hand over either.
  fillRoom(room, [owner]);
  const before = JSON.stringify(w.app.tempVoice.getRecord(room.id));
  const overwritesBefore = room.overwriteEdits.length;

  const refused = (i, action) => {
    eq(i.last()?.type, 'reply', `${action} answered the stranger instead of acting`);
    assert(
      /owner|claim|voice channel/.test(i.last().content),
      `${action} refuses for a permission reason, not a throttle (${i.last().content})`,
    );
    assert(!i.responses.some((r) => r.type === 'modal'), `${action} did not open a modal for a stranger`);
    assert(!i.responses.some((r) => r.type === 'update'), `${action} did not edit anything for a stranger`);
  };

  for (const def of [...ACTIONS, ...VOICE_ACTIONS]) {
    const i = press(w, room, def.action, stranger);
    await act(w, i);
    refused(i, def.action);
  }
  for (const [customId, values] of [
    [`tvregion:${room.id}`, ['eu-west']],
    [`tvbitrate:${room.id}`, ['96']],
    [`tvpull:${room.id}`, [stranger.id]],
    [`tvroomtype:${room.id}`, ['event']],
  ]) {
    const i = w.interaction('select', { customId, values, user: stranger.user, member: stranger, channel: room });
    await act(w, i);
    refused(i, customId);
  }
  for (const action of [
    'name',
    'limit',
    'time',
    'trusted',
    'untrust',
    'kick',
    'block',
    'unblock',
    'transfer',
    'edit',
    'speakers',
  ]) {
    const m = submit(w, room, action, stranger, { value: '1' });
    await act(w, m);
    refused(m, `modal ${action}`);
  }

  eq(JSON.stringify(w.app.tempVoice.getRecord(room.id)), before, 'no control changed the room record');
  eq(room.overwriteEdits.length, overwritesBefore, 'no permission overwrite was written for a stranger');
  eq(room.name === 'PanelStranger', false, 'the room was not renamed');
  w.cleanup();
});

test('tempvoice panel: the owner drives every control from the card', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  w.app.componentLimiter = { check: () => ({ allowed: true }) };
  const guest = w.makeMember('100000000000000222', { name: 'PanelGuest' });
  const kicked = [];
  guest.voice.setChannel = async (ch) => {
    guest.voice.channelId = ch.id;
  };
  guest.voice.disconnect = async (reason) => {
    kicked.push(reason);
    guest.voice.channelId = null;
  };
  fillRoom(room, [owner, guest]);
  const rec = () => w.app.tempVoice.getRecord(room.id);

  // Lock / unlock, and the button flips to the action it will take.
  await act(w, press(w, room, 'privacy', owner));
  eq(rec().locked, true, 'lock');
  assert(
    room.overwriteEdits.some((e) => e.id === w.guild.id && e.perms.Connect === false),
    'everyone loses Connect',
  );
  const lastEdit = () => JSON.stringify(actionsCard(w, room).message.edits.at(-1).components[0].toJSON());
  assert(lastEdit().includes('Unlock'), 'the lock button now offers Unlock');
  await act(w, press(w, room, 'privacy', owner));
  eq(rec().locked, false, 'unlock');

  // Hide / show.
  await act(w, press(w, room, 'hide', owner));
  eq(rec().hidden, true, 'hide');
  assert(
    room.overwriteEdits.some((e) => e.id === w.guild.id && e.perms.ViewChannel === false),
    'everyone loses View Channel',
  );
  await act(w, press(w, room, 'hide', owner));
  eq(rec().hidden, false, 'show');

  // Invite answers with the room link.
  let i = press(w, room, 'invite', owner);
  await act(w, i);
  assert(
    i.last().content.includes(`https://discord.com/channels/${w.guild.id}/${room.id}`),
    'invite answers with a link to the room',
  );

  // Rename.
  await act(w, submit(w, room, 'name', owner, { value: 'Fahd Room' }));
  eq(room.name, 'Fahd Room', 'rename');

  // Limit +, limit -, set limit.
  await act(w, press(w, room, 'limitup', owner));
  eq(rec().limit, 2, 'limit + from no limit starts at 2');
  await act(w, press(w, room, 'limitup', owner));
  eq(rec().limit, 3, 'limit + adds one');
  await act(w, press(w, room, 'limitdown', owner));
  eq(rec().limit, 2, 'limit - takes one');
  await act(w, submit(w, room, 'limit', owner, { value: '5' }));
  eq(rec().limit, 5, 'set limit');
  eq(room.userLimit, 5, 'the channel carries the limit');

  // Bitrate.
  i = w.interaction('select', {
    customId: `tvbitrate:${room.id}`,
    values: ['96'],
    user: owner.user,
    member: owner,
    channel: room,
  });
  await act(w, i);
  eq(rec().bitrate, 96, 'bitrate recorded');
  eq(room.bitrate, 96000, 'the channel carries the bitrate');

  // Trust / untrust.
  await act(w, submit(w, room, 'trusted', owner, { value: guest.id }));
  eq(rec().trusted, [guest.id], 'trust');
  await act(w, submit(w, room, 'untrust', owner, { value: guest.id }));
  eq(rec().trusted, [], 'untrust');

  // Block / unblock.
  await act(w, submit(w, room, 'block', owner, { value: guest.id }));
  eq(rec().blocked, [guest.id], 'block');
  await act(w, submit(w, room, 'unblock', owner, { value: guest.id }));
  eq(rec().blocked, [], 'unblock');

  // Kick.
  guest.voice.channelId = room.id;
  await act(w, submit(w, room, 'kick', owner, { value: guest.id }));
  eq(kicked.length, 1, 'kick disconnects the member');

  // Transfer.
  guest.voice.channelId = room.id;
  await act(w, submit(w, room, 'transfer', owner, { value: guest.id }));
  eq(rec().ownerId, guest.id, 'transfer hands the room over');

  // Claim: the owner leaves, someone still inside takes it.
  const claimer = w.makeMember('100000000000000223', { name: 'PanelClaimer' });
  room.members = new Collection([[claimer.id, claimer]]);
  claimer.voice.channelId = room.id;
  guest.voice.channelId = null;
  i = press(w, room, 'claim', claimer);
  await act(w, i);
  eq(rec().ownerId, claimer.id, 'claim takes ownership when the owner has left');
  w.cleanup();
});

test('tempvoice panel: a failure names the real cause instead of "check my permissions"', async () => {
  // Discord's own codes, translated into one line each.
  assert(tvDiag.describe({ code: 50013 }, 'rename').includes('Manage Channels'), '50013 names the permission');
  assert(tvDiag.describe({ code: 50001 }, 'kick').includes('Missing Access'), '50001 says the bot cannot see it');
  assert(tvDiag.describe({ code: 10003 }, 'bitrate').includes('gone'), '10003 says the room is gone');
  assert(tvDiag.describe({ code: 429 }, 'delete').includes('throttling'), 'a rate limit says to wait');
  assert(tvDiag.describe(new Error('boom'), 'hide').includes('boom'), 'anything else carries its own message');

  // The role that is actually in the way, when the bot's top role sits below it.
  const fakeGuild = {
    id: '900000000000000001',
    members: { me: { roles: { highest: { position: 5 } } } },
    roles: {
      cache: new Collection([['900000000000000002', { id: '900000000000000002', name: 'Admin', position: 9 }]]),
    },
  };
  eq(tvDiag.roleAboveBot(fakeGuild, ['900000000000000002']).name, 'Admin', 'the role above the bot is found');
  const hierarchy = tvDiag.describe({ code: 50013 }, 'create', { guild: fakeGuild, roleIds: ['900000000000000002'] });
  assert(hierarchy.includes('Admin') && hierarchy.includes('Move my role above'), 'the hierarchy line names the role');
  eq(tvDiag.roleAboveBot(fakeGuild, []), null, 'no role is above the bot when none is listed');

  // A create that really failed is explained by the preflight, in Arabic.
  const noPerms = await newWorld();
  noPerms.botPerms.delete('ManageChannels');
  noPerms.guild.channels.create = async () => {
    const err = new Error('Missing Permissions');
    err.code = 50013;
    throw err;
  };
  const blockedMember = noPerms.makeMember('100000000000000231', { name: 'NoPerms' });
  blockedMember.voice.channelId = noPerms.ch('tempVoiceCreator').id;
  let i = noPerms.interaction('button', {
    customId: 'tvcreate',
    user: blockedMember.user,
    member: blockedMember,
    channel: noPerms.ch('tempVoicePanel'),
  });
  await act(noPerms, i);
  assert(i.last().content.includes('I am missing'), 'the refusal says what is missing');
  assert(i.last().content.includes('Manage Channels'), 'the refusal names Manage Channels');
  eq((noPerms.created || []).length, 0, 'no channel was created');
  noPerms.cleanup();

  // The preflight never blocks a create that would have worked.
  const doubtful = await newWorld();
  doubtful.botPerms.delete('ManageChannels');
  const doubtfulMember = doubtful.makeMember('100000000000000233', { name: 'Doubtful' });
  doubtfulMember.voice.channelId = doubtful.ch('tempVoiceCreator').id;
  i = doubtful.interaction('button', {
    customId: 'tvcreate',
    user: doubtfulMember.user,
    member: doubtfulMember,
    channel: doubtful.ch('tempVoicePanel'),
  });
  await act(doubtful, i);
  assert(
    (doubtful.created || []).some((ch) => ch.createOpts?.type === 2),
    'a doubtful preflight still attempts the create',
  );
  doubtful.cleanup();

  // Discord refusing the create itself is translated the same way.
  const createFails = await newWorld();
  createFails.guild.channels.create = async () => {
    const err = new Error('Missing Permissions');
    err.code = 50013;
    throw err;
  };
  const member = createFails.makeMember('100000000000000232', { name: 'CreateFails' });
  member.voice.channelId = createFails.ch('tempVoiceCreator').id;
  i = createFails.interaction('button', {
    customId: 'tvcreate',
    user: member.user,
    member,
    channel: createFails.ch('tempVoicePanel'),
  });
  await act(createFails, i);
  assert(i.last().content.includes('Manage Channels'), 'a refused create names Manage Channels');
  createFails.cleanup();

  // A refused overwrite does not leave the record claiming the new state.
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  w.app.componentLimiter = { check: () => ({ allowed: true }) };
  room.permissionOverwrites.edit = async () => {
    const err = new Error('Missing Permissions');
    err.code = 50013;
    throw err;
  };
  i = press(w, room, 'hide', owner);
  await act(w, i);
  assert(i.last().content.includes('Manage Channels'), 'a refused overwrite names the permission');
  eq(w.app.tempVoice.getRecord(room.id).hidden, false, 'the room is not recorded as hidden');

  // A refused channel edit says which action failed and why.
  room.edit = async () => {
    const err = new Error('Missing Permissions');
    err.code = 50013;
    throw err;
  };
  i = w.interaction('select', {
    customId: `tvbitrate:${room.id}`,
    values: ['96'],
    user: owner.user,
    member: owner,
    channel: room,
  });
  await act(w, i);
  assert(i.last().content.includes('bitrate'), 'the bitrate refusal names the action');
  assert(i.last().content.includes('Manage Channels'), 'and the permission behind it');
  w.cleanup();
});

test('tempvoice panel: the card is a real message in the room, follows every state change, and is re-posted after a restart', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  w.app.componentLimiter = { check: () => ({ allowed: true }) };
  const rec = () => w.app.tempVoice.getRecord(room.id);
  const cards = () =>
    w.sentTo(room.id).filter((s) => JSON.stringify(s.payload.components || []).includes(`tv:close:${room.id}`));

  // Posted as a real message in the room's own chat, and the record points at it.
  eq(cards().length, 1, 'the room card is posted in the room chat');
  const posted = room.messageStore.get(rec().panelMessageId);
  assert(posted && !posted.deleted, 'the record points at the posted card');
  const lastEdit = () =>
    JSON.stringify(room.messageStore.get(rec().voicePanelMessageId).edits.at(-1).components[0].toJSON());
  const actionsEdit = () =>
    JSON.stringify(room.messageStore.get(rec().actionsMessageId).edits.at(-1).components[0].toJSON());

  // The buttons act on this posted card.
  const pressOnCard = (action, member) =>
    w.interaction('button', {
      customId: `tv:${action}:${room.id}`,
      user: member.user,
      member,
      channel: room,
      message: posted,
    });
  await act(w, pressOnCard('privacy', owner));
  eq(rec().locked, true, 'a press on the posted card locks the room');

  assert(actionsEdit().includes('Unlock'), 'the actions card shows the new lock state');

  // Every state change edits that same message instead of posting another.
  await act(w, press(w, room, 'hide', owner));
  assert(actionsEdit().includes('Show'), 'the card shows the new visibility state');
  await act(w, press(w, room, 'limitup', owner));
  const roomCard = () => JSON.stringify(posted.edits.at(-1).components[0].toJSON());
  assert(roomCard().includes(' / 2'), 'the room card shows the new limit');
  await act(w, press(w, room, 'privacy', owner));
  eq(rec().locked, false, 'unlock from the same card');
  const bitrate = w.interaction('select', {
    customId: `tvbitrate:${room.id}`,
    values: ['96'],
    user: owner.user,
    member: owner,
    channel: room,
    message: posted,
  });
  await act(w, bitrate);
  assert(lastEdit().includes('96 kbps'), 'the card shows the new bitrate');

  // Ownership moving is a state change like any other.
  const next = w.makeMember('100000000000000224', { name: 'NextOwner' });
  next.voice.channelId = room.id;
  await act(w, submit(w, room, 'transfer', owner, { value: next.id }));
  eq(rec().ownerId, next.id, 'ownership moved');
  assert(roomCard().includes('NextOwner'), 'the posted card names the new owner');
  eq(cards().length, 1, 'all of that edited one card instead of posting more');

  // Restart with the message gone: boot re-posts a live card, not dead buttons.
  await posted.delete();
  await w.app.tempVoice.restoreTimers();
  const reposted = cards().at(-1);
  eq(rec().panelMessageId, reposted.message.id, 'the record points at the re-posted card');
  assert(reposted.message.id !== posted.id, 'a fresh message replaced the dead one');
  assert(!reposted.message.deleted, 'the re-posted card is live');

  const stranger = w.makeMember('100000000000000225', { name: 'AfterRestart' });
  const i = press(w, room, 'privacy', stranger);
  await act(w, i);
  assert(/owner/.test(i.last().content), 'a stranger is still refused on the re-posted card');
  eq(rec().locked, false, 'and nothing changed');
  w.cleanup();
});

test('tempvoice panel: INVITE answers with the room link and still pulls members out of the waiting room', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  w.app.componentLimiter = { check: () => ({ allowed: true }) };
  // The waiting room the private preset relies on.
  await act(w, press(w, room, 'waiting', owner));
  const waitingId = w.app.tempVoice.getRecord(room.id).waitingRoomId;
  assert(waitingId, 'the waiting room exists');
  const guest = w.makeMember('100000000000000226', { name: 'WaitingGuest' });
  guest.voice.setChannel = async (ch) => {
    guest.voice.channelId = ch.id;
  };
  const waitingChannel = w.guild.channels.cache.get(waitingId);
  waitingChannel.members = new Collection([[guest.id, guest]]);
  guest.voice.channelId = waitingId;

  const i = press(w, room, 'invite', owner);
  await act(w, i);
  assert(
    i.last().content.includes(`https://discord.com/channels/${w.guild.id}/${room.id}`),
    'invite answers with a link to the room',
  );
  const menu = i.last().components?.[0]?.components?.[0];
  eq(menu?.data?.custom_id, `tvpull:${room.id}`, 'the same press offers the member waiting outside');

  const pull = w.interaction('select', {
    customId: `tvpull:${room.id}`,
    values: [guest.id],
    user: owner.user,
    member: owner,
    channel: room,
  });
  await act(w, pull);
  eq(guest.voice.channelId, room.id, 'the waiting member is pulled into the room');
  w.cleanup();
});

test('tempvoice panel: the room type menu lives in the room and only the owner can switch it', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  w.app.componentLimiter = { check: () => ({ allowed: true }) };
  const rec = () => w.app.tempVoice.getRecord(room.id);
  const pick = (member, key) =>
    w.interaction('select', {
      customId: `tvroomtype:${room.id}`,
      values: [key],
      user: member.user,
      member,
      channel: room,
    });
  eq(rec().typeKey, 'public', 'the room starts on the default type');

  // A trusted member cannot switch it, let alone a stranger.
  const trusted = w.makeMember('100000000000000228', { name: 'TrustedMember' });
  rec().trusted = [trusted.id];
  w.app.tempVoice.saveRecord(rec());
  let i = pick(trusted, 'event');
  await act(w, i);
  eq(rec().typeKey, 'public', 'a trusted member cannot switch the type');
  assert(i.last().content.includes('room owner'), 'and is told the owner does it');

  // The owner can, and the preset lands on the room he is standing in.
  i = pick(owner, 'event');
  await act(w, i);
  eq(rec().typeKey, 'event', 'the owner switched the type');
  eq(rec().joinMuted, true, 'the event preset applies join-muted');
  // The reply names the type by the label in his own config, which is Arabic.
  assert(i.last().content.includes(typeByKey(w.app, 'event').label), `the reply names the new type: ${i.last().content}`);

  // A locked preset applies its lock, limit and chat mode too.
  i = pick(owner, 'private');
  await act(w, i);
  eq(rec().typeKey, 'private', 'private picked');
  eq(rec().locked, true, 'the private preset locks the room');
  eq(rec().limit, 5, 'and applies its limit');
  eq(rec().chatMode, 'locked', 'and its chat mode');
  assert(rec().waitingRoomId, 'and its waiting room');

  // The posted card follows the switch.
  const panelMsg = room.messageStore.get(rec().voicePanelMessageId);
  const lastEdit = JSON.stringify(panelMsg.edits.at(-1).components[0].toJSON());
  assert(lastEdit.includes(typeByKey(w.app, 'private').label), 'the type menu shows the new type');
  const actionsEdit = JSON.stringify(room.messageStore.get(rec().actionsMessageId).edits.at(-1).components[0].toJSON());
  assert(actionsEdit.includes('Unlock'), 'and the lock the preset applied');
  w.cleanup();
});

test('tempvoice: the press moves the member into the new room, and a refused move is reported not claimed', async () => {
  const w = await newWorld();
  const panelCh = w.ch('tempVoicePanel');
  await w.app.tempVoice.ensurePanelChannel();
  w.app.componentLimiter = { check: () => ({ allowed: true }) };

  // Sitting in any voice channel: one press, the room exists, the member is in
  // it - the voice state moved, not just a channel made.
  const owner = w.makeMember('100000000000000242', { name: 'MovedOwner' });
  owner.voice.channelId = w.voiceChannel.id;
  owner.voice.setChannel = async (ch) => {
    owner.voice.channelId = ch.id;
  };
  let i = w.interaction('button', { customId: 'tvcreate', user: owner.user, member: owner, channel: panelCh });
  await act(w, i);
  const room = (w.created || []).filter((ch) => ch.createOpts?.type === 2).pop();
  assert(room, 'the press opened a room');
  eq(owner.voice.channelId, room.id, 'and the presser voice state is in the new room');
  eq(w.app.tempVoice.getRecord(room.id).ownerId, owner.id, 'they own it');
  assert(i.last().content.includes('you are in it'), 'the reply says they are inside it');

  // Discord refuses the move (missing Move Members): the room is still made,
  // and the reply says the move failed instead of claiming it worked.
  const stuck = w.makeMember('100000000000000243', { name: 'StuckOwner' });
  stuck.voice.channelId = w.voiceChannel.id;
  stuck.voice.setChannel = async () => {
    const err = new Error('Missing Permissions');
    err.code = 50013;
    throw err;
  };
  i = w.interaction('button', { customId: 'tvcreate', user: stuck.user, member: stuck, channel: panelCh });
  await act(w, i);
  const stuckRoom = (w.created || []).filter((ch) => ch.createOpts?.type === 2).pop();
  assert(stuckRoom && stuckRoom.id !== room.id, 'the room is built anyway');
  eq(stuck.voice.channelId, w.voiceChannel.id, 'the member did not move');
  assert(i.last().content.includes('could not move you'), `the refusal is reported: ${i.last().content}`);
  eq(i.last().content.includes('you are in it'), false, 'and the reply never claims they are inside');
  w.cleanup();
});

test('tempvoice: rooms are named Glory TempVc #N from one place, and the rename suggestion uses it', async () => {
  const w = await newWorld();
  // One pattern, one place: the prefix and the room's number.
  eq(roomNameFor(w.guild), 'Glory TempVc #1', 'prefix + number');
  eq(roomNameFor(w.guild, { index: 7 }), 'Glory TempVc #7', 'the number follows the counter');
  eq(
    roomNameFor(w.guild, { index: 2, member: { displayName: 'Fahd' } }),
    'Glory TempVc #2 Fahd',
    'a per-member variant keeps the shape',
  );

  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  eq(room.createOpts.name, 'Glory TempVc #1', 'the first room is #1');
  const owner2 = makeOwner(w, '100000000000000229', 'SecondOwner');
  const room2 = await createRoom(w, owner2);
  eq(room2.createOpts.name, 'Glory TempVc #2', 'the counter moves on');

  // The rename modal suggests the room's own name, which carries the pattern.
  const modal = press(w, room, 'name', owner);
  await act(w, modal);
  const field = modal.last().modal.components[0].components[0].data;
  eq(field.placeholder, 'Glory TempVc #1', 'the rename suggestion is the pattern');
  w.cleanup();
});

test('tempvoice: CREATE VOICE is the only thing that moves anyone, and the second press does the move', async () => {
  const w = await newWorld();
  const panelCh = w.ch('tempVoicePanel');
  const creator = w.ch('tempVoiceCreator');
  await w.app.tempVoice.ensurePanelChannel();
  w.app.componentLimiter = { check: () => ({ allowed: true }) };

  // A plain join with no press creates nothing and moves nobody.
  const quiet = w.makeMember('100000000000000240', { name: 'JustJoining' });
  let moved = null;
  quiet.voice.setChannel = async (ch) => {
    moved = ch.id;
    quiet.voice.channelId = ch.id;
  };
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: quiet, channelId: null },
    { guild: w.guild, member: quiet, channelId: creator.id },
  );
  eq(moved, null, 'joining the trigger does not move anyone');
  eq((w.created || []).length, 0, 'and opens no room');
  eq(quiet.voice.channelId, null, 'the member stays exactly where they were');

  // First press, not in voice: the room is built and the reply asks for the
  // trigger plus a second press. Nothing is moved.
  const owner = w.makeMember('100000000000000241', { name: 'Presser' });
  owner.voice.setChannel = async (ch) => {
    moved = ch.id;
    owner.voice.channelId = ch.id;
  };
  let i = w.interaction('button', { customId: 'tvcreate', user: owner.user, member: owner, channel: panelCh });
  await act(w, i);
  const room = (w.created || []).filter((ch) => ch.createOpts?.type === 2).pop();
  assert(room, 'the room is built even before they are in voice');
  eq(w.app.tempVoice.getRecord(room.id).ownerId, owner.id, 'the presser owns it');
  assert(i.last().content.includes(`<#${room.id}>`), 'the reply carries the link to the new room');
  assert(
    i.last().content.includes('not in a voice channel'),
    'and says why it could not move them instead of promising a move',
  );
  eq(
    i
      .last()
      .content.replace(/<#[0-9]+>/g, '')
      .match(/\d{15,}/),
    null,
    'with no bare channel id anywhere',
  );
  eq(moved, null, 'the first press moves nobody either');

  // They join the trigger: still no move.
  await w.app.tempVoice.handleVoiceState(
    { guild: w.guild, member: owner, channelId: null },
    { guild: w.guild, member: owner, channelId: creator.id },
  );
  eq(moved, null, 'joining after the press still does not move them');
  eq((w.created || []).filter((ch) => ch.createOpts?.type === 2).length, 1, 'and opens no second room');

  // The second press does the move, into the room they already own.
  owner.voice.channelId = creator.id;
  i = w.interaction('button', { customId: 'tvcreate', user: owner.user, member: owner, channel: panelCh });
  await act(w, i);
  eq(moved, room.id, 'the second press moves them into their room');
  assert(/Moved you into your room/.test(i.last().content), `and the reply says they were moved: ${i.last().content}`);
  eq((w.created || []).filter((ch) => ch.createOpts?.type === 2).length, 1, 'reusing the room, not opening another');

  // And pressing again while already inside just says so.
  i = w.interaction('button', { customId: 'tvcreate', user: owner.user, member: owner, channel: panelCh });
  await act(w, i);
  assert(i.last().content.includes('already in your room'), 'already inside is reported, not repeated');
  w.cleanup();
});

test('tempvoice: every overwrite states its type, and an uncached member still gets a room', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const before = (w.created || []).length;
  const rec = await w.app.tempVoice.createForMember(w.guild, owner);
  const room = (w.created || []).slice(before).find((ch) => ch.id === rec.channelId);
  assert(room, 'the room is created');
  const overwrites = room.createOpts.permissionOverwrites;
  assert(overwrites.length > 0, 'the room carries overwrites');
  for (const overwrite of overwrites) {
    eq(typeof overwrite.type, 'number', `overwrite ${overwrite.id} states its type`);
  }
  eq(
    overwrites.some((o) => o.id === w.guild.id && o.type === 0),
    true,
    '@everyone is a role overwrite',
  );
  eq(
    overwrites.some((o) => o.id === owner.id && o.type === 1),
    true,
    'the owner is a member overwrite',
  );

  // A member the bot has never cached, and cannot even fetch: the create path
  // must not throw, and the owner still gets their own overwrite.
  const ghost = makeOwner(w, '100000000000000250', 'GhostOwner');
  w.guild.members.cache.delete(ghost.id);
  w.guild.members.fetch = async () => {
    const err = new Error('Unknown Member');
    err.code = 10007;
    throw err;
  };
  const beforeGhost = (w.created || []).length;
  const ghostRec = await w.app.tempVoice.createForMember(w.guild, ghost);
  const ghostRoom = (w.created || []).slice(beforeGhost).find((ch) => ch.id === ghostRec.channelId);
  assert(ghostRoom, 'the room is created for a member nobody has cached');
  for (const overwrite of ghostRoom.createOpts.permissionOverwrites) {
    eq(typeof overwrite.type, 'number', 'an uncached member overwrite still states its type');
  }
  eq(
    ghostRoom.createOpts.permissionOverwrites.some((o) => o.id === ghost.id && o.type === 1),
    true,
    'the owner keeps access to the room built for them',
  );

  // Editing an overwrite for that member does not throw either.
  const ok = await w.app.tempVoice.setOverwrite(ghostRoom, ghost.id, { Connect: true }, 'member');
  eq(ok, true, 'the overwrite is written without a cached member');
  eq(
    ghostRoom.overwriteEdits.some((e) => e.id === ghost.id),
    true,
    'and it lands on the channel',
  );
  w.cleanup();
});

test('tempvoice panel: every emoji is an application emoji resolved by name, and a missing one falls back to none', async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);

  // First: every id this panel can print is a real application emoji.
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'application-emojis.json'), 'utf8'));
  const known = new Set((doc.emojis || []).map((e) => String(e.id)));
  for (const [key, id] of Object.entries(w.config.emojis)) {
    assert(known.has(String(id)), `config emoji ${key} (${id}) is in the application emoji set`);
  }

  // The panel's emojis carry their name, which is what makes an application
  // emoji render; an id alone is the empty box he was looking at.
  const json = JSON.stringify(roomCard(w, room).payload.components[0].toJSON());
  const emojiObjects = json.match(/"emoji":\{[^}]*\}/g) || [];
  assert(emojiObjects.length > 0, 'the room card carries emojis');
  for (const raw of emojiObjects) {
    const emoji = JSON.parse(raw.slice('"emoji":'.length));
    assert(emoji.name, `every emoji carries its name (${raw})`);
  }

  // The panel title and its menus carry the bot's emoji, by name.
  const lobby = await w.app.tempVoice.buildPanel(null, { lobby: true });
  const lobbyJson = JSON.stringify(lobby.components[0].toJSON());
  const voiceId = w.config.emojis.voice;
  assert(lobbyJson.includes(`:${voiceId}>`), 'the panel title carries the bot emoji token');
  assert(lobbyJson.includes('Temp Voice System'), 'with the title');
  const firstOption = lobby.components[0].toJSON().components.find((c) => c.type === 1).components[0].options[0];
  assert(firstOption.emoji && firstOption.emoji.name, 'the menu options carry the named emoji');

  // A configured id that is not in the application set is dropped, not sent raw.
  w.config.emojis.tvName = '999999999999999999';
  const stale = await w.app.tempVoice.buildPanel(room.id);
  const staleJson = JSON.stringify(stale.components[0].toJSON());
  assert(!staleJson.includes('999999999999999999'), 'an unknown emoji id never reaches the card');
  // An emoji whose name is not in the set leaves the label bare rather than
  // rendering an empty box: the Rename button simply has no emoji.
  const staleEmojiApp = w.app;
  staleEmojiApp.config.emojis.tvName = '999999999999999999';
  const staleActions = (await w.app.tempVoice.buildActionsPanel(room.id)).components[0].toJSON();
  const renameButton = staleActions.components
    .filter((c) => c.type === 1)
    .flatMap((row) => row.components || [])
    .find((b) => b.label === 'Rename');
  eq(renameButton.emoji, undefined, 'the button simply has no emoji');
  w.cleanup();
});

test('tempvoice: a failed create says which permission is missing, where, and what Discord answered', async () => {
  const w = await newWorld();
  // A category that denies Manage Channels while the guild grants it: the case
  // that "should" work and does not.
  const cat = w.makeChannel('600000000000000901', { name: 'VV', type: 4 });
  w.config.channels.tempVoicePanel = cat.id;
  const me = w.guild.members.me;
  const realPermissionsIn = me.permissionsIn;
  me.permissionsIn = (channel) => (channel && channel.id === cat.id ? { has: () => false } : realPermissionsIn());
  w.guild.channels.create = async () => {
    const err = new Error('Missing Permissions');
    err.code = 50013;
    err.status = 403;
    err.rawError = { message: 'Missing Permissions', code: 50013 };
    throw err;
  };

  const member = w.makeMember('100000000000000260', { name: 'CreateBlocked' });
  member.voice.channelId = w.voiceChannel.id;
  const i = w.interaction('button', {
    customId: 'tvcreate',
    user: member.user,
    member,
    channel: w.ch('tempVoicePanel'),
  });
  await act(w, i);
  const answer = i.last().content;

  // Which permission, and where.
  assert(answer.includes('Manage Channels'), 'the answer names Manage Channels');
  assert(answer.includes('category "VV"'), 'and names the category');
  assert(answer.includes(cat.id), 'with its id');
  assert(answer.includes('denies'), 'and says the category is what denies it');
  // And what Discord itself said.
  assert(answer.includes('50013'), 'the Discord error code is shown');
  assert(answer.includes('403'), 'the HTTP status is shown');
  assert(answer.includes('Missing Permissions'), 'the raw message is shown');
  assert(answer.includes('create the room'), 'and the action that failed');

  // The preflight on its own reports every missing permission, each with a scope.
  const pre = tvDiag.preflightCreate(w.guild, cat.id, { roleIds: [] });
  eq(pre.ok, false, 'the preflight fails');
  eq(pre.problems.length, 4, 'View Channel, Connect, Manage Channels and Manage Roles');
  assert(
    pre.problems.every((p) => p.line.includes('category "VV"')),
    'every problem says it is the category',
  );

  // A guild that grants everything and a category that is fine: nothing reported.
  me.permissionsIn = realPermissionsIn;
  eq(tvDiag.preflightCreate(w.guild, cat.id, { roleIds: [] }).ok, true, 'a healthy setup reports nothing');

  // The detail line is what carries the raw error.
  const line = tvDiag.detail(
    { code: 50013, status: 403, message: 'Missing Permissions' },
    { target: 'category "VV" (1)', action: 'create' },
  );
  for (const part of ['50013', '403', 'Missing Permissions', 'category', 'create the room']) {
    assert(line.includes(part), `the detail line carries ${part}`);
  }
  w.cleanup();
});

run('tempvoice spec tests');

test("tempvoice panel: the member menu opens one member's actions, and a stranger is refused there too", async () => {
  const w = await newWorld();
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  const guest = w.makeMember('100000000000000280', { name: 'MenuGuest' });
  guest.voice.channelId = room.id;
  guest.voice.serverMute = false;
  const calls = fillRoom(room, [owner, guest]);
  const rec = () => w.app.tempVoice.getRecord(room.id);
  await w.app.tempVoice.refreshPanels(room, rec());

  // The card carries one menu, listing the people who are actually inside.
  const posted = room.messageStore.get(rec().panelMessageId);
  const cardJson = posted.edits.at(-1).components[0].toJSON();
  const select = cardJson.components.flatMap((c) => c.components || []).find((c) => c.type === 3);
  assert(select, 'the card carries a member menu');
  eq(select.custom_id, `tvm:${room.id}`, 'one menu for the room');
  eq(select.options.map((o) => o.value).sort(), [owner.id, guest.id].sort(), 'everyone in the room is listed');
  assert(
    select.options.every((o) => o.label),
    'each option shows a member name',
  );

  // Picking a member answers with that member's actions, privately.
  const menu = (member, picked) =>
    w.interaction('select', {
      customId: `tvm:${room.id}`,
      values: [picked],
      user: member.user,
      member,
      channel: room,
      message: posted,
    });
  let i = menu(owner, guest.id);
  await act(w, i);
  const answer = i.last();
  eq(answer.flags, 64, 'the member actions are ephemeral');
  assert(answer.content.includes(`<@${guest.id}>`), 'the answer names the member');
  const row = JSON.stringify(answer.components);
  for (const action of ['kick', 'mute', 'transfer', 'trusted', 'block']) {
    assert(row.includes(`tva:${action}:${room.id}:${guest.id}`), `${action} is offered for that member`);
  }

  // A stranger cannot open the menu at all.
  const stranger = w.makeMember('100000000000000281', { name: 'MenuStranger' });
  i = menu(stranger, guest.id);
  await act(w, i);
  assert(/owner/.test(i.last().content), 'a stranger is refused the member menu');
  eq(i.last().components, undefined, 'and gets no action buttons');

  // The owner can act on that member: mute, unmute, kick.
  const actOn = (action, member = owner) =>
    w.interaction('button', {
      customId: `tva:${action}:${room.id}:${guest.id}`,
      user: member.user,
      member,
      channel: room,
      message: posted,
    });
  i = actOn('mute');
  await act(w, i);
  assert(
    calls.some(([id, kind, value]) => id === guest.id && kind === 'mute' && value === true),
    'mute silences the member',
  );
  guest.voice.serverMute = true;
  i = actOn('mute');
  await act(w, i);
  assert(
    calls.some(([id, kind, value]) => id === guest.id && kind === 'mute' && value === false),
    'the same control unmutes once they are muted',
  );
  guest.voice.disconnect = async () => {
    guest.voice.channelId = null;
  };
  i = actOn('kick');
  await act(w, i);
  eq(guest.voice.channelId, null, 'kick disconnects the member');

  // Trust and block are member actions too, and they follow the room's state.
  i = actOn('trusted');
  await act(w, i);
  eq(rec().trusted, [guest.id], 'trust from the member menu');
  i = actOn('block');
  await act(w, i);
  eq(rec().blocked, [guest.id], 'block from the member menu');
  eq(rec().trusted, [], 'blocking drops the trust');
  i = actOn('unblock');
  await act(w, i);
  eq(rec().blocked, [], 'unblock');
  i = actOn('untrust');
  await act(w, i);
  eq(rec().trusted, [], 'untrust');

  // A stranger cannot use a member action either.
  guest.voice.channelId = room.id;
  i = actOn('kick', stranger);
  await act(w, i);
  assert(/owner/.test(i.last().content), 'a stranger is refused the member action');
  eq(guest.voice.channelId, room.id, 'and nothing happens');
  w.cleanup();
});

test('tempvoice panel: a member row lays out the same way whatever the name is', async () => {
  const w = await newWorld();
  const owner = makeOwner(w, '100000000000000201', 'فهد');
  const room = await createRoom(w, owner);
  const arabic = owner; // the owner is the Arabic name in this list
  const latin = w.makeMember('100000000000000291', { name: 'Mostafa' });
  const emoji = w.makeMember('100000000000000292', { name: '🔥 Star' });
  room.members = new Collection([
    [arabic.id, arabic],
    [latin.id, latin],
    [emoji.id, emoji],
  ]);
  const rec = w.app.tempVoice.getRecord(room.id);
  rec.limit = 10;
  w.app.tempVoice.saveRecord(rec);
  const json = (await w.app.tempVoice.buildPanel(room.id)).components[0].toJSON();

  // Every member row: name in the label position, role pill after it, and the
  // label forced left to right so an Arabic name cannot mirror the row.
  const rows = json.components.filter((c) => c.type === 9 && c.accessory && c.accessory.type === 2);
  const memberRows = rows.filter((c) => ['Owner', 'Admin', 'Member'].includes(c.accessory.label));
  eq(memberRows.length, 3, 'one row per member');
  for (const [name, row] of [
    ['فهد', memberRows.find((r) => r.accessory.label === 'Owner')],
    ['Mostafa', memberRows.find((r) => r.components[0].content.includes('Mostafa'))],
    ['🔥 Star', memberRows.find((r) => r.components[0].content.includes('Star'))],
  ]) {
    assert(row, `${name} has a member row`);
    const label = row.components[0].content;
    assert(label.startsWith('**\u200E'), `${name} row is forced left to right`);
    assert(label.includes(name), `${name} sits in the label position`);
    const serialized = JSON.stringify(row);
    assert(
      serialized.indexOf(`"label":"${row.accessory.label}"`) > serialized.indexOf(name),
      `${name}: the role pill follows the name`,
    );
  }
  w.cleanup();
});

test('tempvoice spec: only the room owner changes anything, and only the owner can hand the room over', async () => {
  const w = await newWorld();
  // Many presses in a row: this test is about the gate, not the rate limiter.
  w.app.componentLimiter = { check: () => ({ allowed: true }) };
  const owner = makeOwner(w);
  const room = await createRoom(w, owner);
  const heir = w.makeMember('100000000000000275', { name: 'Heir' });
  heir.voice.channelId = room.id;
  room.members = new Collection([
    [owner.id, owner],
    [heir.id, heir],
  ]);
  const rec = () => w.app.tempVoice.getRecord(room.id);
  const snapshot = () => JSON.stringify({ ...rec(), panelMessageId: null });
  const before = snapshot();

  // Every button action, refused for an admin who is not the owner.
  for (const action of [
    'privacy',
    'hide',
    'invite',
    'muteall',
    'unmuteall',
    'joinmuted',
    'speakers',
    'clearspeakers',
    'chat',
    'clearchat',
    'limitup',
    'limitdown',
    'close',
    'delete',
  ]) {
    const i = press(w, room, action, w.admin);
    await act(w, i);
    assert(
      /Only the room owner/.test(i.last().content || ''),
      `${action} is refused for a non-owner (got: ${JSON.stringify(i.last()).slice(0, 120)})`,
    );
  }

  // Every modal action, refused the same way.
  for (const action of ['name', 'limit', 'time', 'edit', 'trusted', 'block', 'kick', 'transfer']) {
    const i = submit(w, room, action, w.admin, { value: 'Someone' });
    await act(w, i);
    assert(/Only the room owner/.test(i.last().content || ''), `${action} modal is refused for a non-owner`);
  }

  // The settings menu, the member menu and the member actions too.
  for (const [customId, values] of [
    [`tvs:${room.id}`, ['muteall']],
    [`tvm:${room.id}`, [heir.id]],
  ]) {
    const i = w.interaction('select', { customId, values, user: w.admin.user, member: w.admin, channel: room });
    await act(w, i);
    assert(
      /Only the room owner/.test(i.last()?.content || ''),
      `${customId} is refused for a non-owner (got ${JSON.stringify(i.responses)})`,
    );
  }
  for (const action of ['kick', 'mute', 'transfer', 'trusted', 'block']) {
    const i = w.interaction('button', {
      customId: `tva:${action}:${room.id}:${heir.id}`,
      user: w.admin.user,
      member: w.admin,
      channel: room,
    });
    await act(w, i);
    assert(/Only the room owner/.test(i.last().content || ''), `${action} on a member is refused`);
  }
  eq(snapshot(), before, 'nothing changed for any of those attempts');
  eq(room.overwriteEdits.filter((e) => e.id === heir.id).length, 0, 'and no overwrite was written');

  // The owner hands the room over: picker, then a confirm step.
  let i = w.interaction('select', {
    customId: `tvs:${room.id}`,
    values: ['transferown'],
    user: owner.user,
    member: owner,
    channel: room,
  });
  await act(w, i);
  assert(JSON.stringify(i.last().components).includes(`tvu:${room.id}`), 'the owner gets the new-owner picker');

  i = w.interaction('select', {
    customId: `tvu:${room.id}`,
    values: [heir.id],
    user: owner.user,
    member: owner,
    channel: room,
  });
  await act(w, i);
  assert(JSON.stringify(i.last().components).includes(`tvt:yes:${room.id}:${heir.id}`), 'then a confirm step');
  eq(rec().ownerId, owner.id, 'nothing is committed before the confirm');

  const yes = w.interaction('button', {
    customId: `tvt:yes:${room.id}:${heir.id}`,
    user: owner.user,
    member: owner,
    channel: room,
  });
  await act(w, yes);
  eq(rec().ownerId, heir.id, 'the room changes hands');
  assert(
    room.overwriteEdits.some((e) => e.id === heir.id && e.perms.Connect === true),
    'the new owner gets the channel overwrite',
  );
  assert(
    room.overwriteEdits.some((e) => e.id === owner.id && e.perms.Connect === null),
    'and the old owner drops to a normal member',
  );
  const posted = room.messageStore.get(rec().panelMessageId);
  assert(JSON.stringify(posted.edits.at(-1).components[0].toJSON()).includes('Heir'), 'the card names the new owner');

  // After the transfer the old owner is refused and the new owner can act.
  i = press(w, room, 'privacy', owner);
  await act(w, i);
  assert(/Only the room owner/.test(i.last().content || ''), 'the old owner is refused');
  eq(rec().locked, false, 'and the room is untouched');
  i = press(w, room, 'privacy', heir);
  await act(w, i);
  eq(rec().locked, true, 'the new owner can lock the room');
  w.cleanup();
});
