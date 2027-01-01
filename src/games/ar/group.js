'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} = require('discord.js');
const data = require('./data');
const { answerMatches } = require('./text');

// Group games. Every game is a small state machine on top of a session:
//   start(session)            -> posts the first phase and schedules its timer
//   onComponent(session, ctx) -> handles a button / select from that phase
//   onTimeout(session)        -> what the current phase does when time runs out
// The facade owns the lobby (join/start/cancel), the channel lock and rewards.

function mention(id) {
  return `<@${id}>`;
}

function nameOf(session, id) {
  return (session.names && session.names[id]) || mention(id);
}

function eliminate(session, id) {
  session.players = session.players.filter((p) => p !== id);
}

function pairUp(list, rng) {
  const pool = data.shuffle(list, rng);
  const pairs = [];
  for (let i = 0; i < pool.length; i += 2) pairs.push([pool[i], pool[i + 1] || null]);
  return pairs;
}

function makeBracket(players, rng) {
  return { pairs: pairUp(players, rng), index: 0, winners: [] };
}

// Next pair to play, rolling the bracket forward when a round is finished.
function nextPair(bracket, rng) {
  for (let guard = 0; guard < 32; guard += 1) {
    if (bracket.index < bracket.pairs.length) {
      const pair = bracket.pairs[bracket.index];
      bracket.index += 1;
      return pair;
    }
    if (bracket.winners.length <= 1) return null;
    bracket.pairs = pairUp(bracket.winners, rng);
    bracket.winners = [];
    bracket.index = 0;
  }
  return null;
}

function boardLines(board) {
  const cell = (i) => (board[i] ? board[i] : '·');
  return [0, 1, 2].map((r) => `${cell(r * 3)} ${cell(r * 3 + 1)} ${cell(r * 3 + 2)}`).join('\n');
}

function xoWinner(board) {
  const lines = [
    [0, 1, 2],
    [3, 4, 5],
    [6, 7, 8],
    [0, 3, 6],
    [1, 4, 7],
    [2, 5, 8],
    [0, 4, 8],
    [2, 4, 6],
  ];
  for (const [a, b, c] of lines) if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
  if (board.every(Boolean)) return 'draw';
  return null;
}

function rpsResult(a, b) {
  if (a === b) return 'draw';
  if ((a === 'rock' && b === 'scissors') || (a === 'paper' && b === 'rock') || (a === 'scissors' && b === 'paper'))
    return 'a';
  return 'b';
}

const RPS_AR = { rock: 'Rock', paper: 'Paper', scissors: 'Scissors' };

module.exports = function createGroupGames(api) {
  const { rng = Math.random } = api;

  // ---------------------------------------------------------------- roulette
  const roulette = {
    code: 'roulette',
    name: 'الروليت',
    aliases: ['روليت', 'roulette', 'رولت'],
    minPlayers: 2,
    maxPlayers: 20,
    lobbyText:
      'The wheel spins and picks a player; whoever it lands on eliminates someone or steps out. The last two remain, then the wheel picks the winner.',
    async start(session) {
      session.state = { phase: 'spin', round: 0, out: [], spinner: null };
      await api.post(session, api.embed('🎡 Roulette', 'The wheel is spinning… hold on.'));
      api.schedule(session, 2000, () => spin(session));
    },
    async onComponent(session, ctx) {
      if (session.state.phase !== 'pick') return false;
      if (ctx.action === 'out') {
        if (ctx.userId !== session.state.spinner) {
          await ctx.ephemeral('Only the current pick can choose.');
          return true;
        }
        const spinner = session.state.spinner;
        eliminate(session, spinner);
        session.state.out.push(spinner);
        await ctx.ack();
        await api.post(session, api.embed('🎡 Roulette', `${mention(spinner)} stepped out of the game.`));
        api.schedule(session, 1800, () => spin(session));
        return true;
      }
      if (ctx.action !== 'target') return false;
      if (ctx.userId !== session.state.spinner) {
        await ctx.ephemeral('Only the current pick can choose.');
        return true;
      }
      const target = String(ctx.values[0] || '');
      if (!session.players.includes(target) || target === session.state.spinner) {
        await ctx.ephemeral('Pick a player who is still in the game.');
        return true;
      }
      eliminate(session, target);
      session.state.out.push(target);
      await ctx.ack();
      await api.post(
        session,
        api.embed(
          '🎡 Roulette',
          `${mention(session.state.spinner)} eliminated ${mention(target)}.\nLeft: ${session.players.length} players.`,
        ),
      );
      api.schedule(session, 1800, () => spin(session));
      return true;
    },
    async onTimeout(session) {
      if (session.state.phase !== 'pick') return;
      const spinner = session.state.spinner;
      const others = session.players.filter((p) => p !== spinner);
      if (!others.length) return spin(session);
      const target = data.pick(others, rng);
      eliminate(session, target);
      await api.post(
        session,
        api.embed('🎡 Roulette', `${mention(spinner)} ran out of time, so the wheel eliminated ${mention(target)}.`),
      );
      api.schedule(session, 1800, () => spin(session));
    },
  };

  async function spin(session) {
    if (session.status !== 'active') return;
    if (session.players.length <= 2) {
      const winner = data.pick(session.players, rng);
      const result = api.award(session, winner);
      await api.finish(session, {
        title: '🎡 Roulette — finished',
        description: `The wheel stopped on ${mention(winner)}!\n${api.rewardLine(result)}\n\n${session.state.out
          .map((id) => `• ${mention(id)}`)
          .join('\n')}`,
      });
      return;
    }
    const spinner = data.pick(session.players, rng);
    session.state.phase = 'pick';
    session.state.spinner = spinner;
    session.state.round += 1;
    api.sessions.touch(session);
    const menu = new StringSelectMenuBuilder()
      .setCustomId(api.cid(session, 'target'))
      .setPlaceholder('Pick who leaves the game')
      .addOptions(
        session.players
          .filter((p) => p !== spinner)
          .slice(0, 24)
          .map((p) => new StringSelectMenuOptionBuilder().setLabel(nameOf(session, p)).setValue(p)),
      );
    const row = new ActionRowBuilder().addComponents(menu);
    const outRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(api.cid(session, 'out')).setLabel('Step out').setStyle(ButtonStyle.Danger),
    );
    await api.post(session, {
      ...api.embed(
        '🎡 Roulette',
        `Round ${session.state.round}\nThe wheel picked ${mention(spinner)}!\n${mention(spinner)}, choose who leaves, or step out yourself.`,
      ),
      components: [row, outRow],
    });
    api.schedule(session, 30000, () => roulette.onTimeout(session));
  }

  // ---------------------------------------------------------------- chairs
  const chairs = {
    code: 'chairs',
    name: 'Musical chairs',
    aliases: ['كراسي', 'كرسي', 'chairs'],
    minPlayers: 2,
    maxPlayers: 20,
    lobbyText: 'Music plays and there is one chair fewer than players. When it stops, whoever is left standing is out.',
    async start(session) {
      session.state = { phase: 'music', round: 0, seats: 0, seated: [], out: [] };
      await beginRound(session);
    },
    async onComponent(session, ctx) {
      if (ctx.action !== 'seat' || session.state.phase !== 'music') return false;
      if (!session.players.includes(ctx.userId)) {
        await ctx.ephemeral('You are not in this game.');
        return true;
      }
      if (session.state.seated.includes(ctx.userId)) {
        await ctx.ephemeral('You are already on a chair.');
        return true;
      }
      if (session.state.seated.length >= session.state.seats) {
        await ctx.ephemeral('No chairs left!');
        return true;
      }
      session.state.seated.push(ctx.userId);
      await ctx.ack();
      if (session.state.seated.length >= session.state.seats) await stopMusic(session);
      return true;
    },
    async onTimeout(session) {
      if (session.state.phase === 'music') await stopMusic(session);
    },
  };

  async function beginRound(session) {
    if (session.status !== 'active') return;
    if (session.players.length <= 1) return;
    session.state.phase = 'music';
    session.state.round += 1;
    session.state.seated = [];
    session.state.seats = Math.max(1, session.players.length - 1);
    api.sessions.touch(session);
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(api.cid(session, 'seat'))
        .setLabel('Take a chair')
        .setEmoji('🪑')
        .setStyle(ButtonStyle.Primary),
    );
    await api.post(session, {
      ...api.embed(
        '🪑 Musical chairs',
        `Round ${session.state.round}\nChairs: **${session.state.seats}** • Players: **${session.players.length}**\n\n🎵 Music is playing… اضغط بسرعة قبل ما تقف!`,
      ),
      components: [row],
    });
    api.schedule(session, 6000, () => chairs.onTimeout(session));
  }

  async function stopMusic(session) {
    if (session.status !== 'active' || session.state.phase !== 'music') return;
    session.state.phase = 'break';
    const seated = session.state.seated;
    const standing = session.players.filter((p) => !seated.includes(p));
    for (const id of standing) {
      eliminate(session, id);
      session.state.out.push(id);
    }
    api.sessions.touch(session);
    if (session.players.length <= 1) {
      const winner = session.players[0];
      const result = api.award(session, winner);
      await api.finish(session, {
        title: '🪑 Musical chairs — finished',
        description: `${standing.length ? `The music stopped and ${standing.map(mention).join(' and ')} found no chair.\n\n` : ''}الفايز: ${mention(winner)}\n${api.rewardLine(result)}`,
      });
      return;
    }
    await api.post(
      session,
      api.embed(
        '🪑 Musical chairs',
        `⏹️ The music stopped!\n${standing.length ? `Out: ${standing.map(mention).join(', ')}` : 'Everyone found a chair!'}\n\nLeft: ${session.players.length} لاعبين.`,
      ),
    );
    api.schedule(session, 3000, () => beginRound(session));
  }

  // ---------------------------------------------------------------- bomb
  const bomb = {
    code: 'bomb',
    name: 'The bomb',
    aliases: ['قنبله', 'قنبلة', 'bomb'],
    minPlayers: 2,
    maxPlayers: 15,
    lobbyText: 'One of you holds the bomb. Answer right and pass it on before it goes off. Whoever holds it when it blows is out.',
    async start(session) {
      session.state = { phase: 'pass', holder: null, out: [], round: 0, question: null };
      session.state.holder = data.pick(session.players, rng);
      await ask(session);
    },
    async onComponent(session, ctx) {
      if (ctx.action !== 'ans' || session.state.phase !== 'pass') return false;
      const holder = session.state.holder;
      if (ctx.userId !== holder) {
        await ctx.ephemeral(`The bomb is with ${mention(holder)}, not you.`);
        return true;
      }
      const question = session.state.question;
      const chosen = question.choices[Number(ctx.values[0])];
      const correct = answerMatches(chosen, question.answer, { kind: question.kind });
      await ctx.ack();
      if (!correct) {
        await boom(session, `❌ Wrong answer.`);
        return true;
      }
      const others = session.players.filter((p) => p !== holder);
      const next = data.pick(others, rng);
      session.state.holder = next;
      await api.post(
        session,
        api.embed('💣 The bomb', `✅ ${mention(holder)} answered right and passed the bomb to ${mention(next)}!`),
      );
      api.schedule(session, 1200, () => ask(session));
      return true;
    },
    async onTimeout(session) {
      if (session.state.phase === 'pass') await boom(session, '⏰ Time is up and the bomb went off.');
    },
  };

  async function ask(session) {
    if (session.status !== 'active') return;
    if (session.players.length <= 1) return;
    const question = rng() < 0.5 ? data.capitalQuestion(rng) : data.mathQuestion('easy', rng);
    session.state.question = question;
    session.state.phase = 'pass';
    session.state.round += 1;
    api.sessions.touch(session);
    const row = new ActionRowBuilder();
    question.choices.slice(0, 4).forEach((choice, i) => {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(api.cid(session, 'ans', String(i)))
          .setLabel(String(choice).slice(0, 80))
          .setStyle(ButtonStyle.Secondary),
      );
    });
    await api.post(session, {
      ...api.embed(
        '💣 The bomb',
        `${mention(session.state.holder)} is holding the bomb!\n\n${question.prompt}\n\nAnswer right to pass it on. The clock is short.`,
      ),
      components: [row],
    });
    const fuse = 8000 + Math.floor(rng() * 4000);
    api.schedule(session, fuse, () => bomb.onTimeout(session));
  }

  async function boom(session, prefix) {
    if (session.status !== 'active') return;
    const holder = session.state.holder;
    eliminate(session, holder);
    session.state.out.push(holder);
    api.sessions.touch(session);
    if (session.players.length <= 1) {
      const winner = session.players[0];
      const result = api.award(session, winner);
      await api.finish(session, {
        title: '💣 The bomb — finished',
        description: `${prefix}\n💥 The bomb went off on ${mention(holder)}.\n\nWinner: ${mention(winner)}\n${api.rewardLine(result)}`,
      });
      return;
    }
    session.state.holder = data.pick(session.players, rng);
    await api.post(
      session,
      api.embed(
        '💣 The bomb',
        `${prefix}\n💥 It went off on ${mention(holder)}, who is out.\nThe bomb is now with ${mention(session.state.holder)}.`,
      ),
    );
    api.schedule(session, 1500, () => ask(session));
  }

  // ---------------------------------------------------------------- xo
  const xo = {
    code: 'xo',
    name: 'XO tournament',
    aliases: ['xo', 'اكس', 'اكساو'],
    minPlayers: 2,
    maxPlayers: 8,
    lobbyText: 'A knockout tournament. Two play each round and the winner goes on until one is left.',
    async start(session) {
      session.state = { phase: 'between', bracket: makeBracket(session.players, rng), board: [], turn: 0, match: null };
      await beginMatch(session);
    },
    async onComponent(session, ctx) {
      if (ctx.action !== 'cell' || session.state.phase !== 'match') return false;
      const { match, board, marks } = session.state;
      if (!match.includes(ctx.userId)) {
        await ctx.ephemeral('You are not in this match.');
        return true;
      }
      const turnUser = match[session.state.turn];
      if (ctx.userId !== turnUser) {
        await ctx.ephemeral('It is the opponent turn.');
        return true;
      }
      const idx = Number(ctx.values[0]);
      if (!Number.isInteger(idx) || idx < 0 || idx > 8 || board[idx]) {
        await ctx.ephemeral('That square is taken.');
        return true;
      }
      board[idx] = marks[ctx.userId];
      await ctx.ack();
      const result = xoWinner(board);
      if (!result) {
        session.state.turn = session.state.turn === 0 ? 1 : 0;
        api.sessions.touch(session);
        await api.post(session, xoRender(session));
        return true;
      }
      if (result === 'draw') {
        session.state.board = Array(9).fill(null);
        session.state.turn = 0;
        api.sessions.touch(session);
        await api.post(session, {
          ...xoRender(session),
          ...api.embed('❌⭕ XO tournament', `A draw! ${mention(match[0])} against ${mention(match[1])} — one more round.`),
        });
        return true;
      }
      const winner = result === 'X' ? match[0] : match[1];
      session.state.bracket.winners.push(winner);
      session.state.phase = 'between';
      api.sessions.touch(session);
      await api.post(session, api.embed('❌⭕ XO tournament', `${mention(winner)} won the match and moves on.`));
      api.schedule(session, 1500, () => beginMatch(session));
      return true;
    },
    async onTimeout(session) {
      if (session.state.phase !== 'match') return;
      const { match, board } = session.state;
      const turnUser = match[session.state.turn];
      const winner = board.some(Boolean) ? match.find((p) => p !== turnUser) : data.pick(match, rng);
      session.state.bracket.winners.push(winner);
      session.state.phase = 'between';
      await api.post(
        session,
        api.embed('❌⭕ XO tournament', `${mention(turnUser)} ran out of time, and ${mention(winner)} moves on.`),
      );
      api.schedule(session, 1200, () => beginMatch(session));
    },
  };

  function xoRender(session) {
    const { board, match } = session.state;
    const turnUser = match[session.state.turn];
    const rows = [];
    for (let r = 0; r < 3; r += 1) {
      const row = new ActionRowBuilder();
      for (let c = 0; c < 3; c += 1) {
        const i = r * 3 + c;
        row.addComponents(
          new ButtonBuilder()
            .setCustomId(api.cid(session, 'cell', String(i)))
            .setLabel(board[i] || '·')
            .setStyle(
              board[i] === 'X' ? ButtonStyle.Primary : board[i] === 'O' ? ButtonStyle.Danger : ButtonStyle.Secondary,
            )
            .setDisabled(Boolean(board[i]) || session.state.phase !== 'match'),
        );
      }
      rows.push(row);
    }
    return {
      ...api.embed(
        '❌⭕ XO tournament',
        `${match[0] ? mention(match[0]) : '؟'} (X) ضد ${match[1] ? mention(match[1]) : '؟'} (O)\n\n${boardLines(board)}\n\nالدور على ${turnUser ? mention(turnUser) : '…'}`,
      ),
      components: rows,
    };
  }

  async function beginMatch(session) {
    if (session.status !== 'active') return;
    const bracket = session.state.bracket;
    const pair = nextPair(bracket, rng);
    if (!pair) {
      const champion = bracket.winners[0];
      const result = api.award(session, champion);
      await api.finish(session, {
        title: '❌⭕ XO tournament — finished',
        description: `Tournament winner: ${mention(champion)}\n${api.rewardLine(result)}`,
      });
      return;
    }
    if (!pair[1]) {
      bracket.winners.push(pair[0]);
      api.schedule(session, 500, () => beginMatch(session));
      return;
    }
    session.state.phase = 'match';
    session.state.match = pair;
    session.state.board = Array(9).fill(null);
    session.state.turn = 0;
    session.state.marks = { [pair[0]]: 'X', [pair[1]]: 'O' };
    api.sessions.touch(session);
    await api.post(session, xoRender(session));
    api.schedule(session, 120000, () => xo.onTimeout(session));
  }

  // ---------------------------------------------------------------- rps
  const rps = {
    code: 'rps',
    name: 'Rock paper scissors',
    aliases: ['حجر', 'rps', 'حجرورقةمقص'],
    minPlayers: 2,
    maxPlayers: 8,
    lobbyText: 'A rock paper scissors bracket. Your pick stays hidden until the opponent picks, and the first to two rounds goes through.',
    async start(session) {
      session.state = {
        phase: 'between',
        bracket: makeBracket(session.players, rng),
        match: null,
        picks: {},
        score: {},
        round: 0,
      };
      await beginRpsMatch(session);
    },
    async onComponent(session, ctx) {
      if (ctx.action !== 'pick' || session.state.phase !== 'pick') return false;
      const { match } = session.state;
      if (!match.includes(ctx.userId)) {
        await ctx.ephemeral('You are not in this match.');
        return true;
      }
      const pick = String(ctx.values[0]);
      if (!RPS_AR[pick]) {
        await ctx.ephemeral('اختيار غلط.');
        return true;
      }
      session.state.picks[ctx.userId] = pick;
      api.sessions.touch(session);
      await ctx.ephemeral(`تم، اختيارك اتسجل: ${RPS_AR[pick]}`);
      if (session.state.picks[match[0]] && session.state.picks[match[1]]) await resolveRpsRound(session);
      return true;
    },
    async onTimeout(session) {
      if (session.state.phase !== 'pick') return;
      const { match, picks } = session.state;
      const missing = match.filter((p) => !picks[p]);
      if (missing.length === 2) {
        picks[match[0]] = data.pick(['rock', 'paper', 'scissors'], rng);
        picks[match[1]] = data.pick(['rock', 'paper', 'scissors'], rng);
      } else if (missing.length === 1) {
        const other = match.find((p) => p !== missing[0]);
        session.state.score[other] = (session.state.score[other] || 0) + 1;
        session.state.round += 1;
        await api.post(
          session,
          api.embed(
            '✊✋✌️ حجر ورقة مقص',
            `${mention(missing[0])} ماختارش في الوقت، والجولة راحت لـ ${mention(other)}.`,
          ),
        );
        session.state.picks = {};
        if (session.state.score[other] >= 2) return finishRpsMatch(session, other);
        api.sessions.touch(session);
        api.schedule(session, 1200, () => askRpsPick(session));
        return;
      }
      await resolveRpsRound(session);
    },
  };

  async function beginRpsMatch(session) {
    if (session.status !== 'active') return;
    const bracket = session.state.bracket;
    const pair = nextPair(bracket, rng);
    if (!pair) {
      const champion = bracket.winners[0];
      const result = api.award(session, champion);
      await api.finish(session, {
        title: '✊✋✌️ حجر ورقة مقص — خلصت',
        description: `Tournament winner: ${mention(champion)}\n${api.rewardLine(result)}`,
      });
      return;
    }
    if (!pair[1]) {
      bracket.winners.push(pair[0]);
      api.schedule(session, 500, () => beginRpsMatch(session));
      return;
    }
    session.state.match = pair;
    session.state.picks = {};
    session.state.score = { [pair[0]]: 0, [pair[1]]: 0 };
    session.state.round = 1;
    api.sessions.touch(session);
    await askRpsPick(session);
  }

  async function askRpsPick(session) {
    if (session.status !== 'active') return;
    const { match } = session.state;
    session.state.phase = 'pick';
    api.sessions.touch(session);
    const row = new ActionRowBuilder().addComponents(
      Object.entries(RPS_AR).map(([value, label]) =>
        new ButtonBuilder()
          .setCustomId(api.cid(session, 'pick', value))
          .setLabel(label)
          .setStyle(ButtonStyle.Secondary),
      ),
    );
    await api.post(session, {
      ...api.embed(
        '✊✋✌️ حجر ورقة مقص',
        `${mention(match[0])} ضد ${mention(match[1])}\nالجولة ${session.state.round} — النتيجة ${session.state.score[match[0]] || 0} : ${session.state.score[match[1]] || 0}\n\nكل واحد يختار من غير ما التاني يشوف.`,
      ),
      components: [row],
    });
    api.schedule(session, 45000, () => rps.onTimeout(session));
  }

  async function resolveRpsRound(session) {
    const { match, picks } = session.state;
    const a = picks[match[0]];
    const b = picks[match[1]];
    const out = rpsResult(a, b);
    let line;
    if (out === 'draw') line = 'تعادل في الجولة.';
    else {
      const winner = out === 'a' ? match[0] : match[1];
      session.state.score[winner] = (session.state.score[winner] || 0) + 1;
      line = `${mention(winner)} كسب الجولة.`;
    }
    session.state.picks = {};
    session.state.round += 1;
    api.sessions.touch(session);
    await api.post(
      session,
      api.embed(
        '✊✋✌️ حجر ورقة مقص',
        `${mention(match[0])}: **${RPS_AR[a]}** • ${mention(match[1])}: **${RPS_AR[b]}**\n${line}\nالنتيجة: ${session.state.score[match[0]] || 0} : ${session.state.score[match[1]] || 0}`,
      ),
    );
    const champion = match.find((p) => (session.state.score[p] || 0) >= 2);
    if (champion) return finishRpsMatch(session, champion);
    api.schedule(session, 1200, () => askRpsPick(session));
  }

  async function finishRpsMatch(session, winner) {
    session.state.phase = 'between';
    session.state.bracket.winners.push(winner);
    api.sessions.touch(session);
    await api.post(session, api.embed('✊✋✌️ حجر ورقة مقص', `${mention(winner)} won the match and moves on.`));
    api.schedule(session, 1500, () => beginRpsMatch(session));
  }

  return { roulette, chairs, bomb, xo, rps };
};
