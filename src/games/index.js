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

const EPH = MessageFlags.Ephemeral;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_CAP = 500; // coins per user per day across games
const SESSION_TTL_MS = 15 * 60 * 1000;

function now() { return Date.now(); }
function sid() { return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`; }
function clampInt(n, min, max, d) { n = Number(n); return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : d; }
function dayKey(ts = Date.now()) { return new Date(ts).toISOString().slice(0, 10); }

function mkId(game, sessionId, action, extra = '') {
  return ['g', game, sessionId, action, extra].filter((x) => x !== undefined && x !== null).join(':');
}
function parseId(customId) {
  const parts = String(customId || '').split(':');
  if (parts[0] !== 'g' || parts.length < 4) return null;
  return { game: parts[1], sessionId: parts[2], action: parts[3], extra: parts.slice(4) };
}

function userLabel(id) { return `<@${id}>`; }

class GameEngine {
  constructor(app) {
    this.app = app;
    this.sessions = new Map(); // key guildId:sid
    this.timers = new Map(); // key -> timeout
  }

  key(guildId, sessionId) { return `${guildId}:${sessionId}`; }

  get(guildId, sessionId) { return this.sessions.get(this.key(guildId, sessionId)) || null; }

  put(session) {
    this.sessions.set(this.key(session.guildId, sessionIdFrom(session)), session);
    this.persist(session);
    return session;
  }

  delete(session) {
    this.clearTimer(session.guildId, session.sessionId);
    this.sessions.delete(this.key(session.guildId, session.sessionId));
    const p = `games.sessions.${session.guildId}.${session.sessionId}`;
    this.app.store.deletePath(p);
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
    const t = setTimeout(() => { this.timers.delete(key); Promise.resolve(fn()).catch((e) => warn('games', `timer failed for ${session.game}:${session.sessionId}`, e)); }, ms);
    if (typeof t.unref === 'function') t.unref();
    this.timers.set(key, t);
  }

  clearTimer(guildId, sessionId) {
    const key = this.key(guildId, sessionId);
    const t = this.timers.get(key);
    if (t) { clearTimeout(t); this.timers.delete(key); }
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

  async rewardOnce(session, userId, amount, reason) {
    if (!session || !userId || !Number.isFinite(amount) || amount <= 0) return { granted: 0, reason: 'invalid' };
    if (session.players.length < 2 && session.game !== 'math') return { granted: 0, reason: 'solo' };
    const recPath = `games.rewards.${session.guildId}.${session.sessionId}.${userId}`;
    if (this.app.store.getPath(recPath)) return { granted: 0, reason: 'duplicate' };
    const day = dayKey();
    const dayPath = `games.daily.${session.guildId}.${userId}.${day}`;
    const used = Number(this.app.store.getPath(dayPath, 0)) || 0;
    const left = Math.max(0, DAILY_CAP - used);
    const grant = Math.min(Math.floor(amount), left);
    if (grant <= 0) return { granted: 0, reason: 'cap' };
    this.app.coins.add(session.guildId, userId, grant);
    try { this.app.levels?.addXp?.(userId, Math.max(1, Math.floor(grant / 10)), { guildId: session.guildId }); } catch (_) {}
    this.app.store.setPath(recPath, { amount: grant, reason, at: now() });
    this.app.store.setPath(dayPath, used + grant);
    this.bumpStats(session.guildId, userId, { coinsEarned: grant, gamesPlayed: 0, wins: 0 });
    return { granted: grant, reason: 'ok' };
  }

  bumpStats(guildId, userId, delta = {}) {
    const p = `games.stats.${guildId}.${userId}`;
    const cur = this.app.store.getPath(p, {}) || {};
    const next = {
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
    const delta = { gamesPlayed: 1, wins: 0, losses: 0, draws: 0 };
    if (result === 'win') delta.wins = 1;
    else if (result === 'loss') delta.losses = 1;
    else if (result === 'draw') delta.draws = 1;
    this.bumpStats(session.guildId, userId, delta);
  }
}

function sessionIdFrom(session) { return session.sessionId; }

const GAMES = {
  ttt: {
    code: 'ttt',
    name: 'Tic Tac Toe',
    minPlayers: 2,
    maxPlayers: 2,
    rewards: { win: 40, draw: 10, lose: 0 },
    makeState(players) { return { board: Array(9).fill(null), turn: 0, marks: { [players[0]]: 'X', [players[1]]: 'O' } }; },
  },
  rps: {
    code: 'rps',
    name: 'Rock Paper Scissors',
    minPlayers: 2,
    maxPlayers: 2,
    rewards: { win: 30, draw: 10, lose: 0 },
    makeState(players) { return { round: 1, picks: {}, score: { [players[0]]: 0, [players[1]]: 0 }, bestOf: 3 }; },
  },
  math: {
    code: 'math',
    name: 'Math Challenge',
    minPlayers: 1,
    maxPlayers: 1,
    rewards: { win: 20, draw: 0, lose: 0 },
    makeState() { return makeMathQuestion('easy'); },
  },
};

function makeMathQuestion(difficulty) {
  const d = ['easy', 'medium', 'hard'].includes(difficulty) ? difficulty : 'easy';
  const max = d === 'hard' ? 99 : d === 'medium' ? 50 : 20;
  const ops = d === 'hard' ? ['+', '-', '*'] : ['+', '-'];
  const a = 1 + Math.floor(Math.random() * max);
  const b = 1 + Math.floor(Math.random() * max);
  const op = ops[Math.floor(Math.random() * ops.length)];
  let answer;
  if (op === '+') answer = a + b;
  else if (op === '-') answer = a - b;
  else answer = a * b;
  const choices = new Set([answer]);
  while (choices.size < 4) {
    const delta = Math.floor(Math.random() * 11) - 5;
    const v = answer + (delta === 0 ? 3 : delta);
    choices.add(v);
  }
  const arr = [...choices].sort(() => Math.random() - 0.5);
  return { difficulty: d, prompt: `${a} ${op} ${b} = ?`, answer, choices: arr, deadline: now() + 20000 };
}

function tttWinner(board) {
  const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  for (const [a,b,c] of lines) if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
  if (board.every(Boolean)) return 'draw';
  return null;
}

function tttRender(session) {
  const { board, turn, marks } = session.state;
  const players = session.players;
  const rows = [];
  for (let r = 0; r < 3; r += 1) {
    const row = new ActionRowBuilder();
    for (let c = 0; c < 3; c += 1) {
      const i = r * 3 + c;
      const v = board[i];
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(mkId('ttt', session.sessionId, 'cell', String(i)))
          .setLabel(v ? v : '·')
          .setStyle(v === 'X' ? ButtonStyle.Primary : v === 'O' ? ButtonStyle.Danger : ButtonStyle.Secondary)
          .setDisabled(session.status !== 'active' || Boolean(v))
      );
    }
    rows.push(row);
  }
  const turnUser = players[turn];
  const title = session.status === 'active' ? `Tic Tac Toe — turn: ${turnUser ? userLabel(turnUser) : '...'}` : 'Tic Tac Toe';
  const desc = `X: ${userLabel(players[0])}\nO: ${userLabel(players[1] || '0')}`;
  const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle(title).setDescription(desc);
  return { embeds: [embed], components: rows };
}

function rpsRender(session, reveal = false) {
  const { round, score, picks, bestOf } = session.state;
  const [p1, p2] = session.players;
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle('Rock Paper Scissors')
    .setDescription(`Round ${round}/${bestOf}\n${userLabel(p1)}: **${score[p1] || 0}**\n${userLabel(p2)}: **${score[p2] || 0}**\n\n${reveal ? 'Round finished.' : `Picks: ${picks[p1] ? '✅' : '⏳'} / ${picks[p2] ? '✅' : '⏳'}`}`);
  const row = new ActionRowBuilder().addComponents(
    ['rock', 'paper', 'scissors'].map((v) => new ButtonBuilder().setCustomId(mkId('rps', session.sessionId, 'pick', v)).setLabel(v).setStyle(ButtonStyle.Secondary).setDisabled(session.status !== 'active'))
  );
  return { embeds: [embed], components: [row] };
}

function mathRender(session) {
  const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle('Math Challenge').setDescription(`**${session.state.prompt}**\nDifficulty: ${session.state.difficulty}\nTime: 20s`);
  const row = new ActionRowBuilder().addComponents(
    session.state.choices.map((v, i) => new ButtonBuilder().setCustomId(mkId('math', session.sessionId, 'ans', String(i))).setLabel(String(v)).setStyle(ButtonStyle.Primary).setDisabled(session.status !== 'active'))
  );
  return { embeds: [embed], components: [row] };
}

function lobbyRender(session) {
  const game = GAMES[session.game];
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(`🎮 ${game.name}`)
    .setDescription(`Host: ${userLabel(session.ownerId)}\nPlayers: ${session.players.map(userLabel).join(', ') || '—'}\nNeed: ${game.minPlayers}-${game.maxPlayers}`)
    .setFooter({ text: `Session ${session.sessionId}` });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(mkId(session.game, session.sessionId, 'join')).setLabel('Join').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(mkId(session.game, session.sessionId, 'start')).setLabel('Start').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(mkId(session.game, session.sessionId, 'cancel')).setLabel('Cancel').setStyle(ButtonStyle.Danger),
  );
  return { embeds: [embed], components: [row] };
}

function endPayload(session, text) {
  const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle(`${GAMES[session.game].name} — Ended`).setDescription(text);
  return { embeds: [embed], components: [] };
}

function rpsWinner(a, b) {
  if (a === b) return 'draw';
  if ((a === 'rock' && b === 'scissors') || (a === 'paper' && b === 'rock') || (a === 'scissors' && b === 'paper')) return 'a';
  return 'b';
}

module.exports = class Games {
  constructor(app) {
    this.app = app;
    this.engine = new GameEngine(app);
  }

  get guildId() { return this.app.guildId; }

  clearTimers() { this.engine.clearAllTimers(); }

  definitions() {
    return [
      new SlashCommandBuilder()
        .setName('games')
        .setDescription('Play mini games')
        .addSubcommand((s) => s.setName('menu').setDescription('Open games menu'))
        .addSubcommand((s) => s
          .setName('play')
          .setDescription('Start a game')
          .addStringOption((o) => o.setName('game').setDescription('Game').setRequired(true).addChoices(
            { name: 'Tic Tac Toe (2 players)', value: 'ttt' },
            { name: 'Rock Paper Scissors (2 players)', value: 'rps' },
            { name: 'Math Challenge (solo)', value: 'math' },
          ))
          .addStringOption((o) => o.setName('difficulty').setDescription('Math difficulty').addChoices(
            { name: 'Easy', value: 'easy' }, { name: 'Medium', value: 'medium' }, { name: 'Hard', value: 'hard' },
          )))
        .addSubcommand((s) => s.setName('profile').setDescription('Show your game stats').addUserOption((o) => o.setName('user').setDescription('User')))
        .addSubcommand((s) => s.setName('leaderboard').setDescription('Show top game winners'))
    ];
  }

  async handleSlash(interaction) {
    const sub = interaction.options.getSubcommand();
    if (sub === 'menu') {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('g:menu:0:play:ttt').setLabel('Tic Tac Toe').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('g:menu:0:play:rps').setLabel('RPS').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('g:menu:0:play:math').setLabel('Math').setStyle(ButtonStyle.Secondary),
      );
      const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle('🎮 Games').setDescription('Pick a game. More games can be added in phases.');
      return interaction.reply({ embeds: [embed], components: [row], flags: EPH });
    }
    if (sub === 'profile') {
      const user = interaction.options.getUser('user') || interaction.user;
      const stats = this.app.store.getPath(`games.stats.${interaction.guildId}.${user.id}`, {}) || {};
      const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle(`Game Profile — ${user.username}`).setDescription(`Games: **${stats.gamesPlayed || 0}**\nWins: **${stats.wins || 0}**\nLosses: **${stats.losses || 0}**\nDraws: **${stats.draws || 0}**\nCoins earned: **${stats.coinsEarned || 0}**`);
      return interaction.reply({ embeds: [embed], flags: EPH });
    }
    if (sub === 'leaderboard') {
      const guildStats = this.app.store.getPath(`games.stats.${interaction.guildId}`, {}) || {};
      const top = Object.entries(guildStats)
        .map(([userId, s]) => ({ userId, wins: Number(s?.wins) || 0, coins: Number(s?.coinsEarned) || 0 }))
        .sort((a, b) => b.wins - a.wins || b.coins - a.coins)
        .slice(0, 10);
      const lines = top.length ? top.map((x, i) => `**${i + 1}.** <@${x.userId}> — ${x.wins} wins (${x.coins} coins)`) : 'No games played yet.';
      return interaction.reply({ embeds: [new EmbedBuilder().setColor(0x2b2d31).setTitle('Games Leaderboard').setDescription(lines.join('\n'))], flags: EPH });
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
    const guildId = interaction.guildId;
    const ownerId = interaction.user.id;
    const session = {
      sessionId: sid(),
      game: game.code,
      guildId,
      channelId: interaction.channelId,
      messageId: null,
      ownerId,
      players: [ownerId],
      maxPlayers: game.maxPlayers,
      minPlayers: game.minPlayers,
      status: game.minPlayers === 1 ? 'active' : 'lobby',
      state: null,
      createdAt: now(),
      updatedAt: now(),
    };

    if (game.code === 'math') {
      session.state = makeMathQuestion(opts.difficulty || 'easy');
      const payload = mathRender(session);
      await interaction.reply({ ...payload, allowedMentions: { parse: [] } });
      const msg = await interaction.fetchReply().catch(() => null);
      session.messageId = msg?.id || null;
      this.engine.put(session);
      this.engine.schedule(session, Math.max(1000, session.state.deadline - now()), async () => this.timeoutMath(session.guildId, session.sessionId));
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
      // menu buttons: g:menu:0:play:<game>
      if (action === 'play') {
        const code = extra[0];
        await this.startGame(interaction, code, { difficulty: 'easy' });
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
    if (game === 'math') return this.handleMath(interaction, session, extra);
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
    if (interaction.user.id !== session.ownerId) return interaction.reply({ content: 'Only the host can start.', flags: EPH });
    if (session.players.length < session.minPlayers) return interaction.reply({ content: `Need at least ${session.minPlayers} players.`, flags: EPH });
    session.status = 'active';
    session.updatedAt = now();
    this.engine.put(session);
    this.engine.schedule(session, SESSION_TTL_MS, async () => this.timeoutGame(session.guildId, session.sessionId));
    const payload = session.game === 'ttt' ? tttRender(session) : rpsRender(session);
    await interaction.update({ ...payload, allowedMentions: { parse: [] } });
  }

  async cancel(interaction, session) {
    if (interaction.user.id !== session.ownerId) return interaction.reply({ content: 'Only the host can cancel.', flags: EPH });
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

  async timeoutMath(guildId, sessionId) {
    const session = this.engine.get(guildId, sessionId);
    if (!session || session.status !== 'active' || session.game !== 'math') return;
    session.status = 'ended';
    this.engine.markPlayed(session, session.players[0], 'loss');
    this.engine.delete(session);
    await this.editSessionMessage(session, endPayload(session, `Time's up. Correct answer: **${session.state.answer}**.`)).catch(() => {});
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
    if (!Number.isInteger(idx) || idx < 0 || idx > 8) return interaction.reply({ content: 'Invalid move.', flags: EPH });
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
    const pick = String(extra[0] || '');
    if (!['rock', 'paper', 'scissors'].includes(pick)) return interaction.reply({ content: 'Invalid pick.', flags: EPH });
    session.state.picks[interaction.user.id] = pick;
    this.engine.put(session);
    const [p1, p2] = session.players;
    if (!(session.state.picks[p1] && session.state.picks[p2])) {
      await interaction.update({ ...rpsRender(session), allowedMentions: { parse: [] } });
      return interaction.followUp({ content: `Pick locked: **${pick}**`, flags: EPH }).catch(() => {});
    }
    const a = session.state.picks[p1];
    const b = session.state.picks[p2];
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

  async handleMath(interaction, session, extra) {
    const idx = Number(extra[0]);
    const choice = session.state.choices[idx];
    if (!Number.isFinite(choice)) return interaction.reply({ content: 'Invalid choice.', flags: EPH });
    if (interaction.user.id !== session.players[0]) return interaction.reply({ content: 'Only the player can answer.', flags: EPH });
    session.status = 'ended';
    const correct = choice === session.state.answer;
    this.engine.markPlayed(session, session.players[0], correct ? 'win' : 'loss');
    let text;
    if (correct) {
      const reward = session.state.difficulty === 'hard' ? 40 : session.state.difficulty === 'medium' ? 30 : 20;
      const r = await this.engine.rewardOnce(session, session.players[0], reward, 'math-win');
      text = `✅ Correct! **${session.state.prompt.replace(' = ?', '')} = ${session.state.answer}**${r.granted ? ` (+${r.granted} coins)` : ''}`;
    } else {
      text = `❌ Wrong. Correct answer: **${session.state.answer}**.`;
    }
    this.engine.delete(session);
    return interaction.update(endPayload(session, text));
  }
};
