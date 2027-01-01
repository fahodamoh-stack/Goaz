'use strict';

// Solo race games, part two: the same "first correct answer wins" shape, with
// the content each command needs. Every definition returns
// { prompt, answer, kind, seconds, alts? } and the facade owns timing, points
// and the channel lock.
const data = require('./data');
const { shuffle } = data;

function letters(word, rng) {
  return shuffle(String(word).split(''), rng).join(' ');
}

function phrase(rng) {
  return data.pick(data.PHRASES, rng);
}

module.exports = function createSoloGames({ rng = Math.random } = {}) {
  return {
    scramble: {
      code: 'scramble',
      name: 'رتب الأحرف',
      aliases: ['رتب', 'scramble', 'حروف'],
      make() {
        const item = data.pick(data.WORDS, rng);
        return {
          prompt: `Unscramble the word:\n\n**${letters(item.word, rng)}**\n\nHint: ${item.hint}`,
          answer: item.word,
          kind: 'text',
          seconds: 30,
        };
      },
    },
    capitals: {
      code: 'capitals',
      name: 'العواصم',
      aliases: ['عواصم', 'عاصمه', 'capitals'],
      make() {
        const item = data.pick(data.CAPITALS, rng);
        return { prompt: `What is the capital of **${item.country}**?`, answer: item.capital, kind: 'text', seconds: 20 };
      },
    },
    flags: {
      code: 'flags',
      name: 'الأعلام',
      aliases: ['اعلام', 'علم', 'flags'],
      make() {
        const item = data.pick(data.FLAGS, rng);
        return { prompt: `Which country is this flag? ${item.flag}`, answer: item.country, kind: 'text', seconds: 20 };
      },
    },
    math: {
      code: 'math',
      name: 'رياضيات',
      aliases: ['رياضيات', 'حساب', 'math'],
      make() {
        const item = data.mathQuestion('medium', rng);
        return { prompt: `Work it out:\n\n**${item.prompt}**`, answer: item.answer, kind: 'number', seconds: 20 };
      },
    },
    fastest: {
      code: 'fastest',
      name: 'الأسرع',
      aliases: ['اسرع', 'الأسرع', 'fastest', 'سباق'],
      make() {
        const text = phrase(rng);
        return {
          prompt: `اكتب الجملة دي بالظبط بأسرع ما يمكن:\n\n**${text}**`,
          answer: text,
          kind: 'text',
          seconds: 25,
        };
      },
    },
    reverse: {
      code: 'reverse',
      name: 'الكلمة المعكوسة',
      aliases: ['عكس', 'معكوسه', 'reverse'],
      make() {
        const item = data.pick(data.WORDS, rng);
        const flipped = String(item.word).split('').reverse().join('');
        return { prompt: `اكتب الكلمة دي مقلوبة صح:\n\n**${flipped}**`, answer: item.word, kind: 'text', seconds: 20 };
      },
    },
    breakdown: {
      code: 'breakdown',
      name: 'فكك الكلمة',
      aliases: ['فكك', 'breakdown'],
      make() {
        const item = data.pick(data.WORDS, rng);
        return {
          prompt: `فكك الحروف وطلّع الكلمة:\n\n**${String(item.word).split('').join(' ')}**`,
          answer: item.word,
          kind: 'text',
          seconds: 20,
        };
      },
    },
    missing: {
      code: 'missing',
      name: 'الكلمة المفقودة',
      aliases: ['الفراغ', 'فراغ', 'missing'],
      make() {
        const item = data.pick(data.MISSING, rng);
        return { prompt: `كمّل الفراغ:\n\n**${item.q}**`, answer: item.a, kind: 'text', seconds: 20 };
      },
    },
    logos: {
      code: 'logos',
      name: 'الشعارات',
      aliases: ['شعارات', 'لوجو', 'logos'],
      make() {
        const item = data.pick(data.LOGOS, rng);
        return {
          prompt: `خمن الشعار:\n\n**${item.clue}**`,
          answer: item.brand,
          alts: item.alts,
          kind: 'text',
          seconds: 25,
        };
      },
    },
    emoji: {
      code: 'emoji',
      name: 'خمن الإيموجي',
      aliases: ['ايموجي', 'إيموجي', 'emoji'],
      make() {
        const item = data.pick(data.EMOJI_QUIZ, rng);
        return {
          prompt: `خمن من الإيموجي:\n\n# ${item.e}`,
          answer: item.a,
          alts: item.alts,
          kind: 'text',
          seconds: 25,
        };
      },
    },
    sequence: {
      code: 'sequence',
      name: 'المتتالية',
      aliases: ['متتاليه', 'تسلسل', 'sequence'],
      make() {
        const kind = Math.floor(rng() * 3);
        let series;
        if (kind === 0) {
          const step = 2 + Math.floor(rng() * 6);
          const start = 1 + Math.floor(rng() * 10);
          series = [0, 1, 2, 3].map((i) => start + i * step);
        } else if (kind === 1) {
          const start = 1 + Math.floor(rng() * 3);
          series = [0, 1, 2, 3].map((i) => start * Math.pow(2, i));
        } else {
          const offset = Math.floor(rng() * 4);
          series = [1, 2, 3, 4].map((n) => n * n + offset);
        }
        return {
          prompt: `الرقم اللي بعده ايه؟\n\n**${series.slice(0, 3).join(' , ')} , ؟**`,
          answer: series[3],
          kind: 'number',
          seconds: 20,
        };
      },
    },
    sort: {
      code: 'sort',
      name: 'رتب الأرقام',
      aliases: ['رتب-الارقام', 'ترتيب', 'sort'],
      make() {
        const set = new Set();
        while (set.size < 5) set.add(1 + Math.floor(rng() * 60));
        const numbers = [...set];
        const answer = numbers.slice().sort((a, b) => a - b);
        return {
          prompt: `رتب الأرقام من الأصغر للأكبر:\n\n**${shuffle(numbers, rng).join(' - ')}**`,
          answer: answer.join(' '),
          kind: 'list',
          seconds: 25,
        };
      },
    },
    tf: {
      code: 'tf',
      name: 'صح أو خطأ',
      aliases: ['صح-خطا', 'صح', 'tf', 'truefalse'],
      make() {
        const item = data.pick(data.TRUE_FALSE, rng);
        return {
          prompt: `صح ولا خطأ؟\n\n**${item.q}**`,
          answer: item.a ? ['صح', 'صحيح', 'true', 'yes'] : ['خطأ', 'خطا', 'غلط', 'false', 'no'],
          kind: 'text',
          seconds: 20,
        };
      },
    },
    who: {
      code: 'who',
      name: 'من هو',
      aliases: ['من-هو', 'مين-ده', 'who'],
      make() {
        const item = data.pick(data.WHO, rng);
        return {
          prompt: `مين الشخصية دي؟\n\n**تلميح 1:** ${item.hints[0]}`,
          answer: item.name,
          alts: item.alts,
          kind: 'text',
          seconds: 40,
          hints: item.hints,
          hintEveryMs: 12000,
        };
      },
    },
  };
};
