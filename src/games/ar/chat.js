'use strict';

// Channel games answered by typing, with more than one round: the whole channel
// plays from the same message, so every phase still owns a timeout.
const data = require('./data');
const { normalize } = require('./text');

function lettersOf(value) {
  return Array.from(normalize(value).replace(/\s+/g, ''));
}

// Green = right letter, right place. Yellow = in the word, wrong place.
function scoreGuess(guess, answer) {
  const target = lettersOf(answer);
  const guessLetters = lettersOf(guess);
  const marks = new Array(target.length).fill('⬛');
  const left = target.slice();
  guessLetters.forEach((letter, i) => {
    if (letter === target[i]) {
      marks[i] = '🟩';
      left[i] = null;
    }
  });
  guessLetters.forEach((letter, i) => {
    if (marks[i] === '🟩') return;
    const at = left.indexOf(letter);
    if (at !== -1) {
      marks[i] = '🟨';
      left[at] = null;
    }
  });
  return marks.join('');
}

module.exports = function createChatGames(api) {
  const { rng = Math.random } = api;

  const woodle = {
    code: 'woodle',
    name: 'وودل',
    aliases: ['woodle', 'ووردل'],
    mode: 'chat',
    lobbyText: 'Guess the word; the squares show what landed: 🟩 right place, 🟨 in the word elsewhere, ⬛ not in the word.',
    start(session) {
      const word = data.pick(data.WOODLE_WORDS, rng);
      session.state = { phase: 'guess', word, rows: [], tries: 6, startedAt: api.now() };
      api.sessions.touch(session);
      return api.post(session, woodle.render(session));
    },
    render(session) {
      const s = session.state;
      const body = [`The word has **${lettersOf(s.word).length}** letters, you get **${s.tries}** tries.`];
      if (s.rows.length) {
        body.push('');
        for (const row of s.rows) body.push(`${row.marks}  ${row.guess} — <@${row.userId}>`);
      } else {
        body.push('', 'Type your guess in chat.');
      }
      return api.card({ title: 'woodle', intro: 'Guess the word letter by letter.', body });
    },
    async onMessage(session, message, content) {
      const guess = normalize(content).replace(/\s+/g, '');
      if (Array.from(guess).length !== lettersOf(session.state.word).length) return false;
      if (session.state.phase !== 'guess') return false;
      const marks = scoreGuess(guess, session.state.word);
      session.state.rows.push({ guess, marks, userId: message.author.id });
      session.state.tries -= 1;
      api.sessions.touch(session);
      if (guess === lettersOf(session.state.word).join('')) {
        const result = api.award(session, message.author.id);
        await api.finish(session, {
          title: 'woodle — win',
          intro: `The word was **${session.state.word}**.`,
          body: [`${marks}  ${guess} — <@${message.author.id}>`, '', api.rewardLine(result)],
          color: api.colors.success,
        });
        return true;
      }
      if (session.state.tries <= 0) {
        await api.finish(session, {
          title: 'woodle — out of tries',
          intro: `No tries left. The word was **${session.state.word}**.`,
          body: session.state.rows.map((row) => `${row.marks}  ${row.guess}`),
          color: api.colors.warning,
        });
        return true;
      }
      await api.post(session, woodle.render(session));
      return true;
    },
    async onTimeout(session) {
      await api.finish(session, {
        title: 'woodle — out of time',
        intro: `The word was **${session.state.word}**.`,
        body: session.state.rows.map((row) => `${row.marks}  ${row.guess}`),
        color: api.colors.warning,
      });
    },
  };

  const guessNumber = {
    code: 'guess',
    name: 'خمن الرقم',
    aliases: ['خمن-الرقم', 'خمن', 'guessnumber', 'خمن-رقم'],
    mode: 'chat',
    lobbyText: 'The bot picked a secret number. Everyone gets 5 tries and the bot says higher or lower.',
    start(session) {
      const max = 100;
      session.state = {
        phase: 'guess',
        target: 1 + Math.floor(rng() * max),
        max,
        tries: 5,
        attempts: {},
        startedAt: api.now(),
      };
      api.sessions.touch(session);
      return api.post(session, guessNumber.render(session));
    },
    render(session) {
      const s = session.state;
      const players = Object.entries(s.attempts)
        .map(([id, used]) => `• <@${id}> — ${used}/${s.tries}`)
        .join('\n');
      return api.card({
        title: 'خمن الرقم',
        intro: `The number is between **1** and **${s.max}**.`,
        body: [`Everyone gets **${s.tries}** tries. Type a number in chat.`, players ? '' : null, players || null].filter(
          (x) => x !== null,
        ),
      });
    },
    async onMessage(session, message, content) {
      const value = Number(String(content).replace(/[^\d-]/g, ''));
      if (!Number.isFinite(value) || value < 1 || value > session.state.max) return false;
      const userId = message.author.id;
      const used = session.state.attempts[userId] || 0;
      if (used >= session.state.tries) {
        await message.react('❌').catch(() => {});
        return true;
      }
      session.state.attempts[userId] = used + 1;
      api.sessions.touch(session);
      if (value === session.state.target) {
        await message.react('✅').catch(() => {});
        const result = api.award(session, userId);
        await api.finish(session, {
          title: 'Guess the number — win',
          intro: `The number was **${session.state.target}**.`,
          body: [`<@${userId}> got there in **${used + 1}** tries.`, api.rewardLine(result)],
          color: api.colors.success,
        });
        return true;
      }
      await message.react(value < session.state.target ? '⬆️' : '⬇️').catch(() => {});
      if (used + 1 >= session.state.tries) {
        await message.channel
          .send({
            content: `<@${userId}> is out of tries.`,
            allowedMentions: { parse: [] },
          })
          .catch(() => {});
      }
      return true;
    },
    async onTimeout(session) {
      await api.finish(session, {
        title: 'خمن الرقم — الوقت خلص',
        intro: `The number was **${session.state.target}**.`,
        body: ['محدش وصله في الوقت.'],
        color: api.colors.warning,
      });
    },
  };

  return { woodle, guessNumber };
};
