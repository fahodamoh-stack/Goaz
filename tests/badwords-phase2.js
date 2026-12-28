'use strict';

const fs = require('fs');
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const bw = require('../src/systems/badwords');

const DEFAULTS = require('../config.json').defaultBadwords;

function makeApp(words = DEFAULTS, extra = {}) {
  return {
    config: {
      badwordsAllowlist: [],
      badwordsContextWords: ['لبوة'],
      defaultBadwords: DEFAULTS,
      ...extra,
    },
    _badwords: [...words],
    _badwordsAllow: [],
  };
}

const hit = (app, text) => bw.findBadWord(app, text);

const SHOULD_MATCH = [
  'يا كسمك',
  'كسمكم يا ولاد',
  'يا خولات',
  'انت خول اوي',
  'والله يا شرموط',
  'يا شراميط',
  'يابن المتناكة',
  'يلعن دينك يا واحد',
  'كس امك',
  'يا قحبة',
  'كـسـمـك',
  'ك س م ك',
  'ك.س.م.ك',
  'ك*س*م*ك',
  'ياااا خول',
  'كسمممك',
  'fuuck you',
  'fuuuuuck',
  'you biiitch',
  'a$$',
  '$hit',
  'b1tch',
  'f.u.c.k',
  'f u c k off',
  'ya khawal',
  'ya 5awal',
  'kosomak',
  'koss omak',
  'yala3n dinak',
  'ibn el metnaka',
  'bro ya khawal calm down',
  'انت kosomak',
];

const SHOULD_NOT_MATCH = [
  'صباح الخير يا جماعة',
  'الدين يسر',
  'ديناصور كبير',
  'كسبت المباراة',
  'مكسور ومكسب وخسارة',
  'عامل ايه يا صاحبي',
  'الكتاب ده كويس',
  'كسى الثلج الجبل',
  'على فكرة ده تمام',
  'هو علي فين؟',
  'Nick is joining the call',
  'nickname',
  'technician',
  'اللبوة حيوان مفترس',
  'شفت لبوة في الفيلم',
  'class assignment',
  'assassin creed',
  'Galaxy phone',
  'Scunthorpe',
  'hello there',
  'pass the test',
  '<@123456789012345678> hello',
  'https://example.com/assassin-guide',
  '<:ok:123456789012345678>',
];

function evaluate(app, cases, expected) {
  let tp = 0;
  let tn = 0;
  let fp = 0;
  let fn = 0;
  const misses = [];
  for (const text of cases) {
    const got = Boolean(hit(app, text));
    if (expected) {
      if (got) tp += 1;
      else {
        fn += 1;
        misses.push(text);
      }
    } else if (got) {
      fp += 1;
      misses.push(text);
    } else {
      tn += 1;
    }
  }
  return { tp, tn, fp, fn, misses, total: cases.length };
}

test('phase2 corpus: Arabic defaults + added English words', () => {
  const app = makeApp([...DEFAULTS, 'fuck', 'bitch', 'ass', 'shit'], { badwordsContextWords: ['لبوة'] });
  const good = evaluate(app, SHOULD_NOT_MATCH, false);
  const bad = evaluate(app, SHOULD_MATCH, true);
  const total = good.total + bad.total;
  const accuracy = (good.tn + bad.tp) / total;
  console.log(
    `  corpus metrics: total=${total} tp=${bad.tp} tn=${good.tn} fp=${good.fp} fn=${bad.fn} accuracy=${(accuracy * 100).toFixed(2)}%`,
  );
  if (bad.misses.length) console.log('  false negatives:', bad.misses);
  if (good.misses.length) console.log('  false positives:', good.misses);
  eq(good.fp, 0, `false positives: ${good.misses.join(' | ')}`);
  eq(bad.fn, 0, `false negatives: ${bad.misses.join(' | ')}`);
  assert(accuracy >= 0.95, 'accuracy below 95%');
});

test('normalization: does not fold Arabic alef maksura into yeh', () => {
  const app = makeApp(DEFAULTS);
  eq(hit(app, 'كسى الثلج الجبل'), null);
  assert(hit(app, 'كسي'), 'actual insult still matches');
  assert(hit(app, 'علي يا خول'), 'different word does not suppress real insult');
});

test('Arabic suffix/plural forms are detected', () => {
  const app = makeApp(DEFAULTS);
  for (const t of ['كسمكم', 'خولات', 'شراميط', 'يا ولاد خولات']) {
    assert(hit(app, t), `expected match: ${t}`);
  }
});

test('English obfuscation catches fuuck/a$$/b1tch when configured', () => {
  const app = makeApp(['fuck', 'bitch', 'ass', 'shit']);
  for (const t of ['fuuck', 'FUUUCK', 'biiitch', 'a$$', '@ss', 'a$s', '$hit', 'b1tch', 'fuuuuck off']) {
    assert(hit(app, t), `expected match: ${t}`);
  }
  for (const t of ['class', 'assassin', 'pass', 'Galaxy', 'shitake']) {
    eq(hit(app, t), null, `safe: ${t}`);
  }
});

test('Arabizi curated matching is conservative', () => {
  const app = makeApp(DEFAULTS);
  for (const t of ['kosomak', 'kossomak', 'ya 5awal', 'yala3n dinak', 'ibn el metnaka']) {
    assert(hit(app, t), `expected match: ${t}`);
  }
  for (const t of ['nickname', 'Nick', 'nick', 'snickers', 'technician']) {
    eq(hit(app, t), null, `safe: ${t}`);
  }
});

test('context word لبوة requires targeting', () => {
  const app = makeApp(DEFAULTS);
  eq(hit(app, 'اللبوة حيوان'), null);
  eq(hit(app, 'شفت لبوة في الفيلم'), null);
  assert(hit(app, 'يا لبوة'));
  assert(hit(app, 'انت لبوة'));
  assert(hit(app, '<@123456789012345678> لبوة'));
});

test('allowlist survives old writer that drops allow field', () => {
  const w = createWorld();
  try {
    bw.addBadWord(w.app, 'badword');
    eq(bw.changeAllowed(w.app, ['badword report'], true).length, 1);
    fs.writeFileSync(w.badwordsFile, JSON.stringify({ seeded: true, words: ['badword', 'other'] }, null, 2));
    const app2 = { ...w.app, _badwords: undefined, _badwordsAllow: undefined };
    eq(bw.findBadWord(app2, 'badword report'), null, 'allow recovered from sidecar');
    const words = bw.listBadWords(app2);
    assert(words.includes('badword') && words.includes('other'));
  } finally {
    w.cleanup();
  }
});

test('allowlist still works when main file keeps allow field', () => {
  const w = createWorld();
  try {
    bw.addBadWord(w.app, 'badword');
    bw.changeAllowed(w.app, ['ok phrase'], true);
    const app2 = { ...w.app, _badwords: undefined, _badwordsAllow: undefined };
    eq(bw.findBadWord(app2, 'ok phrase'), null);
    eq(bw.listAllowed(app2).includes('ok phrase'), true);
  } finally {
    w.cleanup();
  }
});

test('invalid config entries do not crash matching', () => {
  const app = makeApp(['badword'], {
    badwordsAllowlist: [null, 42, { x: 1 }, 'badword ok'],
    badwordsContextWords: [null, 42, 'لبوة'],
  });
  eq(hit(app, 'safe message'), null);
  eq(hit(app, 'badword ok'), null);
  assert(hit(app, 'badword'));
});

test('claimMessage is persistent across restart and blocks duplicate warnings', async () => {
  const w = createWorld();
  try {
    bw.addBadWord(w.app, 'badword');
    const msg = w.say(w.user, w.chat, 'badword');
    const app2 = { ...w.app, _badwordHandled: new Set() };
    const first = await bw.claimMessage(w.app, msg.id);
    const second = await bw.claimMessage(app2, msg.id);
    assert(first === true, 'first claim should win');
    assert(second === false, 'second claim after restart should be blocked');
  } finally {
    w.cleanup();
  }
});

test('concurrent claims allow only one winner', async () => {
  const w = createWorld();
  try {
    const id = '999888777666555444';
    const appA = { ...w.app, _badwordHandled: new Set() };
    const appB = { ...w.app, _badwordHandled: new Set() };
    const results = await Promise.all([bw.claimMessage(appA, id), bw.claimMessage(appB, id)]);
    const wins = results.filter(Boolean).length;
    eq(wins, 1, `expected one winner, got ${JSON.stringify(results)}`);
  } finally {
    w.cleanup();
  }
});

test('releaseClaim allows retry after failed delete', async () => {
  const w = createWorld();
  try {
    bw.addBadWord(w.app, 'badword');
    const msg = w.say(w.user, w.chat, 'badword');
    const realDelete = msg.delete;
    msg.delete = async () => {
      throw new Error('Missing Permissions');
    };
    await bw.handleBadWordMessage(w.app, msg);
    eq(w.store.getPath(`warnings.${msg.guild.id}.${msg.author.id}`, []).length, 0);
    const app2 = { ...w.app, _badwordHandled: new Set() };
    msg.delete = realDelete;
    await bw.handleBadWordMessage(app2, msg);
    eq(w.store.getPath(`warnings.${msg.guild.id}.${msg.author.id}`, []).length, 1);
  } finally {
    w.cleanup();
  }
});

test('message edit path still filters after normalization changes', async () => {
  const w = createWorld();
  try {
    bw.addBadWord(w.app, 'badword');
    const onUpdate = require('../src/events/memberAndGuildEvents').entries.find(
      ([name]) => name === 'messageUpdate',
    )[1];
    const msg = w.say(w.user, w.chat, 'hello');
    const old = { content: 'hello', guild: msg.guild, author: msg.author };
    msg.content = 'hello b.a.d.w.o.r.d';
    await onUpdate(w.app, old, msg);
    assert(msg.deleted, 'edited obfuscated message deleted');
    eq(w.store.getPath(`warnings.${msg.guild.id}.${msg.author.id}`, []).length, 1);
  } finally {
    w.cleanup();
  }
});

run('badwords phase2 tests');
