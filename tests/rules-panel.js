'use strict';

// The rules card: one Components V2 card with the server banner on top, a
// lowercase bold title, one short intro line and every rule in the quoted body,
// readable on a phone and on a desktop. The wording is the owner's, unchanged.
const fs = require('fs');
const path = require('path');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld, ROOT } = require('./helpers/mocks');
const {
  buildRulesPayload,
  RULES,
  RULES_INTRO,
  RULES_IMAGE,
  RULE_EMOJIS,
  ruleEmojiId,
} = require('../src/systems/rules');
const { LOG_EMOJI_IDS } = require('../src/logs/logEmojis');
const config = require('../config.json');

// The bot's own application emojis, as the real client has them at runtime.
const loadAllEmojis = async (w) => {
  await w.loadEmojis();
  for (const id of Object.values(LOG_EMOJI_IDS)) {
    w.client.application.emojis.cache.set(id, { id, name: `e${id.slice(-4)}`, animated: false });
  }
  return w;
};
const newWorld = async () => {
  const w = createWorld();
  await loadAllEmojis(w);
  return w;
};

// A rule heading line with any leading emoji removed, so the wording can be
// compared without depending on which emoji the card picked.
const plainLine = (line) => line.replace(/^> (<a?:[^>]+> )/, '> ');

const containerOf = (payload) => payload.components[0].toJSON();
const textsOf = (payload) =>
  containerOf(payload)
    .components.filter((c) => c.type === 10)
    .map((c) => c.content);

test('rules card: one card, banner on top, lowercase title, one intro line', async () => {
  const w = await newWorld();
  const payload = await buildRulesPayload(w.app);
  eq(payload.flags, 1 << 15, 'Components V2 card');
  eq(payload.components.length, 1, 'one card');
  const card = containerOf(payload);
  eq(card.type, 17, 'container');
  eq(card.accent_color, 0x2b2d31, 'house neutral accent');
  eq(card.components[0].type, 12, 'the banner is the first thing in the card');
  eq(card.components[0].items[0].media.url, `attachment://${RULES_IMAGE}`, 'the gif is attached from the repo');
  eq(
    payload.files.map((f) => f.name),
    [RULES_IMAGE],
    'the banner ships with the card, never as a CDN link',
  );
  assert(fs.existsSync(path.join(ROOT, 'assets', RULES_IMAGE)), 'the banner is saved in the repo assets');
  eq(textsOf(payload)[0], '**rules**', 'lowercase bold title, right under the banner');
  eq(textsOf(payload)[1], RULES_INTRO, 'one short intro line');
  assert(
    card.components.some((c) => c.type === 14),
    'a divider separates the intro from the rules',
  );
  assert(!card.components.some((c) => c.type === 1), 'the rules card carries no buttons');
  eq(payload.allowedMentions, { parse: [] }, 'reposting never pings anyone');
  w.cleanup();
});

test('rules card: every rule sits in the quoted body, in order, wording untouched', async () => {
  const w = await newWorld();
  const payload = await buildRulesPayload(w.app);
  const body = textsOf(payload).find((t) => t.includes('No harassment'));
  assert(body, 'the rules body is in the card');
  const lines = body.split('\n');
  assert(
    lines.every((line) => line === '>' || line.startsWith('> ')),
    'the whole body is one quoted block (the house accent bar)',
  );
  let cursor = -1;
  for (const [index, rule] of RULES.entries()) {
    const heading = `> **${index + 1}. ${rule.heading}**`;
    const at = lines.findIndex((line, i) => i > cursor && plainLine(line) === heading);
    assert(at > cursor, `rule ${index + 1} heading present and in order: ${rule.heading}`);
    eq(lines[at + 1], `> ${rule.text}`, `rule ${index + 1} keeps its exact wording`);
    cursor = at;
  }
  eq(lines.filter((line) => line === '>').length, RULES.length - 1, 'one blank quoted line between rules');
  assert(!body.includes('<@&') && !body.includes('@everyone'), 'no mention text in the card');
  assert(!body.includes('##'), 'no markdown big headings');
  assert(body.length < 4000, 'the body fits one text block with room to spare');
  w.cleanup();
});

test('rules card: still one card without the banner, and it never breaks the send', async () => {
  const app = { assets: { readImage: () => null } };
  const payload = await buildRulesPayload(app);
  eq(payload.files, undefined, 'no attachment when the asset is missing');
  eq(payload.components.length, 1, 'still one card');
  const card = containerOf(payload);
  assert(!card.components.some((c) => c.type === 12), 'no empty media gallery is left behind');
  eq(textsOf(payload)[0], '**rules**');
  assert(
    textsOf(payload).some((t) => t.includes('Use common sense')),
    'the rules still go out',
  );
});

test("rules card: one of the bot's own emojis heads each rule", async () => {
  const w = await newWorld();
  const payload = await buildRulesPayload(w.app);
  const body = textsOf(payload).find((t) => t.includes('No harassment'));
  const lines = body.split('\n').filter((line) => /^> (<a?:[^>]+> )?\*\*\d+\./.test(line));
  eq(lines.length, RULES.length, 'every rule heading is there');
  for (const [index, line] of lines.entries()) {
    const [source, key] = RULE_EMOJIS[index];
    const id = ruleEmojiId(w.app, [source, key]);
    assert(id, `rule ${index + 1} has an emoji id from ${source}:${key}`);
    assert(line.includes(`:${id}>`), `rule ${index + 1} leads with ${source}:${key}`);
    assert(
      plainLine(line) === `> **${index + 1}. ${RULES[index].heading}**`,
      `rule ${index + 1} keeps its exact heading after the emoji`,
    );
  }
  w.cleanup();
});

test('rules card: emoji ids all come from the repo, and a missing one falls back to plain text', async () => {
  // Every mapped id is one the bot already has: the logging map or config.emojis.
  const known = new Set([...Object.values(LOG_EMOJI_IDS), ...Object.values(config.emojis || {})]);
  const published = new Set(
    [...fs.readFileSync(path.join(ROOT, 'docs', 'application-emojis.json'), 'utf8').matchAll(/"id":\s*"(\d+)"/g)].map(
      (m) => m[1],
    ),
  );
  for (const [index, spec] of RULE_EMOJIS.entries()) {
    const [source, key] = spec;
    const id = source === 'log' ? LOG_EMOJI_IDS[key] : config.emojis?.[key];
    assert(id, `rule ${index + 1} maps to ${source}:${key}`);
    assert(known.has(id), `rule ${index + 1} uses an id the bot already has`);
    assert(published.has(id), `rule ${index + 1} id ${id} is a real application emoji in the repo`);
  }

  // An id that no longer resolves drops out; the rule keeps its plain heading.
  const w = await newWorld();
  w.client.application.emojis.cache.clear();
  require('../src/utils/emoji')._clear();
  const payload = await buildRulesPayload(w.app);
  const body = textsOf(payload).find((t) => t.includes('No harassment'));
  assert(!/<:\w+:\d+>/.test(body.split('\n').filter((l) => l.includes('**1.'))[0]), 'no emoji text when it is gone');
  assert(body.includes('> **1. No harassment or toxic behavior**'), 'the plain heading is still there');
  eq(
    body.split('\n').filter((line) => /^> (<a?:[^>]+> )?\*\*\d+\./.test(line)).length,
    RULES.length,
    'all rules listed',
  );
  w.cleanup();
});

run('rules card tests');
