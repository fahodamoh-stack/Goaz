'use strict';

// Target resolution by name used to keep whichever prefix match the member
// cache happened to yield first, so with two members sharing a prefix a
// moderation command could act on the wrong person. Ambiguity is now refused.

const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const { resolveTarget } = require('../src/utils/resolveTarget');

const world = async () => {
  const w = createWorld();
  w.makeMember('100000000000000101', { name: 'ahmed' });
  w.makeMember('100000000000000102', { name: 'ahmed2' });
  return w;
};

const message = (w, content) => w.say(w.admin, w.chat, content);

test('name targets: an exact name wins over a prefix that shares it', async () => {
  const w = await world();
  const exact = await resolveTarget(w.app, message(w, 'ahmed2'), ['ahmed2']);
  assert(exact, 'the exact name resolves');
  eq(exact.id, '100000000000000102', 'exact match, not the other member');

  const shorter = await resolveTarget(w.app, message(w, 'ahmed'), ['ahmed']);
  assert(shorter, 'the shorter exact name still resolves');
  eq(shorter.id, '100000000000000101');
  w.cleanup();
});

test('name targets: an ambiguous prefix is refused instead of guessing', async () => {
  const w = await world();
  // "ahm" matches ahmed, ahmed2 (and nothing else): two candidates, no exact.
  const ambiguous = await resolveTarget(w.app, message(w, 'ahm'), ['ahm']);
  eq(ambiguous, null, 'two matching members must not resolve to an arbitrary one');

  // One member only: the prefix still works.
  const unique = await resolveTarget(w.app, message(w, 'regul'), ['regul']);
  assert(unique, 'a prefix with a single match still resolves');
  eq(unique.id, w.user.id);
  w.cleanup();
});

test('name targets: a moderation command refuses an ambiguous name', async () => {
  const w = await world();
  const moderation = require('../src/commands/moderationCommands');
  const before = (w.bans || new Map()).size;
  const m = message(w, '.ban ahm 1d test');
  const registry = w.app.registry;
  const command = registry.get('ban');
  assert(command, 'the ban command is registered');
  await command.run({ app: w.app, message: m, args: ['ahm', '1d', 'test'], parsed: {} });
  const reply = (w.lastSent(w.chat.id) || { payload: {} }).payload;
  assert(
    /Mention a member|reply/i.test(String(reply.content || '')),
    `the command asks for a clearer target instead of banning someone: ${reply.content}`,
  );
  eq((w.bans || new Map()).size, before, 'nobody was banned');
  void moderation;
  w.cleanup();
});

run('target resolution tests');
