'use strict';

// Emoji and theme surfaces: one custom set, a clean fallback, and a theme that
// cannot leave a half-themed page.
const fs = require('fs');
const path = require('path');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const emojiUtil = require('../src/utils/emoji');
const { EMOJIS } = require('../src/musicbot/emojis');
const { THEMES } = require('../web/themes');

const ROOT = path.join(__dirname, '..');
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{2705}\u{274C}\u{23F3}]/u;

test('emoji: every configured id is a real snowflake, and an unknown one renders as nothing', async () => {
  const w = await createWorld();
  try {
    const ids = Object.values(w.config.emojis || {});
    assert(ids.length > 30, 'the config carries his custom set');
    for (const id of ids) assert(/^\d{17,20}$/.test(String(id)), `a configured emoji id is a snowflake: ${id}`);
    eq(emojiUtil.formatById('999999999999999999'), null, 'an id the bot has never seen renders nothing');
    await w.loadEmojis();
    const known = w.config.emojis.check;
    const rendered = emojiUtil.formatById(known);
    assert(/^<a?:\w+:\d+>$/.test(String(rendered)), `a known emoji renders as a Discord token: ${rendered}`);
  } finally {
    w.cleanup();
  }
});

test('emoji: the music set is a complete custom set with its own fallback', () => {
  const entries = Object.values(EMOJIS);
  assert(entries.length > 20, 'the music set is populated');
  for (const e of entries) {
    assert(/^\d{17,20}$/.test(String(e.id)), `${e.name} has an application emoji id`);
    assert(e.name && e.fallback, `${e.name} has a name and a fallback`);
  }
});

test('emoji: the text music replies use the custom set, never a Unicode emoji', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'events', 'messageCreate.js'), 'utf8');
  const offenders = source
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .filter((line) => EMOJI_RE.test(line));
  eq(offenders, [], 'no Unicode emoji is hardcoded in a music reply');
});

test('theme: no rule outside the theme blocks hardcodes a colour, so a switch cannot half-theme', () => {
  const css = fs.readFileSync(path.join(ROOT, 'web', 'style.css'), 'utf8');
  const stripped = css.replace(/html\[data-theme='[a-z]+'\]\s*\{[^}]*\}/g, '').replace(/:root\s*\{[^}]*\}/g, '');
  const hexes = stripped.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  eq(hexes, [], 'every colour comes from a theme token');
  assert(stripped.includes('var(--accent)'), 'the accent is applied through the token');
  for (const theme of THEMES) {
    assert(
      new RegExp(`html\\[data-theme='${theme.id}'\\][\\s\\S]{0,400}--accent:`).test(css),
      `${theme.id} sets its own accent`,
    );
  }
});

run('surfaces round 2 tests');
