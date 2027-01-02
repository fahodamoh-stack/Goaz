'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} = require('discord.js');
const { warn } = require('../utils/errors');
const { dayKey, utcDayKey } = require('../systems/xpRules');

const EPH = MessageFlags.Ephemeral;
const DAILY_CAP = 500;
const SESSION_TTL_MS = 15 * 60 * 1000;

function now() {
  return Date.now();
}
function sid() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function norm(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F]/g, '')
    .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
}

function mkId(game, sessionId, action, extra = '') {
  return ['g', game, sessionId, action, extra].filter((x) => x !== undefined && x !== null).join(':');
}
function parseId(customId) {
  const parts = String(customId || '').split(':');
  if (parts[0] !== 'g' || parts.length < 4) return null;
  return { game: parts[1], sessionId: parts[2], action: parts[3], extra: parts.slice(4) };
}
function userLabel(id) {
  return `<@${id}>`;
}

const BANK = {
  scramble: {
    easy: [
      { w: 'apple', hint: 'Fruit' },
      { w: 'cat', hint: 'Animal' },
      { w: 'book', hint: 'You read it' },
      { w: 'game', hint: 'Fun' },
    ],
    medium: [
      { w: 'planet', hint: 'Space' },
      { w: 'winter', hint: 'Season' },
      { w: 'school', hint: 'Place' },
      { w: 'friend', hint: 'Person' },
    ],
    hard: [
      { w: 'javascript', hint: 'Programming' },
      { w: 'discord', hint: 'Platform' },
      { w: 'challenge', hint: 'Hard task' },
      { w: 'algorithm', hint: 'CS' },
    ],
  },
  reverse: {
    easy: ['cat', 'dog', 'sun', 'map', 'red'],
    medium: ['apple', 'house', 'music', 'green', 'river'],
    hard: ['computer', 'keyboard', 'elephant', 'mountain', 'language'],
  },
  tf: {
    easy: [
      { q: 'The sun rises in the east.', a: true },
      { q: 'A cat has five legs.', a: false },
      { q: 'Water freezes at 0°C.', a: true },
      { q: '2 + 2 = 5.', a: false },
    ],
    medium: [
      { q: 'The capital of France is Paris.', a: true },
      { q: 'There are 8 days in a week.', a: false },
      { q: 'Lightning is hotter than the sun surface.', a: true },
      { q: 'Sharks are mammals.', a: false },
    ],
    hard: [
      { q: 'Sound travels faster than light.', a: false },
      { q: 'The human body has 206 bones (adult).', a: true },
      { q: 'Gold chemical symbol is Ag.', a: false },
      { q: 'Venus is the hottest planet in our solar system.', a: true },
    ],
  },
  capital: {
    easy: [
      { country: 'Egypt', capital: 'Cairo' },
      { country: 'France', capital: 'Paris' },
      { country: 'Japan', capital: 'Tokyo' },
      { country: 'Saudi Arabia', capital: 'Riyadh' },
    ],
    medium: [
      { country: 'Canada', capital: 'Ottawa' },
      { country: 'Brazil', capital: 'Brasilia' },
      { country: 'Turkey', capital: 'Ankara' },
      { country: 'Morocco', capital: 'Rabat' },
    ],
    hard: [
      { country: 'Australia', capital: 'Canberra' },
      { country: 'Switzerland', capital: 'Bern' },
      { country: 'Kazakhstan', capital: 'Astana' },
      { country: 'Myanmar', capital: 'Naypyidaw' },
    ],
  },
  emoji: {
    easy: [
      { e: '🦁👑', a: 'lion king' },
      { e: '🌧️☔', a: 'rain' },
      { e: '⚽🥅', a: 'football' },
      { e: '🍎📱', a: 'apple' },
    ],
    medium: [
      { e: '🕷️🧑', a: 'spiderman' },
      { e: '🚢🧊', a: 'titanic' },
      { e: '🧙‍♂️⚡', a: 'harry potter' },
      { e: '🐼🥋', a: 'kung fu panda' },
    ],
    hard: [
      { e: '🧠🏃‍♂️🔥', a: 'mind blown' },
      { e: '👻🚫', a: 'ghostbusters' },
      { e: '⏰💣', a: 'time bomb' },
      { e: '🌍🔥', a: 'global warming' },
    ],
  },
  missing: {
    easy: [
      { q: 'The sky is ___', a: 'blue', choices: ['blue', 'green', 'red', 'black'] },
      { q: 'I drink ___ every day', a: 'water', choices: ['water', 'sand', 'stone', 'fire'] },
    ],
    medium: [
      { q: 'She ___ to school yesterday.', a: 'went', choices: ['went', 'go', 'goes', 'going'] },
      { q: 'The opposite of hot is ___.', a: 'cold', choices: ['cold', 'warm', 'soft', 'fast'] },
    ],
    hard: [
      { q: 'A ___ of lions is called a pride.', a: 'group', choices: ['group', 'school', 'pack', 'swarm'] },
      { q: 'The book was ___ by the author in 1999.', a: 'written', choices: ['written', 'wrote', 'write', 'writing'] },
    ],
  },
  trivia: {
    easy: [
      { q: 'Which planet is known as the Red Planet?', a: 'Mars', choices: ['Mars', 'Venus', 'Jupiter', 'Mercury'] },
      { q: 'How many continents are there on Earth?', a: '7', choices: ['5', '6', '7', '8'] },
      {
        q: 'What gas do plants absorb from the air?',
        a: 'Carbon dioxide',
        choices: ['Carbon dioxide', 'Oxygen', 'Nitrogen', 'Helium'],
      },
      { q: 'Which ocean is the largest?', a: 'Pacific', choices: ['Pacific', 'Atlantic', 'Indian', 'Arctic'] },
    ],
    medium: [
      { q: 'Which element has the chemical symbol Fe?', a: 'Iron', choices: ['Iron', 'Gold', 'Silver', 'Copper'] },
      { q: 'In which year did the first iPhone launch?', a: '2007', choices: ['2005', '2007', '2009', '2010'] },
      {
        q: 'What is the largest mammal on Earth?',
        a: 'Blue whale',
        choices: ['Blue whale', 'Elephant', 'Giraffe', 'Orca'],
      },
      {
        q: 'Which language runs natively in web browsers?',
        a: 'JavaScript',
        choices: ['JavaScript', 'Python', 'C#', 'Go'],
      },
    ],
    hard: [
      {
        q: 'What is the time complexity of binary search?',
        a: 'O(log n)',
        choices: ['O(log n)', 'O(n)', 'O(1)', 'O(n log n)'],
      },
      {
        q: 'Which desert is the largest hot desert in the world?',
        a: 'Sahara',
        choices: ['Sahara', 'Gobi', 'Kalahari', 'Arabian'],
      },
      {
        q: 'Who wrote the novel "1984"?',
        a: 'George Orwell',
        choices: ['George Orwell', 'Aldous Huxley', 'Ray Bradbury', 'Mark Twain'],
      },
      { q: 'Which protocol secures standard HTTPS traffic?', a: 'TLS', choices: ['TLS', 'FTP', 'SMTP', 'ICMP'] },
    ],
  },
  sequence: {
    easy: [
      () => {
        const s = pick([
          [2, 4, 6, 8],
          [1, 3, 5, 7],
          [5, 10, 15, 20],
        ]);
        return {
          q: s.slice(0, 3).join(', ') + ' , ?',
          a: String(s[3]),
          choices: shuffle([String(s[3]), String(s[3] + 1), String(s[3] - 2), String(s[3] + 5)]),
        };
      },
    ],
    medium: [
      () => {
        const a = pick([2, 3]);
        const s = [a, a * 2, a * 4, a * 8];
        return {
          q: s.slice(0, 3).join(', ') + ' , ?',
          a: String(s[3]),
          choices: shuffle([String(s[3]), String(s[3] + a), String(s[3] - 1), String(s[3] + 2)]),
        };
      },
    ],
    hard: [
      () => {
        const b = pick([1, 2, 3]);
        const s = [1 + b, 4 + b, 9 + b, 16 + b];
        return {
          q: s.slice(0, 3).join(', ') + ' , ?',
          a: String(s[3]),
          choices: shuffle([String(s[3]), String(s[3] + 1), String(s[3] - 3), String(s[3] + 4)]),
        };
      },
    ],
  },
};

class GameEngine {
  constructor(app) {
    this.app = app;
    this.sessions = new Map();
    this.timers = new Map();
  }
  key(guildId, sessionId) {
    return `${guildId}:${sessionId}`;
  }
  get(guildId, sessionId) {
    return this.sessions.get(this.key(guildId, sessionId)) || null;
  }
  put(session) {
    this.sessions.set(this.key(session.guildId, session.sessionId), session);
    this.persist(session);
    return session;
  }
  delete(session) {
    this.clearTimer(session.guildId, session.sessionId);
    this.sessions.delete(this.key(session.guildId, session.sessionId));
    this.app.store.deletePath(`games.sessions.${session.guildId}.${session.sessionId}`);
  }
  persist(session) {
    this.app.store.setPath(`games.sessions.${session.guildId}.${session.sessionId}`, {
      sessionId: session.sessionId,
      game: session.game,
      guildId: session.guildId,
      channelId: session.channelId,
      messageId: session.messageId || null,
      ownerId: session.ownerId,
      players: session.players,
      status: session.status,
      state: session.state,
      createdAt: session.createdAt,
      updatedAt: now(),
    });
  }
  schedule(session, ms, fn) {
    this.clearTimer(session.guildId, session.sessionId);
    const key = this.key(session.guildId, session.sessionId);
    const t = setTimeout(() => {
      this.timers.delete(key);
      Promise.resolve(fn()).catch((e) => warn('games', `timer failed ${session.game}:${session.sessionId}`, e));
    }, ms);
    if (typeof t.unref === 'function') t.unref();
    this.timers.set(key, t);
  }
  clearTimer(guildId, sessionId) {
    const key = this.key(guildId, sessionId);
    const t = this.timers.get(key);
    if (t) {
      clearTimeout(t);
      this.timers.delete(key);
    }
  }
  clearAllTimers() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
  canJoin(session, userId) {
    if (!session || session.status !== 'lobby') return 'This game is not open.';
    if (session.players.includes(userId)) return 'You already joined.';
    if (session.players.length >= session.maxPlayers) return 'This game is full.';
    return null;
  }
  bumpStats(guildId, userId, delta = {}) {
    const p = `games.stats.${guildId}.${userId}`;
    const cur = this.app.store.getPath(p, {}) || {};
    const next = {
      ...cur, // keep keys other systems added (e.g. the ! games points/streak)
      gamesPlayed: (Number(cur.gamesPlayed) || 0) + (Number(delta.gamesPlayed) || 0),
      wins: (Number(cur.wins) || 0) + (Number(delta.wins) || 0),
      losses: (Number(cur.losses) || 0) + (Number(delta.losses) || 0),
      draws: (Number(cur.draws) || 0) + (Number(delta.draws) || 0),
      coinsEarned: (Number(cur.coinsEarned) || 0) + (Number(delta.coinsEarned) || 0),
      lastPlayedAt: now(),
    };
    this.app.store.setPath(p, next);
    return next;
  }
  markPlayed(session, userId, result) {
    const d = { gamesPlayed: 1, wins: 0, losses: 0, draws: 0 };
    if (result === 'win') d.wins = 1;
    else if (result === 'loss') d.losses = 1;
    else if (result === 'draw') d.draws = 1;
    this.bumpStats(session.guildId, userId, d);
  }
  async rewardOnce(session, userId, amount, reason) {
    if (!session || !userId || !Number.isFinite(amount) || amount <= 0) return { granted: 0, reason: 'invalid' };
    if (session.players.length < 2 && !SINGLE.has(session.game)) return { granted: 0, reason: 'solo' };
    const recPath = `games.rewards.${session.guildId}.${session.sessionId}.${userId}`;
    if (this.app.store.getPath(recPath)) return { granted: 0, reason: 'duplicate' };
    const day = dayKey();
    // The daily counter moved from the UTC day to the Cairo day. A grant made
    // under the old boundary less than a day ago still counts: the player is
    // held until 24h after it, which lands inside the new day, so the change
    // neither doubles the allowance nor costs a day.
    const lastPath = `games.dailyAt.${session.guildId}.${userId}`;
    const last = this.app.store.getPath(lastPath) || null;
    if (last && last.day === utcDayKey() && last.day !== day && now() - Number(last.at) < 24 * 60 * 60 * 1000) {
      return { granted: 0, reason: 'cap' };
    }
    const dayPath = `games.daily.${session.guildId}.${userId}.${day}`;
    const used = Number(this.app.store.getPath(dayPath, 0)) || 0;
    const left = Math.max(0, DAILY_CAP - used);
    const grant = Math.min(Math.floor(amount), left);
    if (grant <= 0) return { granted: 0, reason: 'cap' };
    this.app.coins.add(session.guildId, userId, grant);
    try {
      if (this.app.levels?.addXp)
        await this.app.levels.addXp(userId, Math.max(1, Math.floor(grant / 10)), { guildId: session.guildId });
    } catch {
      /* XP bonus is best-effort; the coin reward already succeeded */
    }
    this.app.store.setPath(recPath, { amount: grant, reason, at: now() });
    this.app.store.setPath(dayPath, used + grant);
    this.app.store.setPath(lastPath, { day, at: now() });
    this.bumpStats(session.guildId, userId, { coinsEarned: grant, gamesPlayed: 0, wins: 0 });
    return { granted: grant, reason: 'ok' };
  }
}

const SINGLE = new Set([
  'math',
  'scramble',
  'reverse',
  'tf',
  'capital',
  'emoji',
  'missing',
  'sequence',
  'trivia',
  'guess',
]);

const GAMES = {
  ttt: {
    code: 'ttt',
    name: 'Tic Tac Toe',
    minPlayers: 2,
    maxPlayers: 2,
    rewards: { win: 40, draw: 10, lose: 0 },
    makeState: (players) => ({ board: Array(9).fill(null), turn: 0, marks: { [players[0]]: 'X', [players[1]]: 'O' } }),
  },
  rps: {
    code: 'rps',
    name: 'Rock Paper Scissors',
    minPlayers: 2,
    maxPlayers: 2,
    rewards: { win: 30, draw: 10, lose: 0 },
    makeState: (players) => ({ round: 1, picks: {}, score: { [players[0]]: 0, [players[1]]: 0 }, bestOf: 3 }),
  },
  math: { code: 'math', name: 'Math Challenge', minPlayers: 1, maxPlayers: 1, rewards: { win: 20, draw: 0, lose: 0 } },
  scramble: {
    code: 'scramble',
    name: 'Word Scramble',
    minPlayers: 1,
    maxPlayers: 1,
    rewards: { win: 20, draw: 0, lose: 0 },
  },
  reverse: {
    code: 'reverse',
    name: 'Reverse Word',
    minPlayers: 1,
    maxPlayers: 1,
    rewards: { win: 20, draw: 0, lose: 0 },
  },
  tf: { code: 'tf', name: 'True or False', minPlayers: 1, maxPlayers: 1, rewards: { win: 15, draw: 0, lose: 0 } },
  capital: {
    code: 'capital',
    name: 'Capital Quiz',
    minPlayers: 1,
    maxPlayers: 1,
    rewards: { win: 20, draw: 0, lose: 0 },
  },
  emoji: { code: 'emoji', name: 'Emoji Quiz', minPlayers: 1, maxPlayers: 1, rewards: { win: 20, draw: 0, lose: 0 } },
  missing: {
    code: 'missing',
    name: 'Missing Word',
    minPlayers: 1,
    maxPlayers: 1,
    rewards: { win: 20, draw: 0, lose: 0 },
  },
  sequence: {
    code: 'sequence',
    name: 'Number Sequence',
    minPlayers: 1,
    maxPlayers: 1,
    rewards: { win: 25, draw: 0, lose: 0 },
  },
  trivia: {
    code: 'trivia',
    name: 'Trivia',
    minPlayers: 1,
    maxPlayers: 1,
    rewards: { win: 25, draw: 0, lose: 0 },
  },
  guess: {
    code: 'guess',
    name: 'Guess the Number',
    minPlayers: 1,
    maxPlayers: 1,
    rewards: { win: 30, draw: 0, lose: 0 },
  },
};

function rewardFor(gameCode, difficulty) {
  const base = GAMES[gameCode]?.rewards?.win || 20;
  if (difficulty === 'hard') return base + 15;
  if (difficulty === 'medium') return base + 5;
  return base;
}

function makeMathQuestion(difficulty) {
  const d = ['easy', 'medium', 'hard'].includes(difficulty) ? difficulty : 'easy';
  const max = d === 'hard' ? 99 : d === 'medium' ? 50 : 20;
  const ops = d === 'hard' ? ['+', '-', '*'] : ['+', '-'];
  const a = 1 + Math.floor(Math.random() * max);
  const b = 1 + Math.floor(Math.random() * max);
  const op = pick(ops);
  let answer = op === '+' ? a + b : op === '-' ? a - b : a * b;
  const choices = new Set([answer]);
  while (choices.size < 4) {
    const delta = Math.floor(Math.random() * 11) - 5;
    choices.add(answer + (delta === 0 ? 3 : delta));
  }
  return {
    kind: 'choice',
    difficulty: d,
    prompt: `${a} ${op} ${b} = ?`,
    answer,
    choices: shuffle([...choices]),
    deadline: now() + 20000,
  };
}

function makeGuessChoices(target, low, high) {
  const set = new Set([target]);
  const span = Math.max(1, high - low);
  let guard = 0;
  while (set.size < Math.min(4, span + 1) && guard < 40) {
    guard += 1;
    const candidate = low + Math.floor(Math.random() * (span + 1));
    set.add(candidate);
  }
  return [...set].sort((a, b) => a - b);
}

function makeGuessState(difficulty = 'easy') {
  const d = ['easy', 'medium', 'hard'].includes(difficulty) ? difficulty : 'easy';
  const max = d === 'hard' ? 100 : d === 'medium' ? 50 : 20;
  const maxAttempts = d === 'hard' ? 5 : 4;
  const target = 1 + Math.floor(Math.random() * max);
  return {
    kind: 'guess',
    difficulty: d,
    low: 1,
    high: max,
    target,
    answer: target,
    attemptsLeft: maxAttempts,
    maxAttempts,
    hint: `Pick a number between **1** and **${max}**.`,
    prompt: `I picked a number between **1** and **${max}**.`,
    choices: makeGuessChoices(target, 1, max),
  };
}

function makeSingleState(code, difficulty = 'easy') {
  const d = ['easy', 'medium', 'hard'].includes(difficulty) ? difficulty : 'easy';
  if (code === 'guess') return makeGuessState(d);
  if (code === 'trivia') {
    const item = pick(BANK.trivia[d]);
    return { kind: 'choice', difficulty: d, prompt: item.q, answer: item.a, choices: shuffle(item.choices) };
  }
  if (code === 'math') return makeMathQuestion(d);
  if (code === 'scramble') {
    const item = pick(BANK.scramble[d]);
    const scrambled = shuffle(item.w.split('')).join('');
    return {
      kind: 'choice',
      difficulty: d,
      prompt: `Unscramble: **${scrambled}**\nHint: ${item.hint}`,
      answer: item.w,
      choices: shuffle([item.w, ...shuffle(BANK.scramble[d].map((x) => x.w).filter((x) => x !== item.w)).slice(0, 3)]),
    };
  }
  if (code === 'reverse') {
    const word = pick(BANK.reverse[d]);
    return {
      kind: 'choice',
      difficulty: d,
      prompt: `Reverse this word: **${word}**`,
      answer: word.split('').reverse().join(''),
      choices: shuffle([
        word.split('').reverse().join(''),
        word,
        word.slice(1) + word[0],
        word.split('').reverse().slice(1).join('') + word[0] || word,
      ]).slice(0, 4),
    };
  }
  if (code === 'tf') {
    const item = pick(BANK.tf[d]);
    return {
      kind: 'tf',
      difficulty: d,
      prompt: item.q,
      answer: item.a,
      choices: [true, false],
      deadline: now() + 15000,
    };
  }
  if (code === 'capital') {
    const item = pick(BANK.capital[d]);
    const opts = shuffle([
      item.capital,
      ...shuffle(BANK.capital[d].map((x) => x.capital).filter((x) => x !== item.capital)).slice(0, 3),
    ]);
    return {
      kind: 'choice',
      difficulty: d,
      prompt: `Capital of **${item.country}**?`,
      answer: item.capital,
      choices: opts,
    };
  }
  if (code === 'emoji') {
    const item = pick(BANK.emoji[d]);
    const opts = shuffle([item.a, ...shuffle(BANK.emoji[d].map((x) => x.a).filter((x) => x !== item.a)).slice(0, 3)]);
    return { kind: 'choice', difficulty: d, prompt: `Guess: ${item.e}`, answer: item.a, choices: opts };
  }
  if (code === 'missing') {
    const item = pick(BANK.missing[d]);
    return { kind: 'choice', difficulty: d, prompt: item.q, answer: item.a, choices: shuffle(item.choices) };
  }
  if (code === 'sequence') {
    const item = pick(BANK.sequence[d])();
    return { kind: 'choice', difficulty: d, prompt: `Next number: ${item.q}`, answer: item.a, choices: item.choices };
  }
  return makeMathQuestion(d);
}

function tttWinner(board) {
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
function endPayload(session, text) {
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(`${GAMES[session.game]?.name || 'Game'} — Ended`)
    .setDescription(String(text).slice(0, 3900));
  return { embeds: [embed], components: [] };
}
function lobbyRender(session) {
  const game = GAMES[session.game];
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(game.name)
    .setDescription(
      `Host: ${userLabel(session.ownerId)}\nPlayers: ${session.players.map(userLabel).join(', ') || '—'}\nRequired: ${game.minPlayers}-${game.maxPlayers}`,
    )
    .setFooter({ text: `Glory • Session ${session.sessionId}` });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(mkId(session.game, session.sessionId, 'join'))
      .setLabel('Join')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(mkId(session.game, session.sessionId, 'start'))
      .setLabel('Start')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(mkId(session.game, session.sessionId, 'cancel'))
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Danger),
  );
  return { embeds: [embed], components: [row] };
}
function tttRender(session) {
  const { board, turn } = session.state;
  const players = session.players;
  const rows = [];
  for (let r = 0; r < 3; r++) {
    const row = new ActionRowBuilder();
    for (let c = 0; c < 3; c++) {
      const i = r * 3 + c;
      const v = board[i];
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(mkId('ttt', session.sessionId, 'cell', String(i)))
          .setLabel(v ? v : '·')
          .setStyle(v === 'X' ? ButtonStyle.Primary : v === 'O' ? ButtonStyle.Danger : ButtonStyle.Secondary)
          .setDisabled(session.status !== 'active' || Boolean(v)),
      );
    }
    rows.push(row);
  }
  const turnUser = players[turn];
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(
      session.status === 'active' ? `Tic Tac Toe — Turn: ${turnUser ? userLabel(turnUser) : '…'}` : 'Tic Tac Toe',
    )
    .setDescription(
      `X: ${players[0] ? userLabel(players[0]) : 'Waiting…'}\nO: ${players[1] ? userLabel(players[1]) : 'Waiting…'}`,
    )
    .setFooter({ text: 'Glory' });
  return { embeds: [embed], components: rows };
}
function rpsWinner(a, b) {
  if (a === b) return 'draw';
  if ((a === 'rock' && b === 'scissors') || (a === 'paper' && b === 'rock') || (a === 'scissors' && b === 'paper'))
    return 'a';
  return 'b';
}
function rpsRender(session) {
  const { round, score, picks, bestOf } = session.state;
  const [p1, p2] = session.players;
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle('Rock Paper Scissors')
    .setDescription(
      `Round ${round}/${bestOf}\n${userLabel(p1)}: **${score[p1] || 0}**\n${userLabel(p2)}: **${score[p2] || 0}**\n\nPicks: ${picks[p1] ? 'Ready' : 'Pending'} / ${picks[p2] ? 'Ready' : 'Pending'}`,
    )
    .setFooter({ text: 'Glory' });
  const row = new ActionRowBuilder().addComponents(
    ['rock', 'paper', 'scissors'].map((v) =>
      new ButtonBuilder()
        .setCustomId(mkId('rps', session.sessionId, 'pick', v))
        .setLabel(v.charAt(0).toUpperCase() + v.slice(1))
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(session.status !== 'active'),
    ),
  );
  return { embeds: [embed], components: [row] };
}
function singleRender(session) {
  const s = session.state;
  const extraLine =
    s.kind === 'guess'
      ? `\nRange: **${s.low}–${s.high}** • Attempts left: **${s.attemptsLeft}/${s.maxAttempts}**\n${s.hint}`
      : `\n\nDifficulty: **${s.difficulty}**\nTime limit: 20s`;
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(GAMES[session.game].name)
    .setDescription(`${s.prompt}${extraLine}`)
    .setFooter({ text: 'Glory' });
  if (s.kind === 'tf') {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(mkId(session.game, session.sessionId, 'ans', 'true'))
        .setLabel('True')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(mkId(session.game, session.sessionId, 'ans', 'false'))
        .setLabel('False')
        .setStyle(ButtonStyle.Secondary),
    );
    return { embeds: [embed], components: [row] };
  }
  const row = new ActionRowBuilder();
  s.choices.forEach((v, i) =>
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(mkId(session.game, session.sessionId, 'ans', String(i)))
        .setLabel(String(v).slice(0, 80))
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(session.status !== 'active'),
    ),
  );
  return { embeds: [embed], components: [row] };
}

module.exports = class Games {
  constructor(app) {
    this.app = app;
    this.engine = new GameEngine(app);
  }
  clearTimers() {
    this.engine.clearAllTimers();
  }
  definitions() {
    return [
      new SlashCommandBuilder()
        .setName('games')
        .setDescription('Play mini games')
        .addSubcommand((s) => s.setName('menu').setDescription('Open games menu'))
        .addSubcommand((s) =>
          s
            .setName('play')
            .setDescription('Start a game')
            .addStringOption((o) =>
              o
                .setName('game')
                .setDescription('Game')
                .setRequired(true)
                .addChoices(
                  { name: 'Tic Tac Toe (2 players)', value: 'ttt' },
                  { name: 'Rock Paper Scissors (2 players)', value: 'rps' },
                  { name: 'Math Challenge (solo)', value: 'math' },
                  { name: 'Word Scramble (solo)', value: 'scramble' },
                  { name: 'Reverse Word (solo)', value: 'reverse' },
                  { name: 'True or False (solo)', value: 'tf' },
                  { name: 'Capital Quiz (solo)', value: 'capital' },
                  { name: 'Emoji Quiz (solo)', value: 'emoji' },
                  { name: 'Missing Word (solo)', value: 'missing' },
                  { name: 'Number Sequence (solo)', value: 'sequence' },
                  { name: 'Trivia (solo)', value: 'trivia' },
                  { name: 'Guess the Number (solo)', value: 'guess' },
                ),
            )
            .addStringOption((o) =>
              o
                .setName('difficulty')
                .setDescription('Difficulty')
                .addChoices(
                  { name: 'Easy', value: 'easy' },
                  { name: 'Medium', value: 'medium' },
                  { name: 'Hard', value: 'hard' },
                ),
            ),
        )
        .addSubcommand((s) =>
          s
            .setName('profile')
            .setDescription('Show your game stats')
            .addUserOption((o) => o.setName('user').setDescription('User')),
        )
        .addSubcommand((s) => s.setName('leaderboard').setDescription('Show top game winners')),
    ];
  }

  async handleSlash(interaction) {
    const sub = interaction.options.getSubcommand();
    if (sub === 'menu') {
      const row1 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('g:menu:0:play:ttt').setLabel('Tic Tac Toe').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('g:menu:0:play:rps').setLabel('RPS').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('g:menu:0:play:math').setLabel('Math').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('g:menu:0:play:scramble').setLabel('Scramble').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('g:menu:0:play:reverse').setLabel('Reverse').setStyle(ButtonStyle.Secondary),
      );
      const row2 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('g:menu:0:play:tf').setLabel('True/False').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('g:menu:0:play:capital').setLabel('Capital').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('g:menu:0:play:emoji').setLabel('Emoji').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('g:menu:0:play:missing')
          .setLabel('Missing Word')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('g:menu:0:play:sequence').setLabel('Sequence').setStyle(ButtonStyle.Secondary),
      );
      const row3 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('g:menu:0:play:trivia').setLabel('Trivia').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('g:menu:0:play:guess').setLabel('Guess Number').setStyle(ButtonStyle.Secondary),
      );
      const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle('Games')
        .setDescription('Select a game to start.')
        .setFooter({ text: 'Glory' });
      return interaction.reply({ embeds: [embed], components: [row1, row2, row3], flags: EPH });
    }
    if (sub === 'profile') {
      const user = interaction.options.getUser('user') || interaction.user;
      const stats = this.app.store.getPath(`games.stats.${interaction.guildId}.${user.id}`, {}) || {};
      const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle(`Game Profile — ${user.username}`)
        .setDescription(
          `Games: **${stats.gamesPlayed || 0}**\nWins: **${stats.wins || 0}**\nLosses: **${stats.losses || 0}**\nDraws: **${stats.draws || 0}**\nCoins earned: **${stats.coinsEarned || 0}**`,
        )
        .setFooter({ text: 'Glory' });
      return interaction.reply({ embeds: [embed], flags: EPH });
    }
    if (sub === 'leaderboard') {
      const guildStats = this.app.store.getPath(`games.stats.${interaction.guildId}`, {}) || {};
      const top = Object.entries(guildStats)
        .map(([userId, s]) => ({ userId, wins: Number(s?.wins) || 0, coins: Number(s?.coinsEarned) || 0 }))
        .sort((a, b) => b.wins - a.wins || b.coins - a.coins)
        .slice(0, 10);
      const description = top.length
        ? top.map((x, i) => `**${i + 1}.** <@${x.userId}> — ${x.wins} wins (${x.coins} coins)`).join('\n')
        : 'No games played yet.';
      return interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setColor(0x2b2d31)
            .setTitle('Games Leaderboard')
            .setDescription(description)
            .setFooter({ text: 'Glory' }),
        ],
        flags: EPH,
      });
    }
    if (sub === 'play') {
      const game = interaction.options.getString('game', true);
      const difficulty = interaction.options.getString('difficulty') || 'easy';
      return this.startGame(interaction, game, { difficulty });
    }
    return interaction.reply({ content: 'Unknown subcommand.', flags: EPH });
  }

  async startGame(interaction, gameCode, opts = {}) {
    const game = GAMES[gameCode];
    if (!game) return interaction.reply({ content: 'Unknown game.', flags: EPH });
    const session = {
      sessionId: sid(),
      game: game.code,
      guildId: interaction.guildId,
      channelId: interaction.channelId,
      messageId: null,
      ownerId: interaction.user.id,
      players: [interaction.user.id],
      maxPlayers: game.maxPlayers,
      minPlayers: game.minPlayers,
      status: game.minPlayers === 1 ? 'active' : 'lobby',
      state: null,
      createdAt: now(),
      updatedAt: now(),
    };
    if (SINGLE.has(game.code)) {
      session.state = makeSingleState(game.code, opts.difficulty || 'easy');
      const payload = singleRender(session);
      await interaction.reply({ ...payload, allowedMentions: { parse: [] } });
      const msg = await interaction.fetchReply().catch(() => null);
      session.messageId = msg?.id || null;
      this.engine.put(session);
      const timeoutMs = game.code === 'guess' ? 60000 : 20000;
      this.engine.schedule(session, timeoutMs, async () => this.timeoutSingle(session.guildId, session.sessionId));
      return;
    }
    session.state = game.makeState(session.players);
    const payload = lobbyRender(session);
    await interaction.reply({ ...payload, allowedMentions: { parse: [] } });
    const msg = await interaction.fetchReply().catch(() => null);
    session.messageId = msg?.id || null;
    this.engine.put(session);
    this.engine.schedule(session, SESSION_TTL_MS, async () => this.timeoutLobby(session.guildId, session.sessionId));
  }

  async handleComponent(interaction) {
    const parsed = parseId(interaction.customId);
    if (!parsed) return false;
    const { game, sessionId, action, extra } = parsed;
    if (game === 'menu') {
      if (action === 'play') {
        await this.startGame(interaction, extra[0], { difficulty: 'easy' });
        return true;
      }
      return false;
    }
    const session = this.engine.get(interaction.guildId, sessionId);
    if (!session) {
      await interaction.reply({ content: 'This game session expired.', flags: EPH }).catch(() => {});
      return true;
    }
    if (action === 'join') return this.join(interaction, session);
    if (action === 'start') return this.startFromLobby(interaction, session);
    if (action === 'cancel') return this.cancel(interaction, session);
    if (session.status !== 'active') {
      await interaction.reply({ content: 'This game is not active.', flags: EPH }).catch(() => {});
      return true;
    }
    if (!session.players.includes(interaction.user.id)) {
      await interaction.reply({ content: 'You are not part of this game.', flags: EPH }).catch(() => {});
      return true;
    }
    if (game === 'ttt') return this.handleTtt(interaction, session, extra);
    if (game === 'rps') return this.handleRps(interaction, session, extra);
    if (SINGLE.has(game)) return this.handleSingle(interaction, session, extra);
    return false;
  }

  async join(interaction, session) {
    const err = this.engine.canJoin(session, interaction.user.id);
    if (err) return interaction.reply({ content: err, flags: EPH });
    session.players.push(interaction.user.id);
    session.state = GAMES[session.game].makeState(session.players);
    session.updatedAt = now();
    this.engine.put(session);
    await interaction.update({ ...lobbyRender(session), allowedMentions: { parse: [] } });
  }
  async startFromLobby(interaction, session) {
    if (interaction.user.id !== session.ownerId)
      return interaction.reply({ content: 'Only the host can start.', flags: EPH });
    if (session.players.length < session.minPlayers)
      return interaction.reply({ content: `Need at least ${session.minPlayers} players.`, flags: EPH });
    session.status = 'active';
    session.updatedAt = now();
    this.engine.put(session);
    this.engine.schedule(session, SESSION_TTL_MS, async () => this.timeoutGame(session.guildId, session.sessionId));
    const payload = session.game === 'ttt' ? tttRender(session) : rpsRender(session);
    await interaction.update({ ...payload, allowedMentions: { parse: [] } });
  }
  async cancel(interaction, session) {
    if (interaction.user.id !== session.ownerId)
      return interaction.reply({ content: 'Only the host can cancel.', flags: EPH });
    this.engine.delete(session);
    await interaction.update(endPayload(session, 'Game cancelled.'));
  }

  async timeoutLobby(guildId, sessionId) {
    const session = this.engine.get(guildId, sessionId);
    if (!session || session.status !== 'lobby') return;
    this.engine.delete(session);
    await this.editSessionMessage(session, endPayload(session, 'Lobby timed out.')).catch(() => {});
  }
  async timeoutGame(guildId, sessionId) {
    const session = this.engine.get(guildId, sessionId);
    if (!session || session.status !== 'active') return;
    session.status = 'ended';
    this.engine.delete(session);
    await this.editSessionMessage(session, endPayload(session, 'Game timed out.')).catch(() => {});
  }
  async timeoutSingle(guildId, sessionId) {
    const session = this.engine.get(guildId, sessionId);
    if (!session || session.status !== 'active' || !SINGLE.has(session.game)) return;
    session.status = 'ended';
    this.engine.markPlayed(session, session.players[0], 'loss');
    this.engine.delete(session);
    await this.editSessionMessage(
      session,
      endPayload(session, `Time's up. Correct answer: **${session.state.answer}**.`),
    ).catch(() => {});
  }

  async editSessionMessage(session, payload) {
    try {
      const channel = await this.app.client.channels.fetch(session.channelId).catch(() => null);
      if (!channel || !session.messageId) return null;
      const msg = await channel.messages.fetch(session.messageId).catch(() => null);
      if (!msg) return null;
      return await msg.edit(payload);
    } catch (err) {
      warn('games', 'failed to edit game message', err);
      return null;
    }
  }

  async handleTtt(interaction, session, extra) {
    const idx = Number(extra[0]);
    if (!Number.isInteger(idx) || idx < 0 || idx > 8)
      return interaction.reply({ content: 'Invalid move.', flags: EPH });
    const turnUser = session.players[session.state.turn];
    if (interaction.user.id !== turnUser) return interaction.reply({ content: 'Not your turn.', flags: EPH });
    if (session.state.board[idx]) return interaction.reply({ content: 'That cell is taken.', flags: EPH });
    session.state.board[idx] = session.state.marks[turnUser];
    session.state.turn = session.state.turn === 0 ? 1 : 0;
    const winnerMark = tttWinner(session.state.board);
    if (winnerMark) {
      session.status = 'ended';
      const [p1, p2] = session.players;
      let text;
      if (winnerMark === 'draw') {
        this.engine.markPlayed(session, p1, 'draw');
        this.engine.markPlayed(session, p2, 'draw');
        await this.engine.rewardOnce(session, p1, GAMES.ttt.rewards.draw, 'ttt-draw');
        await this.engine.rewardOnce(session, p2, GAMES.ttt.rewards.draw, 'ttt-draw');
        text = `Draw! ${userLabel(p1)} and ${userLabel(p2)} both get a small reward.`;
      } else {
        const winnerId = winnerMark === 'X' ? p1 : p2;
        const loserId = winnerId === p1 ? p2 : p1;
        this.engine.markPlayed(session, winnerId, 'win');
        this.engine.markPlayed(session, loserId, 'loss');
        const r = await this.engine.rewardOnce(session, winnerId, GAMES.ttt.rewards.win, 'ttt-win');
        text = `${userLabel(winnerId)} wins!${r.granted ? ` +${r.granted} coins.` : ''}`;
      }
      this.engine.delete(session);
      return interaction.update(endPayload(session, text));
    }
    this.engine.put(session);
    return interaction.update({ ...tttRender(session), allowedMentions: { parse: [] } });
  }

  async handleRps(interaction, session, extra) {
    const pickv = String(extra[0] || '');
    if (!['rock', 'paper', 'scissors'].includes(pickv))
      return interaction.reply({ content: 'Invalid pick.', flags: EPH });
    // Only the two players may pick. Without this any member who can see the
    // game message could write a pick into the session and drive its updates.
    if (!Array.isArray(session.players) || !session.players.includes(interaction.user.id))
      return interaction.reply({ content: 'This match is not yours to play.', flags: EPH });
    session.state.picks[interaction.user.id] = pickv;
    this.engine.put(session);
    const [p1, p2] = session.players;
    if (!(session.state.picks[p1] && session.state.picks[p2])) {
      await interaction.update({ ...rpsRender(session), allowedMentions: { parse: [] } });
      return interaction.followUp({ content: `Pick locked: **${pickv}**`, flags: EPH }).catch(() => {});
    }
    const a = session.state.picks[p1],
      b = session.state.picks[p2];
    const out = rpsWinner(a, b);
    let roundText = `${userLabel(p1)}: **${a}** | ${userLabel(p2)}: **${b}**\n`;
    if (out === 'draw') roundText += 'Round draw.';
    else {
      const winner = out === 'a' ? p1 : p2;
      session.state.score[winner] = (session.state.score[winner] || 0) + 1;
      roundText += `${userLabel(winner)} wins the round.`;
    }
    session.state.picks = {};
    const need = Math.ceil(session.state.bestOf / 2);
    const s1 = session.state.score[p1] || 0;
    const s2 = session.state.score[p2] || 0;
    if (s1 >= need || s2 >= need || session.state.round >= session.state.bestOf) {
      session.status = 'ended';
      let text;
      if (s1 === s2) {
        this.engine.markPlayed(session, p1, 'draw');
        this.engine.markPlayed(session, p2, 'draw');
        await this.engine.rewardOnce(session, p1, GAMES.rps.rewards.draw, 'rps-draw');
        await this.engine.rewardOnce(session, p2, GAMES.rps.rewards.draw, 'rps-draw');
        text = `${roundText}\n\nDraw game.`;
      } else {
        const winnerId = s1 > s2 ? p1 : p2;
        const loserId = winnerId === p1 ? p2 : p1;
        this.engine.markPlayed(session, winnerId, 'win');
        this.engine.markPlayed(session, loserId, 'loss');
        const r = await this.engine.rewardOnce(session, winnerId, GAMES.rps.rewards.win, 'rps-win');
        text = `${roundText}\n\n${userLabel(winnerId)} wins the match!${r.granted ? ` +${r.granted} coins.` : ''}`;
      }
      this.engine.delete(session);
      return interaction.update(endPayload(session, text));
    }
    session.state.round += 1;
    this.engine.put(session);
    return interaction.update({ ...rpsRender(session), allowedMentions: { parse: [] } });
  }

  async handleSingle(interaction, session, extra) {
    if (interaction.user.id !== session.players[0])
      return interaction.reply({ content: 'Only the player can answer.', flags: EPH });
    if (session.state.kind === 'guess') {
      const idx = Number(extra[0]);
      const guess = Number(session.state.choices[idx]);
      if (!Number.isFinite(guess)) return interaction.reply({ content: 'Invalid choice.', flags: EPH });
      if (guess === session.state.target) {
        session.status = 'ended';
        this.engine.markPlayed(session, session.players[0], 'win');
        const r = await this.engine.rewardOnce(
          session,
          session.players[0],
          rewardFor(session.game, session.state.difficulty),
          'guess-win',
        );
        this.engine.delete(session);
        return interaction.update(
          endPayload(
            session,
            `Correct. The number was **${session.state.target}**.${r.granted ? ` (+${r.granted} coins)` : ''}`,
          ),
        );
      }
      session.state.attemptsLeft -= 1;
      if (session.state.attemptsLeft <= 0) {
        session.status = 'ended';
        this.engine.markPlayed(session, session.players[0], 'loss');
        this.engine.delete(session);
        return interaction.update(endPayload(session, `Out of attempts. The number was **${session.state.target}**.`));
      }
      if (guess < session.state.target) {
        session.state.low = Math.max(session.state.low, guess + 1);
        session.state.hint = `Too low (**${guess}**). Try higher.`;
      } else {
        session.state.high = Math.min(session.state.high, guess - 1);
        session.state.hint = `Too high (**${guess}**). Try lower.`;
      }
      session.state.choices = makeGuessChoices(session.state.target, session.state.low, session.state.high);
      session.updatedAt = now();
      this.engine.put(session);
      this.engine.schedule(session, 60000, async () => this.timeoutSingle(session.guildId, session.sessionId));
      return interaction.update({ ...singleRender(session), allowedMentions: { parse: [] } });
    }
    let correct;
    if (session.state.kind === 'tf') {
      correct = (String(extra[0]) === 'true') === Boolean(session.state.answer);
    } else {
      const idx = Number(extra[0]);
      const choice = session.state.choices[idx];
      correct = norm(choice) === norm(session.state.answer);
    }
    session.status = 'ended';
    this.engine.markPlayed(session, session.players[0], correct ? 'win' : 'loss');
    let text;
    if (correct) {
      const r = await this.engine.rewardOnce(
        session,
        session.players[0],
        rewardFor(session.game, session.state.difficulty),
        `${session.game}-win`,
      );
      text = `Correct. Answer: **${session.state.answer}**${r.granted ? ` (+${r.granted} coins)` : ''}`;
    } else {
      text = `Incorrect. Correct answer: **${session.state.answer}**.`;
    }
    this.engine.delete(session);
    return interaction.update(endPayload(session, text));
  }
};
