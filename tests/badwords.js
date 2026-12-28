'use strict';

const fs = require('fs');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const bw = require('../src/systems/badwords');
const { entries: memberEvents } = require('../src/events/memberAndGuildEvents');
const corpus = require('./fixtures/badwords-corpus');
const config = require('../config.json');

const engine = { config, _badwords: [...config.defaultBadwords, ...corpus.TEST_WORDS], _badwordsAllow: [] };
const hit = (text) => bw.findBadWord(engine, text);
// Known limitation: Egyptian typing uses ى for ي, so this cannot be told apart.
const KNOWN_FALSE_POSITIVES = ['كسى الثلج الجبل'];

for (const [group, texts] of Object.entries(corpus.bad)) {
  test(`detects: ${group}`, () =>
    eq(
      texts.filter((t) => !hit(t)),
      [],
    ));
}
for (const [group, texts] of Object.entries(corpus.good)) {
  test(`allows: ${group}`, () =>
    eq(
      texts.filter((t) => hit(t) && !KNOWN_FALSE_POSITIVES.includes(t)),
      [],
    ));
}

test('regression: Galaxy is allowed, even with short English words listed', () => {
  const app = { ...engine, _badwords: ['gal', 'lax', 'axy', 'ass'] };
  for (const t of ['Galaxy', 'galaxy', 'GALAXY!', 'Samsung Galaxy S24', 'ｇａｌａｘｙ'])
    eq(bw.findBadWord(app, t), null, t);
});

test('context word: لبوة only counts when aimed at someone', () => {
  eq(hit('اللبوة بتصطاد'), null);
  eq(hit('<@123456789012345678> لبوة'), 'لبوة');
  eq(hit('لبوة'), 'لبوة');
});

test('allow list protects only what it covers', () => {
  const app = { ...engine, _badwordsAllow: ['زبي النهاردة'] };
  eq(bw.findBadWord(app, 'زبي النهاردة'), null);
  assert(bw.findBadWord(app, 'زبي النهاردة يا خول'), 'other insult still caught');
  assert(bw.findBadWord(app, 'زبي'), 'same word elsewhere still caught');
});

test('long message is matched quickly', () => {
  const text = 'كلام عادي normal talk '.repeat(200);
  const start = Date.now();
  eq(hit(text), null);
  assert(Date.now() - start < 1000, `took ${Date.now() - start}ms`);
});

async function world() {
  const w = createWorld();
  bw.addBadWord(w.app, 'badword');
  return w;
}
const warnings = (w, m) => w.store.getPath(`warnings.${m.guild.id}.${m.author.id}`, []).length;

test('same message delivered twice gives one warning', async () => {
  const w = await world();
  const m = w.say(w.user, w.chat, 'badword');
  await Promise.all([bw.handleBadWordMessage(w.app, m), bw.handleBadWordMessage(w.app, m)]);
  await bw.handleBadWordMessage(w.app, m);
  eq(warnings(w, m), 1);
  w.cleanup();
});

test('editing an insult into a message is filtered once', async () => {
  const w = await world();
  const m = w.say(w.user, w.chat, 'hello');
  const onUpdate = memberEvents.find(([name]) => name === 'messageUpdate')[1];
  const old = { content: 'hello', guild: m.guild, author: m.author };
  m.content = 'hello badword';
  await onUpdate(w.app, old, m);
  await onUpdate(w.app, old, m);
  assert(m.deleted, 'edited message deleted');
  eq(warnings(w, m), 1);
  w.cleanup();
});

test('embed-only updates are ignored', async () => {
  const w = await world();
  const m = w.say(w.user, w.chat, 'badword');
  eq(await bw.handleBadWordEdit(w.app, { content: 'badword' }, m), false);
  eq(await bw.handleBadWordEdit(w.app, { partial: true, content: null }, m), false);
  assert(!m.deleted);
  w.cleanup();
});

test('failed delete gives no warning and can be retried', async () => {
  const w = await world();
  const m = w.say(w.user, w.chat, 'badword');
  const realDelete = m.delete;
  m.delete = async () => {
    throw new Error('Missing Permissions');
  };
  await bw.handleBadWordMessage(w.app, m);
  eq(warnings(w, m), 0);
  m.delete = realDelete;
  await bw.handleBadWordMessage(w.app, m);
  eq(warnings(w, m), 1);
  w.cleanup();
});

test('allow list persists, survives word changes and existing warnings stay', async () => {
  const w = await world();
  eq(bw.changeAllowed(w.app, ['badword report'], true), ['badword report']);
  bw.addBadWord(w.app, 'another');
  const doc = JSON.parse(fs.readFileSync(w.badwordsFile, 'utf8'));
  eq(doc.allow, ['badword report']);
  assert(doc.words.includes('badword') && doc.words.includes('another'));
  delete w.app._badwords;
  delete w.app._badwordsAllow;
  eq(bw.findBadWord(w.app, 'badword report'), null);
  eq(bw.changeAllowed(w.app, ['badword report'], false), ['badword report']);
  eq(bw.findBadWord(w.app, 'badword report'), 'badword');
  w.cleanup();
});

test('/badwords allow is admin-only', async () => {
  const w = await world();
  const onInteraction = require('../src/events/interactionCreate').execute;
  const call = async (member) => {
    const options = { sub: 'allow', word: 'badword ok' };
    const i = w.interaction('chat', { commandName: 'badwords', member, user: member.user, options, channel: w.chat });
    await onInteraction(w.app, i);
    return i.last().content;
  };
  eq(await call(w.user), "You don't have permission!");
  assert((await call(w.admin)).startsWith('Allowed'));
  w.cleanup();
});

run('badwords tests');
