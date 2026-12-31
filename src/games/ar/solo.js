'use strict';

// Solo race games: the question goes to the channel and the first member to
// type the right answer takes the points. No buttons, no registration.
const data = require('./data');

function lettersOf(word, rng) {
  return data.shuffle(String(word).split(''), rng).join(' ').trim();
}

module.exports = function createSoloGames({ rng = Math.random } = {}) {
  return {
    scramble: {
      code: 'scramble',
      name: 'رتب الأحرف',
      aliases: ['رتب', 'scramble', 'حروف'],
      seconds: 30,
      make() {
        const item = data.pick(data.WORDS, rng);
        return {
          prompt: `رتب الأحرف وطلّع الكلمة:\n\n**${lettersOf(item.word, rng)}**\n\nتلميح: ${item.hint}`,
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
      seconds: 20,
      make() {
        const item = data.pick(data.CAPITALS, rng);
        return {
          prompt: `عاصمة **${item.country}** ايه؟`,
          answer: item.capital,
          kind: 'text',
          seconds: 20,
        };
      },
    },
    flags: {
      code: 'flags',
      name: 'الأعلام',
      aliases: ['اعلام', 'علم', 'flags'],
      seconds: 20,
      make() {
        const item = data.pick(data.FLAGS, rng);
        return {
          prompt: `علم أي دولة ده؟ ${item.flag}`,
          answer: item.country,
          kind: 'text',
          seconds: 20,
        };
      },
    },
    math: {
      code: 'math',
      name: 'رياضيات',
      aliases: ['رياضيات', 'حساب', 'math'],
      seconds: 20,
      make() {
        const item = data.mathQuestion('medium', rng);
        return { prompt: `احسب بسرعة:\n\n**${item.prompt}**`, answer: item.answer, kind: 'number', seconds: 20 };
      },
    },
  };
};
