'use strict';

// White-label: per-server branding, language, module switches, presets and
// resets - and the test that matters: change one server, the other is untouched.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, eq, run } = require('./helpers/harness');
const { Store } = require('../src/database/store');
const { Licensing } = require('../src/licensing/licensing');
const { Branding } = require('../src/branding/branding');
const { runWithGuild } = require('../src/branding/context');
const { setThemeResolver, resetTheme, infoEmbed, errorEmbed } = require('../src/utils/embedStyle');
const i18n = require('../src/i18n');
const modules = require('../src/branding/modules');

const ROOT = path.resolve(__dirname, '..');
const START = 1_800_000_000_000;
const A = '810000000000000001';
const B = '810000000000000002';

function makeWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glory-brand-'));
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const store = new Store(path.join(dir, 'db.json'), { debounceMs: 1, backups: false });
  const licensing = new Licensing({ store, config }, { now: () => START });
  const app = { store, config, licensing };
  const branding = new Branding(app, { now: () => START, rootDir: dir });
  app.branding = branding;
  setThemeResolver((guildId) => branding.themeFor(guildId));
  return {
    dir,
    store,
    config,
    app,
    licensing,
    branding,
    cleanup() {
      setThemeResolver(null);
      resetTheme();
      store.flush();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const colourOf = (embed) => embed.toJSON().color;
const footerOf = (embed) => (embed.toJSON().footer ? embed.toJSON().footer.text : '');

test('a change on one server leaves the other exactly as it was', () => {
  const world = makeWorld();
  try {
    const { branding } = world;
    const beforeB = branding.effective(B);

    branding.set(A, { name: 'Aurora', theme: { colors: { info: 0xaa22cc } }, language: 'ar' });
    branding.setModule(A, 'music', false);

    const a = branding.effective(A);
    eq(a.name, 'Aurora');
    eq(a.theme.colors.info, 0xaa22cc);
    eq(a.language, 'ar');
    eq(a.modules.music, false);

    const b = branding.effective(B);
    eq(b.name, beforeB.name, 'the other server has no name of its own');
    eq(b.theme.colors.info, beforeB.theme.colors.info, 'its colour did not move');
    eq(b.language, beforeB.language, 'its language did not move');
    eq(b.modules.music, true, 'its modules did not move');
    eq(branding.brandName(B), 'Glory');
    eq(branding.brandName(A), 'Aurora');
  } finally {
    world.cleanup();
  }
});

test('the embed builder picks the theme of the server in scope, and nothing needs a restart', () => {
  const world = makeWorld();
  try {
    const { branding } = world;
    const defaultColour = colourOf(infoEmbed('x', 'y'));

    branding.set(A, { name: 'Aurora', theme: { colors: { info: 0xaa22cc }, footer: '{brand} | aurora' } });

    const inA = runWithGuild(A, () => infoEmbed('hello', 'Title'));
    eq(colourOf(inA), 0xaa22cc, 'server A gets its colour');
    assert(footerOf(inA).includes('Aurora'), `server A footer: ${footerOf(inA)}`);

    const inB = runWithGuild(B, () => infoEmbed('hello', 'Title'));
    eq(colourOf(inB), defaultColour, 'server B keeps the default colour');
    assert(footerOf(inB).includes('Glory'), `server B footer: ${footerOf(inB)}`);

    // Changing A again is visible on the next embed, with no restart.
    branding.set(A, { theme: { colors: { info: 0x112233 } } });
    eq(colourOf(runWithGuild(A, () => errorEmbed('x'))), 0xed4245, 'variants keep their own colour');
    eq(colourOf(runWithGuild(A, () => infoEmbed('x', 'y'))), 0x112233);
  } finally {
    world.cleanup();
  }
});

test('a module switched off answers for itself and stops its commands', () => {
  const world = makeWorld();
  try {
    const { branding, licensing } = world;
    // Music is a Pro feature, so both servers are put on Pro first: this test is
    // about the switch, not the plan.
    for (const guildId of [A, B]) {
      const key = licensing.generate({ plan: 'pro' }).keys[0].key;
      licensing.activate(key, { guildId });
    }
    eq(branding.commandState(A, 'play').enabled, true);
    branding.setModule(A, 'music', false);

    const state = branding.commandState(A, 'play');
    eq(state.moduleKey, 'music');
    eq(state.enabled, false);
    eq(branding.commandState(B, 'play').enabled, true, 'the other server keeps music');
    eq(branding.commandState(A, 'coins').enabled, true, 'other modules are unaffected');
    eq(modules.moduleForCommand('not-a-command'), null);
  } finally {
    world.cleanup();
  }
});

test('a module the plan does not include cannot be switched on, and says which plan', () => {
  const world = makeWorld();
  try {
    const { branding, licensing } = world;
    const levels = branding.moduleState(A, 'levels');
    eq(levels.allowed, false, 'levels are Pro');
    eq(levels.on, false);
    eq(levels.requiredPlan.id, 'pro');

    const refused = branding.setModule(A, 'levels', true);
    eq(refused.ok, false);
    eq(refused.reason, 'plan');

    const welcome = branding.moduleState(A, 'welcome');
    eq(welcome.allowed, true, 'welcome is free');
    eq(branding.setModule(A, 'welcome', false).ok, true);

    // A Pro key on that server unlocks the module.
    const key = licensing.generate({ plan: 'pro' }).keys[0].key;
    licensing.activate(key, { guildId: A });
    eq(branding.moduleState(A, 'levels').allowed, true);
    eq(branding.setModule(A, 'levels', true).ok, true);
    eq(branding.moduleState(A, 'levels').on, true);
  } finally {
    world.cleanup();
  }
});

test('every priced feature is really gated, and moving a tier stays a config edit', () => {
  const world = makeWorld();
  try {
    const { branding, licensing, store, config } = world;
    const paid = ['levels', 'economy', 'shop', 'tickets', 'music', 'games', 'logs', 'protection', 'tempvoice'];
    for (const key of paid) {
      eq(branding.moduleState(A, key).allowed, false, `${key} is closed on Free`);
      eq(branding.commandState(A, modules.moduleOf(key).commands[0]).enabled, false, `${key} commands are closed`);
    }
    for (const key of ['welcome', 'filters', 'moderation']) {
      eq(branding.moduleState(A, key).allowed, true, `${key} is part of Free`);
    }

    const key = licensing.generate({ plan: 'pro' }).keys[0].key;
    licensing.activate(key, { guildId: A });
    for (const feature of paid) {
      eq(branding.moduleState(A, feature).allowed, true, `${feature} opens on Pro`);
    }
    eq(branding.moduleState(B, 'levels').allowed, false, 'the other server is still Free');

    // The tier a feature sits in is config, not code.
    const moved = new Branding(
      {
        ...world.app,
        licensing: new Licensing({
          store,
          config: { ...config, licensing: { ...config.licensing, featurePlans: { levels: 'free' } } },
        }),
      },
      { now: () => START, rootDir: world.dir },
    );
    eq(moved.moduleState(A, 'levels').allowed, true, 'levels moved to Free by config alone');
  } finally {
    world.cleanup();
  }
});

test('presets make a new server look finished, and every section can be reset', () => {
  const world = makeWorld();
  try {
    const { branding } = world;
    const applied = branding.applyPreset(A, 'sand');
    eq(applied.ok, true);
    const sand = branding.effective(A);
    eq(sand.language, 'ar');
    eq(sand.dir, 'rtl');
    eq(sand.theme.colors.info, 0x4a3b2a);

    branding.set(A, { name: 'Aurora', theme: { footer: 'mine' } });
    branding.reset(A, 'language');
    eq(branding.effective(A).language, 'en', 'language is back to the default');
    eq(branding.effective(A).name, 'Aurora', 'the name is untouched by a language reset');

    branding.reset(A, 'all');
    eq(branding.get(A), null, 'a full reset removes the record');
    eq(branding.effective(A).language, 'en');
    eq(branding.effective(A).theme.colors.info, 0x2b2d31);

    eq(branding.applyPreset(A, 'nope').reason, 'bad-preset');
    eq(branding.reset(A, 'nope').reason, 'bad-section');
  } finally {
    world.cleanup();
  }
});

test('language: the same string in English and Arabic, with a fallback', () => {
  const world = makeWorld();
  try {
    const { branding } = world;
    const english = branding.t(A, 'gate.lockedTitle', { feature: 'Games' });
    eq(english, 'Games is locked');

    branding.set(A, { language: 'ar' });
    const arabic = branding.t(A, 'gate.lockedTitle', { feature: 'Games' });
    assert(arabic.includes('مقفولة'), arabic);
    eq(branding.t(B, 'gate.lockedTitle', { feature: 'Games' }), english, 'the other server still speaks English');

    eq(i18n.t('no.such.key'), 'no.such.key', 'a missing key falls back to the key');
    eq(i18n.missingKeys('ar'), [], 'Arabic has every key English has');
    eq(i18n.language('ar').dir, 'rtl');
    eq(i18n.isLanguage('fr'), false);
  } finally {
    world.cleanup();
  }
});

test('nickname pattern and artwork are per server', () => {
  const world = makeWorld();
  try {
    const { branding, dir } = world;
    branding.set(A, { nicknamePattern: '{server} | {brand}', name: 'Aurora' });
    eq(branding.nicknameFor(A, { serverName: 'My Server' }), 'My Server | Aurora');
    eq(branding.nicknameFor(B, { serverName: 'My Server' }), null, 'the other server has no pattern');

    const saved = branding.saveArtwork(A, 'welcome', Buffer.from('not really a png'), 'png');
    eq(saved.ok, true);
    assert(saved.path.startsWith(dir), 'the file lands under the data root');
    eq(branding.artworkPath(A, 'welcome'), saved.path);
    eq(branding.artworkPath(B, 'welcome'), null);
    eq(branding.saveArtwork(A, 'nope', Buffer.from('x')).reason, 'bad-kind');
    eq(branding.saveArtwork(A, 'welcome', Buffer.alloc(0)).reason, 'empty');
  } finally {
    world.cleanup();
  }
});

test('nothing needed a code change: a whole customisation is data', () => {
  const world = makeWorld();
  try {
    const { branding, store } = world;
    branding.applyPreset(A, 'ocean');
    branding.set(A, { name: 'Aurora', theme: { footer: 'Aurora • est. 2026' } });
    branding.setModule(A, 'games', true);
    branding.set(A, { language: 'ar' });

    const raw = JSON.stringify(store.data.branding[A]);
    for (const word of ['Aurora', 'ocean', 'ar']) assert(raw.includes(word), `${word} is stored as data`);

    // A fresh Branding over the same store reads the same thing back.
    const reloaded = new Branding(world.app, { now: () => START, rootDir: world.dir });
    eq(reloaded.effective(A).name, 'Aurora');
    eq(reloaded.effective(A).language, 'ar');
    eq(reloaded.themeFor(A).footer, 'Aurora • est. 2026');
    eq(reloaded.effective(B).name, null);
  } finally {
    world.cleanup();
  }
});

run('white-label');
