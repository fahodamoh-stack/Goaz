'use strict';

const bw = require('../src/systems/badwords');
const config = require('../config.json');

const app = {
  config: { ...config, badwordsAllowlist: [], badwordsContextWords: config.badwordsContextWords },
  _badwords: [...config.defaultBadwords, 'cock', 'hell', 'bitch', 'ass', 'fuck', 'shit'],
  _badwordsAllow: [],
};

// 34 benign sentences (must NOT be matched).
const BENIGN = [
  'يلعن دين الزحمة',
  'Zeb is my friend',
  'tez',
  'nek',
  'tiz',
  'كسى الثلج الجبل',
  'على فكرة الموضوع بسيط',
  'cocker spaniel is cute',
  'heller is a surname',
  'Nick is joining the call',
  'nickname saved',
  'technician fixed it',
  'class assignment tomorrow',
  'assassin creed game',
  'Galaxy phone',
  'Scunthorpe',
  'الدين يسر',
  'ديناصور كبير',
  'كسبت المباراة',
  'مكسور ومكسب وخسارة',
  'عامل ايه يا صاحبي',
  'الكتاب ده كويس',
  'هو علي فين؟',
  'اللبوة حيوان مفترس',
  'شفت لبوة في الفيلم',
  'hello there',
  'pass the test',
  'she is my friend',
  'meeting at 5',
  'the weather is nice',
  'I need to assess this',
  'classic movie',
  'shell script',
  'hello world',
];

// 20 violating sentences (must be matched).
const VIOLATING = [
  'يلعن دينك',
  'كسمكم',
  'sharmota',
  'ya 5awal',
  'زبى',
  'bitches',
  'fuck you',
  'a$$',
  'fuuck',
  'kosomak',
  'ya khawal',
  'انت خول',
  'يا قحبة',
  'كسمك',
  'f.u.c.k',
  'you bitch',
  'كس امك',
  'ك س م ك',
  'يا شراميط',
  'yala3n dinak',
];

function evaluate(cases, expected) {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  const misses = [];
  for (const text of cases) {
    const got = Boolean(bw.findBadWord(app, text));
    if (expected) {
      if (got) tp += 1;
      else {
        fn += 1;
        misses.push(text);
      }
    } else if (got) {
      fp += 1;
      misses.push({ text, matched: bw.findBadWord(app, text) });
    } else {
      tn += 1;
    }
  }
  return { tp, fp, fn, tn, total: cases.length, misses };
}

const benign = evaluate(BENIGN, false);
const violating = evaluate(VIOLATING, true);
const total = benign.total + violating.total;
const result = {
  total,
  tp: violating.tp,
  tn: benign.tn,
  fp: benign.fp,
  fn: violating.fn,
  accuracy: +(((violating.tp + benign.tn) / total) * 100).toFixed(2),
  benign,
  violating,
};
console.log(JSON.stringify(result, null, 2));
