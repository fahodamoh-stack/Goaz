'use strict';

// Tests for the Arabic ! games: channel lock + crash recovery, shared points,
// the five group games and the solo race games.
const { test, run, assert, eq } = require('./helpers/harness');
const { Coins } = require('../src/systems/coins');
const GamesAr = require('../src/games/ar');
const { ChannelLocks } = require('../src/games/ar/locks');

const GUILD = 'g1';

function fakeStore() {
  const data = {};
  const parts = (p) => String(p).split('.');
  return {
    data,
    getPath(p, fallback = undefined) {
      let cur = data;
      for (const part of parts(p)) {
        if (cur === null || typeof cur !== 'object' || !(part in cur)) return fallback;
        cur = cur[part];
      }
      return cur === undefined ? fallback : cur;
    },
    setPath(p, value) {
      const list = parts(p);
      let cur = data;
      for (let i = 0; i < list.length - 1; i += 1) {
        if (typeof cur[list[i]] !== 'object' || cur[list[i]] === null) cur[list[i]] = {};
        cur = cur[list[i]];
      }
      cur[list[list.length - 1]] = value;
    },
    deletePath(p) {
      const list = parts(p);
      let cur = data;
      for (let i = 0; i < list.length - 1; i += 1) {
        if (typeof cur[list[i]] !== 'object' || cur[list[i]] === null) return;
        cur = cur[list[i]];
      }
      delete cur[list[list.length - 1]];
    },
  };
}

// Deterministic rng so a roulette spin or a shuffled bracket is reproducible.
function seeded(seed = 42) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

function fakeTimers() {
  const queue = [];
  return {
    queue,
    set(fn, ms) {
      const timer = { fn, ms, cancelled: false };
      queue.push(timer);
      return timer;
    },
    clear(timer) {
      if (timer) timer.cancelled = true;
    },
    pending() {
      return queue.filter((t) => !t.cancelled);
    },
  };
}

function makeMessage(id, payload) {
  const msg = {
    id,
    payload,
    edits: 0,
    async edit(next) {
      msg.payload = next;
      msg.edits += 1;
      return msg;
    },
    async delete() {},
  };
  return msg;
}

let messageSeq = 0;
function fakeChannel(id = 'c1') {
  const messages = new Map();
  const channel = {
    id,
    sent: [],
    async send(payload) {
      messageSeq += 1;
      const msg = makeMessage(`m${messageSeq}`, payload);
      messages.set(msg.id, msg);
      channel.sent.push(msg);
      return msg;
    },
    messages: {
      async fetch(mid) {
        return messages.get(mid) || null;
      },
    },
    last() {
      return channel.sent[channel.sent.length - 1] || null;
    },
    text() {
      const msg = channel.last();
      if (!msg) return '';
      const embed = msg.payload && msg.payload.embeds ? msg.payload.embeds[0] : null;
      return embed && embed.data ? `${embed.data.title || ''}\n${embed.data.description || ''}` : '';
    },
    allText() {
      return channel.sent
        .map((msg) => {
          const embed = msg.payload && msg.payload.embeds ? msg.payload.embeds[0] : null;
          return embed && embed.data ? `${embed.data.title || ''}\n${embed.data.description || ''}` : '';
        })
        .join('\n');
    },
  };
  return channel;
}

function member(id, name, { admin = false } = {}) {
  return { id, displayName: name, permissions: { has: () => admin } };
}

function commandMessage(channel, userId, content, name = userId, opts = {}) {
  const msg = {
    reacts: [],
    async react(emoji) {
      msg.reacts.push(emoji);
      return true;
    },
    id: `cmd-${userId}-${Math.random().toString(36).slice(2, 7)}`,
    content,
    guild: { id: GUILD },
    channel,
    author: { id: userId, username: name, bot: false },
    member: member(userId, name, opts),
  };
  return msg;
}

function interaction(channel, customId, userId, { values = null, admin = false } = {}) {
  const record = { replies: [], deferred: 0 };
  return {
    record,
    customId,
    values,
    guildId: GUILD,
    channelId: channel.id,
    user: { id: userId, username: userId },
    member: member(userId, userId, { admin }),
    async reply(payload) {
      record.replies.push(payload);
      return payload;
    },
    async deferUpdate() {
      record.deferred += 1;
    },
    async update(payload) {
      record.replies.push(payload);
      return payload;
    },
  };
}

function world({ seed = 7, store = null } = {}) {
  const s = store || fakeStore();
  const timers = fakeTimers();
  const coins = new Coins(s);
  const app = {
    store: s,
    coins,
    levels: { addXp: async () => {} },
    settings: { role: () => null },
    client: { channels: { fetch: async () => null } },
  };
  const games = new GamesAr(app, { rng: seeded(seed), timers, now: () => 1_800_000_000_000 });
  games.points.updateConfig(GUILD, { happyHour: { enabled: false } });
  return { store: s, timers, coins, app, games };
}

async function tick(w) {
  const pending = w.timers.pending();
  if (!pending.length) return false;
  const timer = pending.slice().sort((a, b) => a.ms - b.ms)[0];
  timer.cancelled = true;
  w.timers.queue.splice(w.timers.queue.indexOf(timer), 1);
  await timer.fn();
  return true;
}

// ---------------------------------------------------------------- locks

test('locks: one game per channel, guarded release, stale lock expiry', () => {
  const store = fakeStore();
  let now = 1000;
  const locks = new ChannelLocks({ store, now: () => now, ttlMs: 5000 });
  eq(locks.acquire('g', 'c', { game: 'roulette', sessionId: 's1' }).ok, true);
  const blocked = locks.acquire('g', 'c', { game: 'bomb', sessionId: 's2' });
  eq(blocked.ok, false, 'second game refused while the first holds the channel');
  eq(blocked.holder.game, 'roulette');
  eq(locks.release('g', 'c', 's2'), false, 'a different session cannot free the lock');
  eq(locks.acquire('g', 'c', { game: 'bomb', sessionId: 's2' }).ok, false);
  eq(locks.release('g', 'c', 's1'), true);
  eq(locks.acquire('g', 'c', { game: 'bomb', sessionId: 's2' }).ok, true, 'channel free after release');

  now += 6000; // TTL passes: a crashed handler cannot lock the channel forever
  eq(locks.acquire('g', 'c', { game: 'xo', sessionId: 's3' }).ok, true);
});

test('boot: a restart clears stored sessions and channel locks', async () => {
  const store = fakeStore();
  const first = world({ store });
  const channel = fakeChannel();
  await first.games.handleText(commandMessage(channel, 'u1', '!روليت', 'نورة'));
  assert(store.getPath('games.ar.locks.g1.c1'), 'lock persisted while the game runs');

  const second = world({ store });
  eq(store.getPath('games.ar.locks.g1.c1'), undefined, 'lock gone after restart');
  eq(second.games.recovered.sessions, 1, 'the dead session was reported and cleared');
  const channel2 = fakeChannel();
  eq(await second.games.handleText(commandMessage(channel2, 'u2', '!روليت', 'خالد')), true, 'games work again');
});

// ---------------------------------------------------------------- answers

test('answers: Arabic digits, hamza forms, spacing and number signs', () => {
  const { answerMatches } = require('../src/games/ar/text');
  eq(answerMatches('٤٢', '42', { kind: 'number' }), true, 'Arabic-Indic digits read as numbers');
  eq(answerMatches('42', 42, { kind: 'number' }), true);
  eq(answerMatches('-5', '5', { kind: 'number' }), false, 'a negative is not a positive');
  eq(answerMatches('القاهره', 'القاهرة'), true, 'taa marbuta and hamza collapse');
  eq(answerMatches('ابو ظبي', 'ابوظبي'), true, 'spacing is forgiven');
  eq(answerMatches('رياض', 'الرياض'), true, 'a missing definite article still counts');
  eq(answerMatches('كلام', 'الرياض'), false);
  eq(answerMatches('', 'الرياض'), false, 'an empty message never wins');
});

// ---------------------------------------------------------------- points

test('points: per-win points, streak bonus, happy hour, coins, leaderboard', () => {
  const w = world();
  const points = w.games.points;
  points.updateConfig(GUILD, { winPoints: 10, streakStep: 5, streakCap: 20 });

  const first = points.award(GUILD, 'u1', { game: 'scramble', speedMs: 3200 });
  eq(first.points, 10, 'first win pays the base');
  eq(first.bonus, 0);
  eq(first.streak, 1);
  eq(w.coins.balance(GUILD, 'u1'), 10, 'the wallet is the existing coin balance');

  const second = points.award(GUILD, 'u1', { game: 'scramble', speedMs: 1500 });
  eq(second.points, 15, 'second straight win pays the streak bonus');
  eq(second.streak, 2);
  eq(w.coins.balance(GUILD, 'u1'), 25);
  eq(points.stats(GUILD, 'u1').fastestMs, 1500, 'fastest answer kept');

  // Happy hour doubles the whole award.
  points.updateConfig(GUILD, { happyHour: { enabled: true, from: 0, to: 24, multiplier: 2 } });
  const happy = points.award(GUILD, 'u1', { game: 'scramble' });
  eq(happy.multiplier, 2);
  eq(happy.points, 40, '(10 base + 10 streak bonus for a third straight win) x2');

  points.markLoss(GUILD, 'u1', { game: 'scramble' });
  eq(points.stats(GUILD, 'u1').streak, 0, 'a loss ends the streak');

  points.award(GUILD, 'u2', { game: 'math' });
  const board = points.leaderboard(GUILD, 10);
  eq(board[0].userId, 'u1', 'leaderboard ranks by game points');
  eq(board.length, 2);

  eq(points.reset(GUILD), 2, 'guild reset reports how many players it cleared');
  eq(points.leaderboard(GUILD).length, 0);
});

// ---------------------------------------------------------------- solo

test('solo: first correct answer wins, wrong answers are ignored, lock releases', async () => {
  const w = world();
  const channel = fakeChannel();
  eq(await w.games.handleText(commandMessage(channel, 'host', '!عواصم', 'نورة')), true, 'command starts the game');
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  assert(session, 'solo session created');
  eq(session.status, 'active');
  const answer = session.state.answer;

  // A second game in the same channel is refused while this one runs.
  eq(await w.games.handleText(commandMessage(channel, 'host', '!رياضيات', 'نورة')), true);
  eq(w.games.sessions.inChannel(GUILD, channel.id).game, 'capitals', 'still the first game');
  assert(channel.text().includes('في لعبة شغالة') || channel.text().includes('عاصمة'), 'refusal is posted');

  const wrong = commandMessage(channel, 'u2', 'كلام عشوائي', 'خالد');
  eq(await w.games.handleText(wrong), false, 'a wrong answer is left as normal chat');
  eq(w.games.sessions.inChannel(GUILD, channel.id).status, 'active');

  const right = commandMessage(channel, 'u3', answer, 'سارة');
  eq(await w.games.handleText(right), true, 'the right answer is consumed');
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'session closed');
  eq(w.games.locks.peek(GUILD, channel.id), null, 'channel lock released');
  eq(w.coins.balance(GUILD, 'u3'), 10, 'winner paid from the shared wallet');
  eq(w.games.points.stats(GUILD, 'u3').wins, 1);
  assert(channel.allText().includes('فوز'), 'win message posted');

  // The same answer a second time must not pay twice.
  eq(await w.games.handleText(commandMessage(channel, 'u4', answer, 'راكان')), false);
  eq(w.coins.balance(GUILD, 'u4'), 0);
});

test('solo: timeout reveals the answer and frees the channel', async () => {
  const w = world();
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'host', '!رتب', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  const answer = session.state.answer;
  await tick(w);
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'timed out session cleared');
  eq(w.games.locks.peek(GUILD, channel.id), null, 'lock released after timeout');
  assert(channel.text().includes(answer), 'answer revealed');
  eq(w.coins.balance(GUILD, 'host'), 0, 'nobody paid for a timeout');
});

// ---------------------------------------------------------------- roulette

test('roulette: lobby, spin, elimination, last two, winner paid', async () => {
  const w = world({ seed: 11 });
  const channel = fakeChannel();
  const host = 'u1';
  await w.games.handleText(commandMessage(channel, host, '!روليت', 'نورة'));
  let session = w.games.sessions.inChannel(GUILD, channel.id);
  eq(session.status, 'lobby');
  const joinId = () => `ga:roulette:${session.id}:join`;
  const startId = `ga:roulette:${session.id}:start`;

  await w.games.handleComponent(interaction(channel, joinId(), 'u2'));
  await w.games.handleComponent(interaction(channel, joinId(), 'u3'));
  eq(session.players.length, 3, 'three players registered');
  eq(w.games.sessions.inChannel(GUILD, channel.id).players.length, 3);

  // Only the host can start.
  const stranger = interaction(channel, startId, 'u9');
  await w.games.handleComponent(stranger);
  eq(stranger.record.replies.length, 1, 'non-host told the host starts');
  eq(w.games.sessions.inChannel(GUILD, channel.id).status, 'lobby');

  await w.games.handleComponent(interaction(channel, startId, host));
  session = w.games.sessions.get(session.id);
  eq(session.status, 'active');
  await tick(w); // the spin timer
  eq(session.state.phase, 'pick');
  const spinner = session.state.spinner;
  assert(session.players.includes(spinner), 'spinner is a player');

  const target = session.players.find((p) => p !== spinner);
  await w.games.handleComponent(
    interaction(channel, `ga:roulette:${session.id}:target`, spinner, { values: [target] }),
  );
  eq(session.players.includes(target), false, 'target eliminated');
  eq(session.players.length, 2);

  await tick(w); // second spin decides the winner among the last two
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'game finished');
  const winner = session.players[0];
  eq(w.coins.balance(GUILD, winner), 10, 'winner paid');
  eq(w.games.points.stats(GUILD, winner).wins, 1);
  eq(w.games.points.stats(GUILD, target).losses, 1, 'eliminated players recorded a loss');
  assert(channel.text().includes('خلصت'), 'end message posted');
  eq(w.games.locks.peek(GUILD, channel.id), null, 'lock released');
});

test('roulette: an expired pick is resolved automatically and never leaves the channel locked', async () => {
  const w = world({ seed: 3 });
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!روليت', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  await w.games.handleComponent(interaction(channel, `ga:roulette:${session.id}:join`, 'u2'));
  await w.games.handleComponent(interaction(channel, `ga:roulette:${session.id}:join`, 'u3'));
  await w.games.handleComponent(interaction(channel, `ga:roulette:${session.id}:start`, 'u1'));
  await tick(w); // spin
  eq(session.state.phase, 'pick');
  await tick(w); // the 30s pick timeout eliminates a player on its own
  eq(session.players.length, 2, 'the bot eliminated someone on its own');
  await tick(w); // last spin decides the winner
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'game completed');
  eq(w.games.locks.peek(GUILD, channel.id), null);
});

// ---------------------------------------------------------------- chairs

test('chairs: music stops, whoever is standing is out, last one wins', async () => {
  const w = world({ seed: 5 });
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!كراسي', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  for (const id of ['u2', 'u3'])
    await w.games.handleComponent(interaction(channel, `ga:chairs:${session.id}:join`, id));
  await w.games.handleComponent(interaction(channel, `ga:chairs:${session.id}:start`, 'u1'));
  eq(session.state.phase, 'music');
  eq(session.state.seats, 2, 'three players, two chairs');

  await w.games.handleComponent(interaction(channel, `ga:chairs:${session.id}:seat`, 'u1'));
  await w.games.handleComponent(interaction(channel, `ga:chairs:${session.id}:seat`, 'u2'));
  eq(session.state.phase, 'break', 'the last chair stops the music');
  eq(session.players.length, 2, 'the standing player left the game');
  eq(session.players.includes('u3'), false);

  await tick(w); // next round
  eq(session.state.phase, 'music');
  eq(session.state.seats, 1);
  await w.games.handleComponent(interaction(channel, `ga:chairs:${session.id}:seat`, 'u1'));
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'game over');
  eq(w.coins.balance(GUILD, 'u1'), 10, 'winner paid');
  eq(w.games.locks.peek(GUILD, channel.id), null);
});

// ---------------------------------------------------------------- bomb

test('bomb: a wrong answer explodes on the holder, the other player wins', async () => {
  const w = world({ seed: 9 });
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!قنبلة', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  await w.games.handleComponent(interaction(channel, `ga:bomb:${session.id}:join`, 'u2'));
  await w.games.handleComponent(interaction(channel, `ga:bomb:${session.id}:start`, 'u1'));
  eq(session.state.phase, 'pass');
  const holder = session.state.holder;
  const other = session.players.find((p) => p !== holder);
  const question = session.state.question;
  const wrongIndex = question.choices.findIndex((c) => String(c) !== String(question.answer));

  // A non-holder cannot answer for the holder.
  const snoop = interaction(channel, `ga:bomb:${session.id}:ans:${wrongIndex}`, other);
  await w.games.handleComponent(snoop);
  eq(session.players.length, 2, 'only the holder can pass the bomb');

  await w.games.handleComponent(interaction(channel, `ga:bomb:${session.id}:ans:${wrongIndex}`, holder));
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'boom ended the two player game');
  eq(w.coins.balance(GUILD, other), 10, 'survivor paid');
  eq(w.games.locks.peek(GUILD, channel.id), null);
});

test('bomb: a correct answer passes the bomb instead of exploding', async () => {
  const w = world({ seed: 4 });
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!قنبلة', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  await w.games.handleComponent(interaction(channel, `ga:bomb:${session.id}:join`, 'u2'));
  await w.games.handleComponent(interaction(channel, `ga:bomb:${session.id}:join`, 'u3'));
  await w.games.handleComponent(interaction(channel, `ga:bomb:${session.id}:start`, 'u1'));
  const holder = session.state.holder;
  const question = session.state.question;
  const rightIndex = question.choices.findIndex((c) => String(c) === String(question.answer));
  await w.games.handleComponent(interaction(channel, `ga:bomb:${session.id}:ans:${rightIndex}`, holder));
  eq(session.players.length, 3, 'nobody eliminated on a correct answer');
  assert(session.state.holder !== holder, 'bomb moved to another player');
  await tick(w); // next question
  eq(session.state.phase, 'pass');
});

// ---------------------------------------------------------------- xo

test('xo: a two player tournament plays to a champion', async () => {
  const w = world({ seed: 2 });
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!xo', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  await w.games.handleComponent(interaction(channel, `ga:xo:${session.id}:join`, 'u2'));
  await w.games.handleComponent(interaction(channel, `ga:xo:${session.id}:start`, 'u1'));
  const [x, o] = session.state.match;
  eq(session.state.marks[x], 'X');

  const cell = (i, user) => interaction(channel, `ga:xo:${session.id}:cell:${i}`, user);
  await w.games.handleComponent(cell(0, x));
  // Out of turn is refused.
  const early = await w.games.handleComponent(cell(4, x));
  eq(early, true);
  await w.games.handleComponent(cell(1, o));
  await w.games.handleComponent(cell(4, x));
  await w.games.handleComponent(cell(2, o));
  await w.games.handleComponent(cell(8, x));
  eq(session.state.phase, 'between', 'match decided');
  await tick(w); // next match -> bracket exhausted -> champion
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'tournament finished');
  eq(w.coins.balance(GUILD, x), 10, 'champion paid');
  eq(w.games.points.stats(GUILD, o).losses, 1);
  eq(w.games.locks.peek(GUILD, channel.id), null);
});

// ---------------------------------------------------------------- rps

test('rps: hidden picks, best of three, champion advances', async () => {
  const w = world({ seed: 6 });
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!حجر', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  await w.games.handleComponent(interaction(channel, `ga:rps:${session.id}:join`, 'u2'));
  await w.games.handleComponent(interaction(channel, `ga:rps:${session.id}:start`, 'u1'));
  const [a, b] = session.state.match;

  const pick = (user, value) => interaction(channel, `ga:rps:${session.id}:pick:${value}`, user);
  // Round 1: a picks rock, b picks scissors -> a leads.
  await w.games.handleComponent(pick(a, 'rock'));
  eq(session.state.phase, 'pick', 'waiting for the second pick');
  await w.games.handleComponent(pick(b, 'scissors'));
  eq(session.state.score[a], 1);
  await tick(w); // next round
  await w.games.handleComponent(pick(a, 'rock'));
  await w.games.handleComponent(pick(b, 'scissors'));
  eq(session.state.score[a], 2);
  await tick(w); // match over -> next match
  await tick(w); // bracket exhausted -> champion
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'tournament finished');
  eq(w.coins.balance(GUILD, a), 10, 'champion paid');
  eq(w.games.locks.peek(GUILD, channel.id), null);
});

test('rps: a missing pick loses the round instead of hanging the match', async () => {
  const w = world({ seed: 8 });
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!rps', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  await w.games.handleComponent(interaction(channel, `ga:rps:${session.id}:join`, 'u2'));
  await w.games.handleComponent(interaction(channel, `ga:rps:${session.id}:start`, 'u1'));
  const [a, b] = session.state.match;
  await w.games.handleComponent(interaction(channel, `ga:rps:${session.id}:pick:rock`, a));
  await tick(w); // 45s pick timeout
  eq(session.state.score[a], 1, 'the player who did not pick loses the round');
  eq(session.state.score[b], 0);
});

// ---------------------------------------------------------------- commands

test('commands: help, profile, leaderboard, cancel and admin reset', async () => {
  const w = world();
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!الالعاب', 'نورة'));
  assert(channel.text().includes('ألعاب جماعية'), 'help lists the group games');
  assert(channel.text().includes('روليت'), 'help lists roulette');

  w.games.points.award(GUILD, 'u1', { game: 'math' });
  await w.games.handleText(commandMessage(channel, 'u1', '!نقاطي', 'نورة'));
  assert(channel.text().includes('النقاط'), 'profile shows points');
  await w.games.handleText(commandMessage(channel, 'u2', '!المتصدرين', 'خالد'));
  assert(channel.text().includes('u1'), 'leaderboard lists the top player');

  // Cancel: a stranger cannot cancel, the host can.
  await w.games.handleText(commandMessage(channel, 'host', '!روليت', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  await w.games.handleText(commandMessage(channel, 'other', '!الغاء', 'خالد'));
  assert(w.games.sessions.get(session.id), 'a non-host cancel is refused');
  await w.games.handleText(commandMessage(channel, 'host', '!الغاء', 'نورة'));
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'host cancelled');
  eq(w.games.locks.peek(GUILD, channel.id), null, 'lock released on cancel');

  // Reset is admin only.
  await w.games.handleText(commandMessage(channel, 'other', '!تصفير', 'خالد'));
  eq(w.games.points.leaderboard(GUILD).length, 1, 'non-admin cannot reset');
  await w.games.handleText(commandMessage(channel, 'admin', '!تصفير', 'أدمن', { admin: true }));
  eq(w.games.points.leaderboard(GUILD).length, 0, 'admin reset cleared the board');
});

test('games never shadow a real bot command', async () => {
  const w = world();
  w.app.registry = { get: (name) => (name === 'الالعاب' ? { name: 'games' } : null) };
  const channel = fakeChannel();
  eq(
    await w.games.handleText(commandMessage(channel, 'u1', '!الالعاب', 'نورة')),
    false,
    'the bot command keeps its name',
  );
  eq(channel.sent.length, 0, 'the games stay out of the way');
});

test('unknown ! commands are left for the rest of the bot', async () => {
  const w = world();
  const channel = fakeChannel();
  eq(await w.games.handleText(commandMessage(channel, 'u1', '!حاجة-مش-لعبة', 'نورة')), false);
  eq(channel.sent.length, 0, 'nothing posted for an unknown command');
  eq(await w.games.handleText(commandMessage(channel, 'u1', 'كلام عادي', 'نورة')), false);
});

// ================================================================ batch two

async function startLobbyGame(w, channel, code, players) {
  const [host, ...rest] = players;
  await w.games.handleText(commandMessage(channel, host, `!${code}`, host));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  assert(session, `lobby created for ${code}`);
  for (const id of rest)
    await w.games.handleComponent(interaction(channel, `ga:${session.game}:${session.id}:join`, id));
  await w.games.handleComponent(interaction(channel, `ga:${session.game}:${session.id}:start`, host));
  return session;
}

test('cards: lowercase bold title, one quoted body, no footer', () => {
  const { card } = require('../src/games/ar/ui');
  const out = card({
    title: 'XO Test',
    intro: 'سطر تعريف',
    sections: [{ heading: 'قسم', text: '• أول\n• تاني' }],
  });
  const data = out.embeds[0].data;
  eq(data.description.split('\n')[0], '**XO test**', 'title is bold and lowercase, the acronym kept');
  eq(data.footer, undefined, 'no footer');
  eq(data.title, undefined, 'the title lives in the body, not the embed title');
  const lines = data.description.split('\n').slice(4);
  for (const line of lines) assert(line.startsWith('>'), `every body line is quoted: ${line}`);
  assert(data.description.includes('> • تاني'), 'a list stays inside the quote');
});

test('help lists the second batch of games', async () => {
  const w = world();
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!الالعاب', 'نورة'));
  const text = channel.text();
  for (const name of ['المافيا', 'الجاسوس', 'المحتال', 'المزاد', 'الاختباء', 'وودل', 'خمن الرقم', 'الذاكرة', 'من هو']) {
    assert(text.includes(name), `help lists ${name}`);
  }
});

test('spy: voting out the spy pays the crew', async () => {
  const w = world({ seed: 21 });
  const channel = fakeChannel();
  const session = await startLobbyGame(w, channel, 'جاسوس', ['u1', 'u2', 'u3']);
  const spy = session.state.culprit;
  const crew = session.players.filter((id) => id !== spy);
  await tick(w); // the reveal timer opens the vote
  eq(session.state.phase, 'vote');
  for (const id of crew) {
    await w.games.handleComponent(interaction(channel, `ga:spy:${session.id}:vote`, id, { values: [spy] }));
  }
  await w.games.handleComponent(interaction(channel, `ga:spy:${session.id}:vote`, spy, { values: [crew[0]] }));
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'game finished');
  for (const id of crew) eq(w.coins.balance(GUILD, id), 10, `crew member ${id} paid`);
  eq(w.coins.balance(GUILD, spy), 0, 'spy paid nothing');
  eq(w.games.points.stats(GUILD, spy).losses, 1);
  eq(w.games.locks.peek(GUILD, channel.id), null, 'lock released');
});

test('spy: a missed vote lets the spy win', async () => {
  const w = world({ seed: 22 });
  const channel = fakeChannel();
  const session = await startLobbyGame(w, channel, 'spy', ['u1', 'u2', 'u3']);
  const spy = session.state.culprit;
  const other = session.players.find((id) => id !== spy);
  await tick(w);
  for (const id of session.players) {
    await w.games.handleComponent(interaction(channel, `ga:spy:${session.id}:vote`, id, { values: [other] }));
  }
  eq(w.games.sessions.inChannel(GUILD, channel.id), null);
  eq(w.coins.balance(GUILD, spy), 10, 'the spy took the points');
});

test('imposter: one player gets a different question', async () => {
  const w = world({ seed: 23 });
  const channel = fakeChannel();
  const session = await startLobbyGame(w, channel, 'محتال', ['u1', 'u2', 'u3']);
  const culprit = session.state.culprit;
  const secrets = session.state.secrets;
  const others = session.players.filter((id) => id !== culprit);
  eq(secrets[others[0]], secrets[others[1]], 'the crew shares one question');
  assert(secrets[culprit] !== secrets[others[0]], 'the imposter question differs');
  // The reveal button is ephemeral and never leaks into the channel.
  const peek = interaction(channel, `ga:imposter:${session.id}:secret`, culprit);
  await w.games.handleComponent(peek);
  eq(peek.record.replies.length, 1);
  eq(channel.sent.length, 1, 'no extra channel message for the secret');
});

test('mafia: night kill, day vote, the town wins', async () => {
  const w = world({ seed: 31 });
  const channel = fakeChannel();
  const session = await startLobbyGame(w, channel, 'مافيا', ['u1', 'u2', 'u3', 'u4']);
  const roles = session.state.roles;
  const mafia = Object.keys(roles).find((id) => roles[id] === 'mafia');
  const doctor = Object.keys(roles).find((id) => roles[id] === 'doctor');
  const citizens = Object.keys(roles).filter((id) => roles[id] === 'citizen');
  eq(Object.keys(roles).length, 4);
  eq(citizens.length, 2, 'four players: one mafia, one doctor, two citizens');

  await tick(w); // reveal -> night
  eq(session.state.phase, 'night');
  const victim = citizens[0];
  const saved = citizens[1];
  await w.games.handleComponent(interaction(channel, `ga:mafia:${session.id}:killpick`, mafia, { values: [victim] }));
  await w.games.handleComponent(interaction(channel, `ga:mafia:${session.id}:savepick`, doctor, { values: [saved] }));
  eq(session.state.alive.includes(victim), false, 'the victim died');
  eq(session.state.phase, 'day');

  for (const id of session.state.alive) {
    await w.games.handleComponent(interaction(channel, `ga:mafia:${session.id}:vote`, id, { values: [mafia] }));
  }
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'game finished');
  const winners = session.state.alive.filter((id) => id !== mafia);
  for (const id of winners) eq(w.coins.balance(GUILD, id), 10, `${id} won with the town`);
  eq(w.coins.balance(GUILD, mafia), 0, 'mafia paid nothing');
  eq(w.games.locks.peek(GUILD, channel.id), null);
});

test('auction: the top bid takes the box', async () => {
  const w = world({ seed: 41 });
  const channel = fakeChannel();
  const session = await startLobbyGame(w, channel, 'مزاد', ['u1', 'u2']);
  eq(session.state.phase, 'bid');
  await w.games.handleComponent(interaction(channel, `ga:auction:${session.id}:bid:10`, 'u1'));
  eq(session.state.high, 10);
  eq(session.state.highBidder, 'u1');
  session.state.box = 'treasure';
  await tick(w); // the 15s bid window closes
  eq(w.games.sessions.inChannel(GUILD, channel.id), null);
  eq(w.coins.balance(GUILD, 'u1'), 10, 'the treasure paid the winner');
});

test('auction: a trap pays nothing', async () => {
  const w = world({ seed: 42 });
  const channel = fakeChannel();
  const session = await startLobbyGame(w, channel, 'auction', ['u1', 'u2']);
  await w.games.handleComponent(interaction(channel, `ga:auction:${session.id}:bid:25`, 'u2'));
  session.state.box = 'trap';
  await tick(w);
  eq(w.coins.balance(GUILD, 'u2'), 0, 'no points for a trap');
  eq(w.games.locks.peek(GUILD, channel.id), null);
});

test('hide: searching a number knocks its owner out', async () => {
  const w = world({ seed: 51 });
  const channel = fakeChannel();
  const session = await startLobbyGame(w, channel, 'اختباء', ['u1', 'u2']);
  eq(session.state.phase, 'pick');
  await w.games.handleComponent(interaction(channel, `ga:hide:${session.id}:picknum`, 'u1', { values: ['1'] }));
  await w.games.handleComponent(interaction(channel, `ga:hide:${session.id}:picknum`, 'u2', { values: ['2'] }));
  eq(session.state.phase, 'search');
  const turn = session.state.turn;
  const other = session.players.find((id) => id !== turn);
  const otherNumber = session.state.hidden[other];
  await w.games.handleComponent(
    interaction(channel, `ga:hide:${session.id}:search`, turn, { values: [String(otherNumber)] }),
  );
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'game finished');
  eq(w.coins.balance(GUILD, turn), 10, 'the last one hidden won');
});

test('woodle: marks a guess and pays whoever solves it', async () => {
  const w = world({ seed: 61 });
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!وودل', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  const word = session.state.word;
  const other = require('../src/games/ar/data').WOODLE_WORDS.find((x) => x !== word);
  eq(await w.games.handleText(commandMessage(channel, 'u2', other, 'خالد')), true, 'a five letter guess is scored');
  eq(session.state.rows.length, 1);
  eq(session.state.tries, 5);
  eq(await w.games.handleText(commandMessage(channel, 'u3', word, 'سارة')), true, 'the answer wins');
  eq(w.games.sessions.inChannel(GUILD, channel.id), null);
  eq(w.coins.balance(GUILD, 'u3'), 10);
  eq(w.games.locks.peek(GUILD, channel.id), null);
});

test('woodle: six wrong guesses end the game', async () => {
  const w = world({ seed: 62 });
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!woodle', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  const words = require('../src/games/ar/data')
    .WOODLE_WORDS.filter((x) => x !== session.state.word)
    .slice(0, 6);
  for (const guess of words) {
    eq(await w.games.handleText(commandMessage(channel, 'u2', guess, 'خالد')), true);
  }
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'out of tries ends the game');
  assert(channel.allText().includes(session.state.word), 'the word is revealed');
  eq(w.games.locks.peek(GUILD, channel.id), null);
});

test('guess number: the bot reacts higher or lower, and the right number wins', async () => {
  const w = world({ seed: 71 });
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!خمن-الرقم', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  const target = session.state.target;
  const wrong = target === 1 ? 2 : target - 1;
  const low = commandMessage(channel, 'u2', String(wrong), 'خالد');
  eq(await w.games.handleText(low), true, 'a number is accepted as a guess');
  eq(low.reacts.length, 1, 'the bot reacts to the guess');
  eq(low.reacts[0], wrong < target ? '⬆️' : '⬇️');
  const right = commandMessage(channel, 'u3', String(target), 'سارة');
  eq(await w.games.handleText(right), true);
  eq(right.reacts[0], '✅');
  eq(w.games.sessions.inChannel(GUILD, channel.id), null);
  eq(w.coins.balance(GUILD, 'u3'), 10);
});

test('memory: matching all eight pairs wins', async () => {
  const w = world({ seed: 81 });
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!الذاكرة', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  const cards = session.state.cards;
  const seen = new Set();
  for (let i = 0; i < cards.length; i += 1) {
    if (seen.has(i)) continue;
    const partner = cards.findIndex((c, j) => j !== i && c === cards[i] && !seen.has(j));
    seen.add(i);
    seen.add(partner);
    await w.games.handleComponent(interaction(channel, `ga:memory:${session.id}:flip:${i}`, 'u1'));
    await w.games.handleComponent(interaction(channel, `ga:memory:${session.id}:flip:${partner}`, 'u1'));
  }
  eq(w.games.sessions.inChannel(GUILD, channel.id), null, 'board cleared');
  eq(w.coins.balance(GUILD, 'u1'), 10);
  eq(w.games.locks.peek(GUILD, channel.id), null);
});

test('memory: the timeout frees the channel', async () => {
  const w = world();
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!memory', 'نورة'));
  await tick(w);
  eq(w.games.sessions.inChannel(GUILD, channel.id), null);
  eq(w.games.locks.peek(GUILD, channel.id), null);
});

test('solo batch: every new solo game starts and pays the right answer', async () => {
  const codes = ['اسرع', 'عكس', 'فكك', 'الفراغ', 'شعارات', 'ايموجي', 'متتاليه', 'رتب-الارقام', 'صح', 'من-هو'];
  for (const code of codes) {
    const w = world({ seed: 91 });
    const channel = fakeChannel();
    eq(await w.games.handleText(commandMessage(channel, 'u1', `!${code}`, 'نورة')), true, `${code} starts`);
    const session = w.games.sessions.inChannel(GUILD, channel.id);
    assert(session, `${code} session`);
    const state = session.state;
    const answer = Array.isArray(state.answer) ? state.answer[0] : state.answer;
    eq(await w.games.handleText(commandMessage(channel, 'u2', String(answer), 'خالد')), true, `${code} accepts`);
    eq(w.coins.balance(GUILD, 'u2'), code === 'من-هو' ? 20 : 10, `${code} paid`);
    eq(w.games.sessions.inChannel(GUILD, channel.id), null, `${code} closed`);
  }
});

test('who: the next hint lands before the deadline', async () => {
  const w = world({ seed: 99 });
  const channel = fakeChannel();
  await w.games.handleText(commandMessage(channel, 'u1', '!من-هو', 'نورة'));
  const session = w.games.sessions.inChannel(GUILD, channel.id);
  assert(session.state.hints.length === 3, 'three hints');
  assert(!channel.text().includes('تلميح 2'), 'only the first hint at the start');
  await tick(w); // the 12s hint timer, earlier than the 40s round timer
  assert(channel.text().includes('تلميح 2'), 'second hint shown');
  eq(w.games.sessions.inChannel(GUILD, channel.id), session, 'still running');
});

run('games-ar tests');
