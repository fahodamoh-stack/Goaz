'use strict';

// Tests for the unified /coins economy enhancements, XP rewards summary,
// Trivia game, Guess the Number game, and neutral empty-state handling.
const { test, run, assert, eq } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');
const { Coins, DAILY_COOLDOWN_MS, DAILY_BASE_REWARD, WORK_COOLDOWN_MS } = require('../src/systems/coins');
const { handleSlash } = require('../src/slash');

// Same wrapper as integration-flows: createWorld is sync, emojis load async.
const newWorld = async (opts) => {
  const w = createWorld(opts);
  await w.loadEmojis();
  return w;
};

// Nested dot-path store mirroring src/database/store.js semantics. The old
// flat Map could not answer parent reads like getPath('coins.g1') which
// leaderboard() relies on.
function fakeStore({ failOnPath = null } = {}) {
  const data = {};
  return {
    getPath(p, fb = undefined) {
      let cur = data;
      for (const part of String(p).split('.')) {
        if (cur === null || typeof cur !== 'object' || !(part in cur)) return fb;
        cur = cur[part];
      }
      return cur === undefined ? fb : cur;
    },
    setPath(p, v) {
      if (failOnPath && p === failOnPath) throw new Error('disk failure');
      const parts = String(p).split('.');
      let cur = data;
      for (let i = 0; i < parts.length - 1; i += 1) {
        if (typeof cur[parts[i]] !== 'object' || cur[parts[i]] === null) cur[parts[i]] = {};
        cur = cur[parts[i]];
      }
      cur[parts[parts.length - 1]] = v;
    },
  };
}

function slashInteraction(sub, { user, options = {}, guild, channel } = {}) {
  let replyPayload = null;
  return {
    commandName: 'coins',
    guildId: guild.id,
    guild,
    channelId: channel.id,
    channel,
    user: user.user,
    member: user,
    options: {
      getSubcommand: () => sub,
      getUser: (k) => options[k] || null,
      getInteger: (k) => (options[k] !== undefined ? options[k] : null),
    },
    async reply(payload) {
      replyPayload = payload;
      return payload;
    },
    getReply: () => replyPayload,
  };
}

test('coins: transfer validates bounds, self, insufficient funds, and moves atomically', () => {
  const store = fakeStore();
  const coins = new Coins(store);
  coins.set('g1', 'u1', 500);
  eq(coins.transfer('g1', 'u1', 'u1', 10).ok, false, 'self transfer blocked');
  eq(coins.transfer('g1', 'u1', 'u2', 0).ok, false, 'zero transfer blocked');
  eq(coins.transfer('g1', 'u1', 'u2', -50).ok, false, 'negative transfer blocked');
  eq(coins.transfer('g1', 'u1', 'u2', 900).ok, false, 'insufficient funds blocked');
  eq(coins.balance('g1', 'u1'), 500, 'sender unchanged after failures');

  const ok = coins.transfer('g1', 'u1', 'u2', 200);
  eq(ok.ok, true);
  eq(ok.fromBalance, 300);
  eq(ok.toBalance, 200);
  eq(coins.balance('g1', 'u1'), 300);
  eq(coins.balance('g1', 'u2'), 200);

  // Refund-on-error safety check: sender starts with 300, credit of u3 throws.
  const refundStore = fakeStore({ failOnPath: 'coins.g1.u3' });
  refundStore.setPath('coins.g1.u1', 300);
  const safeCoins = new Coins(refundStore);
  let threw = false;
  try {
    safeCoins.transfer('g1', 'u1', 'u3', 100);
  } catch {
    threw = true;
  }
  eq(threw, true, 'credit failure propagates');
  eq(safeCoins.balance('g1', 'u1'), 300, 'sender refunded when credit throws');
});

test('coins: daily streak, cooldown, work cooldown, leaderboard and inventory', () => {
  const store = fakeStore();
  const coins = new Coins(store);
  const t0 = 1_700_000_000_000;

  const d1 = coins.claimDaily('g1', 'u1', t0);
  eq(d1.ok, true);
  eq(d1.streak, 1);
  eq(d1.amount, DAILY_BASE_REWARD);

  const d1Dup = coins.claimDaily('g1', 'u1', t0 + 1000);
  eq(d1Dup.ok, false, 'daily cooldown enforced');
  assert(d1Dup.retryAfterMs > 0);

  const d2 = coins.claimDaily('g1', 'u1', t0 + DAILY_COOLDOWN_MS + 1000);
  eq(d2.ok, true);
  eq(d2.streak, 2, 'streak increments within 48h grace window');
  assert(d2.amount > DAILY_BASE_REWARD, 'streak bonus granted');

  const dReset = coins.claimDaily('g1', 'u1', t0 + DAILY_COOLDOWN_MS * 4);
  eq(dReset.ok, true);
  eq(dReset.streak, 1, 'streak resets after missing grace window');

  const w1 = coins.work('g1', 'u1', t0);
  eq(w1.ok, true);
  assert(w1.amount >= 40 && w1.amount <= 110);
  const w1Dup = coins.work('g1', 'u1', t0 + 1000);
  eq(w1Dup.ok, false, 'work cooldown enforced');
  const w2 = coins.work('g1', 'u1', t0 + WORK_COOLDOWN_MS + 1000);
  eq(w2.ok, true);
  eq(w2.workCount, 2);

  coins.set('g1', 'u2', 999);
  const lb = coins.leaderboard('g1', 5);
  eq(lb[0].userId, 'u2');
  eq(lb[1].userId, 'u1');

  store.setPath('inventories.g1.u1', ['roleA', 'roleB']);
  eq(coins.inventory('g1', 'u1').length, 2);
});

test('/coins slash subcommands: balance, daily, work, transfer, inventory, rewards, leaderboard', async () => {
  const w = await newWorld();
  try {
    const runSub = async (sub, opts = {}, actor = w.user) => {
      const i = slashInteraction(sub, { user: actor, options: opts, guild: w.guild, channel: w.chat });
      await handleSlash(w.app, i);
      return i.getReply();
    };

    // The economy replies are the owner's card: a title line, the subject under
    // it, then one row per fact with the value in a pill.
    const walk = (payload) => {
      const texts = [];
      const pills = [];
      const visit = (node) => {
        const json = node.toJSON ? node.toJSON() : node;
        if (json.content) texts.push(json.content);
        if (json.label && json.style === 2) pills.push(json.label);
        (json.components || []).forEach(visit);
        if (json.accessory) visit(json.accessory);
      };
      (payload.components || []).forEach(visit);
      return { texts, pills, json: JSON.stringify((payload.components || []).map((c) => (c.toJSON ? c.toJSON() : c))) };
    };

    const bal0 = await runSub('balance');
    eq(bal0.flags & 32768, 32768, 'the wallet is a Components V2 card');
    let shape = walk(bal0);
    assert(shape.texts.some((t) => t.includes('المحفظة')), 'the wallet title');
    assert(
      shape.texts.some((t) => t.includes('**الرصيد**')),
      `the balance row label: ${JSON.stringify(shape.texts)}`,
    );
    assert(shape.pills.includes('0 كوين'), `the balance pill: ${JSON.stringify(shape.pills)}`);

    const d = await runSub('daily');
    shape = walk(d);
    assert(shape.texts.some((t) => t.includes('اليومي')), 'the daily card title');
    assert(shape.pills.some((v) => v.endsWith('كوين')), 'the reward is a coin pill');
    const dAgain = await runSub('daily');
    shape = walk(dAgain);
    assert(
      shape.texts.some((t) => t.includes('**باقي**')),
      `the cooldown card names the wait: ${JSON.stringify(shape.texts)}`,
    );
    assert(shape.pills.length === 1, 'one fact, one pill');

    const wk = await runSub('work');
    assert(walk(wk).texts.some((t) => t.includes('الشيفت')), 'the work card title');

    const trBad = await runSub('transfer', { user: w.user.user, amount: 10 });
    eq(trBad.embeds[0].toJSON().title, 'error');

    const trOk = await runSub('transfer', { user: w.user2.user, amount: 50 });
    shape = walk(trOk);
    assert(shape.texts.some((t) => t.includes('التحويل')), 'the transfer card title');
    assert(shape.pills.includes('50 كوين'), `the amount pill: ${JSON.stringify(shape.pills)}`);
    eq(w.app.coins.balance(w.guild.id, w.user2.id), 50);

    w.app.store.setPath(`inventories.${w.guild.id}.${w.user.id}`, ['1566541164138594324']);
    const inv = await runSub('inventory');
    shape = walk(inv);
    assert(shape.texts.some((t) => t.includes('الشنطة')), 'the inventory card title');
    assert(shape.pills.includes('معاك'), 'an owned role sits in its own row');

    const rw = await runSub('rewards');
    shape = walk(rw);
    assert(shape.texts.some((t) => t.includes('المكافآت')), 'the rewards card title');
    assert(
      shape.texts.some((t) => t.includes('**الديلي**')) && shape.texts.some((t) => t.includes('**الشيفت**')),
      `daily/work rows: ${JSON.stringify(shape.texts)}`,
    );
    assert(shape.texts.some((t) => t.includes('**الإكس بي**')), 'the XP row');

    const lb = await runSub('leaderboard');
    const lbShape = walk(lb);
    assert(lbShape.texts.some((t) => t.includes('الليدربورد')), 'the leaderboard card title');
    assert(lbShape.pills.some((v) => v.endsWith('كوين')), 'every name has its balance pill');
    assert(lbShape.pills.length === 2, `two balances, two pills: ${JSON.stringify(lbShape.pills)}`);
  } finally {
    w.cleanup();
  }
});

test('games: trivia, guess the number, and empty leaderboard safety', async () => {
  const w = await newWorld();
  try {
    // Empty leaderboard must not throw
    let lbReply = null;
    await w.app.games.handleSlash({
      guildId: w.guild.id,
      options: { getSubcommand: () => 'leaderboard' },
      reply: async (p) => {
        lbReply = p;
      },
    });
    eq(lbReply.embeds[0].toJSON().description, 'No games played yet.');

    // Trivia start & answer
    let started = null;
    const triviaInteraction = {
      guildId: w.guild.id,
      channelId: w.chat.id,
      user: w.user.user,
      reply: async (p) => {
        started = p;
      },
      fetchReply: async () => ({ id: 'msg-trivia-1' }),
    };
    await w.app.games.startGame(triviaInteraction, 'trivia', { difficulty: 'easy' });
    eq(started.embeds[0].toJSON().title, 'trivia', 'house lowercase title');
    const triviaSession = [...w.app.games.engine.sessions.values()].at(-1);
    const rightIdx = triviaSession.state.choices.findIndex((c) => c === triviaSession.state.answer);
    assert(rightIdx >= 0, 'trivia answer is among choices');

    let triviaEnd = null;
    await w.app.games.handleComponent({
      guildId: w.guild.id,
      user: w.user.user,
      customId: `g:trivia:${triviaSession.sessionId}:ans:${rightIdx}`,
      update: async (p) => {
        triviaEnd = p;
      },
      reply: async () => {},
    });
    assert(triviaEnd.embeds[0].toJSON().description.includes('Correct.'));
    assert(w.app.coins.balance(w.guild.id, w.user.id) >= 25, 'trivia win rewarded coins');

    // Guess the number start & win
    let guessStart = null;
    await w.app.games.startGame(
      {
        guildId: w.guild.id,
        channelId: w.chat.id,
        user: w.user2.user,
        reply: async (p) => {
          guessStart = p;
        },
        fetchReply: async () => ({ id: 'msg-guess-1' }),
      },
      'guess',
      { difficulty: 'easy' },
    );
    eq(guessStart.embeds[0].toJSON().title, 'guess the number');
    const guessSession = [...w.app.games.engine.sessions.values()].at(-1);
    const guessRightIdx = guessSession.state.choices.findIndex((c) => c === guessSession.state.target);
    assert(guessRightIdx >= 0, 'target is selectable');

    // Other user blocked from answering
    let denied = null;
    await w.app.games.handleComponent({
      guildId: w.guild.id,
      user: w.user.user,
      customId: `g:guess:${guessSession.sessionId}:ans:${guessRightIdx}`,
      reply: async (p) => {
        denied = p;
      },
      update: async () => {},
    });
    assert(denied && denied.content.includes('not part of this game'));

    let guessEnd = null;
    await w.app.games.handleComponent({
      guildId: w.guild.id,
      user: w.user2.user,
      customId: `g:guess:${guessSession.sessionId}:ans:${guessRightIdx}`,
      update: async (p) => {
        guessEnd = p;
      },
      reply: async () => {},
    });
    assert(guessEnd.embeds[0].toJSON().description.includes('Correct.'));
    assert(w.app.coins.balance(w.guild.id, w.user2.id) >= 30, 'guess win rewarded coins');
  } finally {
    w.cleanup();
  }
});

run('economy-games-upgrade tests');
