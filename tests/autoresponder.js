'use strict';

// /autoresponder and the automatic replies it stores: add, delete, list, the
// matching rules, the message hook, and the Arabic cards both entry points send.
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const messageCreate = require('../src/events/messageCreate');
const interactionCreate = require('../src/events/interactionCreate');
const autoReply = require('../src/systems/autoresponder');
const { definitions } = require('../src/slash');

const newWorld = async (opts) => {
  const w = createWorld(opts);
  await w.loadEmojis();
  return w;
};
const cmd = async (w, member, content) => {
  w.app.cooldowns.clear();
  const m = w.say(member, w.chat, content);
  await messageCreate.execute(w.app, m);
  return m;
};
const lastPayload = (w) => (w.lastSent(w.chat.id) || { payload: {} }).payload;
const lastText = (w) => lastPayload(w).content || '';
const lastCard = (w) => {
  const embed = (lastPayload(w).embeds || [])[0];
  return embed ? embed.toJSON() : null;
};
const bodyOf = (card) => (card.fields || []).map((f) => f.value).join('\n');
const slash = async (w, name, member, options) => {
  const i = w.interaction('chat', { commandName: name, member, user: member.user, options, channel: w.chat });
  await interactionCreate.execute(w.app, i);
  return i;
};

test('autoresponder: add stores one entry per word, refuses duplicates and bad input', async () => {
  const w = await newWorld();
  const first = autoReply.add(w.app, { trigger: '  السلام   عليكم ', reply: ' و عليكم السلام ', by: '1' });
  assert(first.ok, 'first add works');
  eq(first.entry.trigger, 'السلام عليكم', 'trigger is collapsed and trimmed');
  eq(first.entry.reply, 'و عليكم السلام', 'reply is trimmed');
  eq(autoReply.list(w.app).length, 1);
  eq(w.app.store.getPath('autoresponders')[0].trigger, 'السلام عليكم', 'stored in the database');

  const again = autoReply.add(w.app, { trigger: 'السلام عليكم', reply: 'رد تاني' });
  assert(!again.ok, 'the same word twice is refused');
  eq(autoReply.list(w.app).length, 1, 'nothing was duplicated');

  const caseInsensitive = autoReply.add(w.app, { trigger: 'Hello', reply: 'hi' });
  assert(caseInsensitive.ok);
  const upper = autoReply.add(w.app, { trigger: 'HELLO', reply: 'hi again' });
  assert(!upper.ok, 'Latin words are compared without case');

  assert(!autoReply.add(w.app, { trigger: '   ', reply: 'x' }).ok, 'an empty word is refused');
  assert(!autoReply.add(w.app, { trigger: 'x', reply: '   ' }).ok, 'an empty reply is refused');
  assert(!autoReply.add(w.app, { trigger: 'x'.repeat(autoReply.MAX_TRIGGER + 1), reply: 'y' }).ok, 'long word');
  assert(!autoReply.add(w.app, { trigger: 'ok', reply: 'y'.repeat(autoReply.MAX_REPLY + 1) }).ok, 'long reply');

  const removed = autoReply.remove(w.app, 'hello');
  assert(removed.ok, 'delete finds the word regardless of case');
  eq(removed.entry.trigger, 'Hello');
  assert(!autoReply.remove(w.app, 'hello').ok, 'deleting a missing word says so');
  eq(autoReply.list(w.app).length, 1);
  w.cleanup();
});

test('autoresponder: the longest matching word answers, and only once per message', async () => {
  const w = await newWorld();
  autoReply.add(w.app, { trigger: 'سعر', reply: 'السعر في الشوب.' });
  autoReply.add(w.app, { trigger: 'سعر الرول', reply: 'الرول سعره 5000 كوين.' });

  const m = w.say(w.user, w.chat, 'يا جماعة سعر الرول كام؟');
  await messageCreate.execute(w.app, m);
  eq(w.sentTo(w.chat.id).length, 1, 'exactly one automatic reply');
  const payload = lastPayload(w);
  eq(payload.content, 'الرول سعره 5000 كوين.', 'the more specific word wins');
  eq(payload.allowedMentions, { parse: [] }, 'an automatic reply never pings');
  eq(payload.reply.messageReference, m.id, 'it answers the message that triggered it');

  const before = w.sentTo(w.chat.id).length;
  const quiet = w.say(w.user, w.chat, 'تمام يا شباب');
  await messageCreate.execute(w.app, quiet);
  eq(w.sentTo(w.chat.id).length, before, 'a message without a trigger gets nothing');

  const bot = w.makeMember('100000000000000077', { name: 'SomeBot', bot: true });
  await messageCreate.execute(w.app, w.say(bot, w.chat, 'سعر الرول'));
  eq(w.sentTo(w.chat.id).length, before, 'bot messages are never answered');

  const beforeHelp = w.sentTo(w.chat.id).length;
  await cmd(w, w.admin, '.help');
  eq(w.sentTo(w.chat.id).length, beforeHelp + 1, 'a command line gets one reply, never an autoresponder answer');
  assert(
    String(lastPayload(w).content || '').startsWith('## '),
    `the reply is the command guide itself: ${String(lastPayload(w).content || '').slice(0, 40)}`,
  );
  w.cleanup();
});

test('autoresponder: prefix command add / list / del, admin only', async () => {
  const w = await newWorld();
  await cmd(w, w.user, '.autoresponder add hello | أهلاً بيك');
  eq(lastText(w), "You don't have permission!");

  const added = await cmd(w, w.admin, '.autoresponder add hello | أهلاً بيك');
  eq(added.reactionsAdded.length, 1, 'success reaction on the command message');
  const addCard = lastCard(w);
  eq(addCard.title.toLowerCase(), 'auto replies');
  const addBody = bodyOf(addCard);
  assert(addBody.includes('Word') && addBody.includes('hello'), 'the card names the word');
  assert(addBody.includes('Reply') && addBody.includes('أهلاً بيك'), 'the card shows the reply');
  assert(bodyOf(addCard).includes('Count'), 'the card shows how many replies exist');
  eq(addCard.fields.length, 1, 'house style: one quoted body');

  const list = await cmd(w, w.admin, '.autoresponder list');
  assert(list.reactionsAdded.length === 1);
  const listCard = lastCard(w);
  assert(bodyOf(listCard).includes('hello'), 'the list shows the word');
  assert(bodyOf(listCard).includes('أهلاً بيك'), 'the list shows the reply');

  await cmd(w, w.admin, '.autoresponder add hello | رد تاني');
  eq(lastText(w), 'That word is already saved.', 'a duplicate is refused');

  await cmd(w, w.admin, '.autoresponder add ناقص');
  const usage = lastCard(w);
  assert(String(usage.description).includes('|'), 'a missing separator explains the format');
  assert(bodyOf(usage).includes('|'), 'the usage card shows the add line');

  await cmd(w, w.admin, '.autoresponder del hello');
  const removedCard = lastCard(w);
  eq(removedCard.description, 'That reply was removed.', 'the delete card says it is gone');
  assert(bodyOf(removedCard).includes('hello'), 'the delete card names the word');
  eq(autoReply.list(w.app).length, 0, 'the store is empty again');

  await cmd(w, w.admin, '.autoresponder del hello');
  eq(lastText(w), 'No word with that name.');

  await cmd(w, w.admin, '.autoresponder');
  eq(lastCard(w).description, 'No auto replies yet.', 'no args shows the empty list card');

  await cmd(w, w.admin, '.autoresponder nonsense');
  assert(bodyOf(lastCard(w)).includes('add'), 'an unknown subcommand shows the usage card');
  w.cleanup();
});

test('autoresponder: the typo he typed resolves to the command', async () => {
  const w = await newWorld();
  await cmd(w, w.admin, '.autoresbond add hi | hey');
  eq(autoReply.list(w.app).length, 1, '"autoresbond" works like "autoresponder"');
  assert(w.lastSent(w.chat.id).payload.embeds, 'and it answers with the card');
  w.cleanup();
});

test('autoresponder: slash add / delete / list with the same cards', async () => {
  const w = await newWorld();
  const defs = definitions();
  const def = defs.find((d) => d.name === 'autoresponder');
  assert(def, '/autoresponder is registered');
  eq(
    def.options.map((o) => o.name),
    ['add', 'delete', 'list'],
  );

  let i = await slash(w, 'autoresponder', w.user, { sub: 'add', trigger: 'x', reply: 'y' });
  eq(i.last().content, "You don't have permission!");

  i = await slash(w, 'autoresponder', w.admin, { sub: 'add', trigger: 'سعر', reply: 'في الشوب.' });
  const addedCard = i.last().embeds[0].toJSON();
  assert(bodyOf(addedCard).includes('في الشوب.'), 'the slash add card carries the reply');
  eq(autoReply.list(w.app).length, 1);

  i = await slash(w, 'autoresponder', w.admin, { sub: 'add', trigger: 'سعر', reply: 'تاني' });
  eq(i.last().embeds[0].toJSON().description, 'That word is already saved.');

  i = await slash(w, 'autoresponder', w.admin, { sub: 'list' });
  assert(bodyOf(i.last().embeds[0].toJSON()).includes('سعر'), 'the list card shows the word');

  i = await slash(w, 'autoresponder', w.admin, { sub: 'delete', trigger: 'سعر' });
  eq(i.last().embeds[0].toJSON().description, 'That reply was removed.');
  eq(autoReply.list(w.app).length, 0);
  w.cleanup();
});

test('autoresponder: cards keep Latin triggers isolated and stay one language per line', async () => {
  const w = await newWorld();
  autoReply.add(w.app, { trigger: 'discord', reply: 'اللينك في البايو.' });
  const card = autoReply.listCard(w.app).toJSON();
  const body = bodyOf(card);
  assert(body.includes('\u2066discord\u2069'), 'a Latin trigger is wrapped in an LTR isolate');
  assert(!/[\u0600-\u06FF]/.test(card.title), 'the card title is English only');
  eq(card.title.toLowerCase(), 'auto replies');

  const many = autoReply.listCard(w.app).toJSON();
  assert(bodyOf(many).includes('Count'), 'the list shows the total');

  // A long list is capped, never thrown away or truncated mid-card.
  for (let n = 0; n < 14; n += 1) autoReply.add(w.app, { trigger: `word${n}`, reply: `رد ${n}` });
  const capped = autoReply.listCard(w.app).toJSON();
  assert(bodyOf(capped).includes('hidden'), 'the card says how many are not shown');
  assert(capped.fields[0].value.length < 1024, 'the body stays inside one field');
  w.cleanup();
});

run('autoresponder tests');
