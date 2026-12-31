'use strict';

// The English games (tic tac toe, rock paper scissors): a full flow, the
// winning and the losing side, and the coin accounting on both.
const { test, assert, eq, run } = require('./helpers/harness');
const { createWorld } = require('./helpers/mocks');

const TTT_WIN = 40;
const TTT_DRAW = 10;

function sessionFor(app, players, game, state) {
  return {
    sessionId: `s-${Math.random().toString(36).slice(2, 8)}`,
    guildId: app.guildId || '800000000000000001',
    game,
    players,
    status: 'playing',
    state,
  };
}

test('ttt: the winner is paid once, the loser is paid nothing, stats follow', async () => {
  const w = await createWorld();
  const guildId = w.guild.id;
  const [p1, p2] = ['300000000000001001', '300000000000001002'];
  const before1 = w.app.coins.balance(guildId, p1);
  const before2 = w.app.coins.balance(guildId, p2);

  // X (p1) has 0 and 1, O (p2) has 3 and 4; X to move and takes 2.
  const session = sessionFor(w.app, [p1, p2], 'ttt', {
    board: ['X', 'X', null, 'O', 'O', null, null, null, null],
    turn: 0,
    marks: { [p1]: 'X', [p2]: 'O' },
  });
  const i = w.interaction('button', { customId: 'g:ttt:2', user: { id: p1 }, member: w.makeMember(p1) });
  await w.app.games.handleTtt(i, session, ['2']);

  eq(w.app.coins.balance(guildId, p1) - before1, TTT_WIN, 'the winner is paid the win reward');
  eq(w.app.coins.balance(guildId, p2) - before2, 0, 'the loser is paid nothing');
  const stats1 = w.app.store.getPath(`games.stats.${guildId}.${p1}`, {}) || {};
  const stats2 = w.app.store.getPath(`games.stats.${guildId}.${p2}`, {}) || {};
  eq(stats1.wins, 1, 'the winner has a win');
  eq(stats2.losses, 1, 'the loser has a loss');
  assert(JSON.stringify(i.last()).includes('wins'), 'the result is announced');

  // The same session cannot pay a second time.
  const again = await w.app.games.engine.rewardOnce(session, p1, TTT_WIN, 'ttt-win');
  eq(again.granted, 0, 'a second award for the same session is refused');
  eq(again.reason, 'duplicate');
  w.cleanup();
});

test('ttt: the other side can win too, and a draw pays both a small reward', async () => {
  const w = await createWorld();
  const guildId = w.guild.id;
  const [p1, p2] = ['300000000000001003', '300000000000001004'];
  const before1 = w.app.coins.balance(guildId, p1);
  const before2 = w.app.coins.balance(guildId, p2);

  // O (p2) has 3 and 4; it is O's turn and it takes 5.
  const lose = sessionFor(w.app, [p1, p2], 'ttt', {
    board: ['X', 'X', 'O', 'O', 'O', null, 'X', null, null],
    turn: 1,
    marks: { [p1]: 'X', [p2]: 'O' },
  });
  const i = w.interaction('button', { customId: 'g:ttt:5', user: { id: p2 }, member: w.makeMember(p2) });
  await w.app.games.handleTtt(i, lose, ['5']);
  eq(w.app.coins.balance(guildId, p2) - before2, TTT_WIN, 'player two is paid as the winner');
  eq(w.app.coins.balance(guildId, p1) - before1, 0, 'player one is paid nothing');

  // A board that fills with no line is a draw: both get the draw reward.
  const a = w.app.coins.balance(guildId, p1);
  const b = w.app.coins.balance(guildId, p2);
  const draw = sessionFor(w.app, [p1, p2], 'ttt', {
    board: ['X', 'O', 'X', 'X', 'O', 'O', 'O', 'X', null],
    turn: 0,
    marks: { [p1]: 'X', [p2]: 'O' },
  });
  const j = w.interaction('button', { customId: 'g:ttt:8', user: { id: p1 }, member: w.makeMember(p1) });
  await w.app.games.handleTtt(j, draw, ['8']);
  eq(w.app.coins.balance(guildId, p1) - a, TTT_DRAW, 'a draw pays player one');
  eq(w.app.coins.balance(guildId, p2) - b, TTT_DRAW, 'a draw pays player two');
  w.cleanup();
});

test('rps: a best-of match pays the match winner only, and refuses a stranger', async () => {
  const w = await createWorld();
  const guildId = w.guild.id;
  const [p1, p2] = ['300000000000001005', '300000000000001006'];
  const stranger = '300000000000001007';
  const session = sessionFor(w.app, [p1, p2], 'rps', { picks: {}, score: {}, bestOf: 1, round: 1 });

  // Not a player: refused before any state changes.
  const bad = w.interaction('button', {
    customId: 'g:rps:rock',
    user: { id: stranger },
    member: w.makeMember(stranger),
  });
  await w.app.games.handleRps(bad, session, ['rock']);
  eq(session.state.picks, {}, 'a non-player changes nothing');

  const before1 = w.app.coins.balance(guildId, p1);
  const before2 = w.app.coins.balance(guildId, p2);
  await w.app.games.handleRps(
    w.interaction('button', { customId: 'g:rps:rock', user: { id: p1 }, member: w.makeMember(p1) }),
    session,
    ['rock'],
  );
  await w.app.games.handleRps(
    w.interaction('button', { customId: 'g:rps:scissors', user: { id: p2 }, member: w.makeMember(p2) }),
    session,
    ['scissors'],
  );
  eq(session.status, 'ended', 'the match ends');
  eq(w.app.coins.balance(guildId, p1) - before1 > 0, true, 'the winner is paid');
  eq(w.app.coins.balance(guildId, p2) - before2, 0, 'the loser is paid nothing');
  w.cleanup();
});

test('games: the daily reward cap stops paying and says so', async () => {
  const w = await createWorld();
  const guildId = w.guild.id;
  const p1 = '300000000000001008';
  const p2 = '300000000000001009';
  const day = new Date().toISOString().slice(0, 10);
  w.app.store.setPath(`games.daily.${guildId}.${p1}.${day}`, 500);
  const session = sessionFor(w.app, [p1, p2], 'ttt', { board: [], turn: 0, marks: {} });
  const before = w.app.coins.balance(guildId, p1);
  const r = await w.app.games.engine.rewardOnce(session, p1, 40, 'ttt-win');
  eq(r.granted, 0, 'nothing is paid past the cap');
  eq(r.reason, 'cap');
  eq(w.app.coins.balance(guildId, p1), before, 'the wallet is untouched');
  w.cleanup();
});

run('english games tests');
