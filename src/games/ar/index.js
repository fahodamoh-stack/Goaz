'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  MessageFlags,
} = require('discord.js');
const { COLORS } = require('../../utils/embedStyle');
const { isAdmin } = require('../../utils/permissions');
const { warn } = require('../../utils/errors');
const { Sessions } = require('./session');
const { ChannelLocks } = require('./locks');
const { Points } = require('./points');
const { card } = require('./ui');
const createSoloGames = require('./solo');
const createGroupGames = require('./group');
const createGroupGamesTwo = require('./group2');
const createChatGames = require('./chat');
const createBoardGames = require('./board');
const { normalizeCommand, answerMatches, looksLikeCommand } = require('./text');

const EPH = MessageFlags.Ephemeral;
const PREFIX = '!';
const LOBBY_MS = 90 * 1000;
const DEFAULT_ROUND_MS = 180 * 1000;

function newSessionId() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function commandKey(token) {
  return normalizeCommand(token);
}

// Every game is addressed by its code, whatever key its module used.
function byCode(dict) {
  const out = {};
  for (const def of Object.values(dict)) out[def.code] = def;
  return out;
}

function seconds(ms) {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

// The Arabic ! games. Four shapes share one engine, one channel lock and one
// points system:
//   lobby -> registration with buttons, then the game drives itself
//   race  -> one question, first correct answer in chat wins
//   chat  -> several rounds answered by typing in the channel
//   board -> one player, buttons, no lobby
class GamesAr {
  constructor(app, options = {}) {
    this.app = app;
    this.now = options.now || Date.now;
    this.rng = options.rng || Math.random;
    this.sessions = new Sessions({
      store: app.store,
      now: this.now,
      timers: options.timers,
      onError: (err, session) => warn('games-ar', `timer failed ${session ? session.game : '?'}`, err),
    });
    this.locks = new ChannelLocks({ store: app.store, now: this.now, ttlMs: options.lockTtlMs });
    this.points = new Points({ store: app.store, coins: app.coins, now: this.now, levels: app.levels || null });

    const api = this.api();
    this.groupGames = byCode({ ...createGroupGames(api), ...createGroupGamesTwo(api) });
    this.soloGames = byCode(createSoloGames({ rng: this.rng }));
    this.chatGames = byCode(createChatGames(api));
    this.boardGames = byCode(createBoardGames(api));
    this.allGames = { ...this.groupGames, ...this.soloGames, ...this.chatGames, ...this.boardGames };
    this.recovered = this.recover();
    this.commands = this.buildCommands();
  }

  // A crashed or restarted process leaves sessions and channel locks behind.
  // Nothing is live in memory yet, so every stored one is dropped at boot.
  recover() {
    const clearedSessions = this.sessions.recover();
    this.locks.clearAll();
    return { sessions: clearedSessions };
  }

  clearTimers() {
    this.sessions.clearAll();
  }

  api() {
    const self = this;
    return {
      rng: this.rng,
      now: () => self.now(),
      sessions: this.sessions,
      points: this.points,
      colors: COLORS,
      ActionRow: ActionRowBuilder,
      Button: ButtonBuilder,
      Style: ButtonStyle,
      SelectMenu: StringSelectMenuBuilder,
      SelectOption: StringSelectMenuOptionBuilder,
      card,
      embed(title, description, color = COLORS.neutral) {
        return card({ title, body: String(description).split('\n'), color });
      },
      cid(session, action, extra) {
        return ['ga', session.game, session.id, action, extra].filter((x) => x !== undefined && x !== null).join(':');
      },
      schedule(session, ms, fn, key) {
        self.sessions.schedule(session, ms, fn, key);
      },
      async post(session, payload) {
        return self.post(session, payload);
      },
      award(session, userId) {
        const result = self.points.award(session.guildId, userId, { game: session.game });
        for (const player of session.participants || []) {
          if (player !== userId) self.points.markLoss(session.guildId, player, { game: session.game });
        }
        return result;
      },
      awardMany(session, winners = []) {
        let last = null;
        for (const id of winners) last = self.points.award(session.guildId, id, { game: session.game });
        for (const player of session.participants || []) {
          if (!winners.includes(player)) self.points.markLoss(session.guildId, player, { game: session.game });
        }
        return last;
      },
      rewardLine(result) {
        if (!result) return '';
        const parts = [`+**${result.points}** points`];
        if (result.bonus) parts.push(`(streak bonus +${result.bonus})`);
        if (result.multiplier > 1) parts.push(`(happy hour ×${result.multiplier})`);
        return `🎁 ${parts.join(' ')} • win streak ${result.streak}`;
      },
      async finish(session, opts) {
        return self.finish(session, opts);
      },
    };
  }

  buildCommands() {
    const map = new Map();
    const add = (cmd, aliases) => {
      for (const alias of aliases) map.set(commandKey(alias), cmd);
    };
    // Only names the bot does not already own: the games never shadow a real
    // command (help/top/games keep working, whatever the prefix is).
    add('help', ['الالعاب', 'اوامر']);
    add('profile', ['نقاطي', 'mypoints', 'احصائياتي']);
    add('leaderboard', ['المتصدرين', 'متصدرين', 'توب', 'leaderboard']);
    add('cancel', ['الغاء', 'الغي', 'cancel']);
    add('reset', ['تصفير', 'resetpoints']);
    for (const game of Object.values(this.allGames)) add(game, [game.code, game.name, ...(game.aliases || [])]);
    return map;
  }

  // ------------------------------------------------------------------ entry

  async handleText(message) {
    try {
      if (!message || !message.guild || !message.channel) return false;
      if (message.author?.bot || message.webhookId || message.system) return false;
      const content = String(message.content || '').trim();
      if (!content) return false;
      if (content.startsWith(PREFIX)) return await this.handleCommand(message, content);
      return await this.handleAnswer(message, content);
    } catch (err) {
      warn('games-ar', 'text handling failed', err);
      return false;
    }
  }

  async handleCommand(message, content) {
    const raw = content.slice(PREFIX.length).trim();
    if (!raw) return false;
    const [token, ...args] = raw.split(/\s+/);
    const command = this.commands.get(commandKey(token));
    if (!command) return false;
    // A real bot command with this name wins: the games only fill the gaps.
    if (this.app.registry && typeof this.app.registry.get === 'function') {
      if (this.app.registry.get(token.replace(/[.,!?;:]+$/u, ''))) return false;
    }
    const guildId = message.guild.id;
    const channelId = message.channel.id;
    if (typeof command === 'object' && command.code && this.allGames[command.code]) {
      return await this.startGame(message, command, guildId, channelId);
    }
    if (command === 'help') {
      await this.send(message, this.helpPayload());
      return true;
    }
    if (command === 'profile') {
      await this.send(message, this.profilePayload(guildId, message.author.id));
      return true;
    }
    if (command === 'leaderboard') {
      await this.send(message, this.leaderboardPayload(guildId));
      return true;
    }
    if (command === 'cancel') {
      await this.cancelCommand(message, guildId, channelId);
      return true;
    }
    if (command === 'reset') {
      await this.resetCommand(message, guildId, args);
      return true;
    }
    return false;
  }

  async startGame(message, def, guildId, channelId) {
    if (this.soloGames[def.code]) return this.startSolo(message, def, guildId, channelId);
    if (this.chatGames[def.code] || this.boardGames[def.code])
      return this.startInstant(message, def, guildId, channelId);
    return this.startGroup(message, def, guildId, channelId);
  }

  // ------------------------------------------------------------- solo races

  async startSolo(message, def, guildId, channelId) {
    const existing = this.busyReason(guildId, channelId);
    if (existing) {
      await this.send(message, card({ title: 'A game is running', body: [existing], color: COLORS.warning }));
      return true;
    }
    const state = def.make();
    const session = this.sessions.create({
      id: newSessionId(),
      game: def.code,
      guildId,
      channelId,
      ownerId: message.author.id,
      players: [message.author.id],
      participants: [message.author.id],
      names: { [message.author.id]: message.member?.displayName || message.author.username },
      status: 'active',
      channel: message.channel,
      state: {
        ...state,
        phase: 'question',
        startedAt: this.now(),
        seconds: state.seconds || 20,
        hintIndex: 0,
        hints: state.hints || null,
        hintEveryMs: state.hintEveryMs || 0,
      },
    });
    const lock = this.locks.acquire(guildId, channelId, {
      game: def.code,
      ownerId: message.author.id,
      sessionId: session.id,
    });
    if (!lock.ok) {
      this.sessions.delete(session);
      await this.send(
        message,
        card({ title: 'A game is running', body: [this.busyText(lock.holder)], color: COLORS.warning }),
      );
      return true;
    }
    const sent = await this.send(message, this.soloPayload(session, def));
    session.messageId = sent?.id || null;
    this.sessions.touch(session);
    this.sessions.schedule(session, session.state.seconds * 1000, () => this.timeoutSolo(session));
    if (session.state.hints && session.state.hintEveryMs) {
      this.sessions.schedule(session, session.state.hintEveryMs, () => this.showHint(session, def, 1), 'hint');
    }
    return true;
  }

  soloPayload(session, def) {
    const state = session.state;
    const hints = state.hints || [];
    const shown = hints.slice(0, Math.max(1, (state.hintIndex || 0) + 1));
    const body = [state.prompt];
    if (hints.length > 1 && shown.length > 1) {
      body.push('', `**Hint ${shown.length}:** ${shown[shown.length - 1]}`);
    }
    body.push('', `⏱️ You have **${state.seconds}** seconds.`, 'Type the answer in chat; the first correct one takes the points.');
    return card({ title: def.name, body });
  }

  async showHint(session, def, index) {
    if (session.status !== 'active') return;
    const hints = session.state.hints || [];
    if (index >= hints.length) return;
    session.state.hintIndex = index;
    await this.post(session, this.soloPayload(session, def));
    this.sessions.schedule(session, session.state.hintEveryMs, () => this.showHint(session, def, index + 1), 'hint');
  }

  // ----------------------------------------------------- chat / board games

  async startInstant(message, def, guildId, channelId) {
    const existing = this.busyReason(guildId, channelId);
    if (existing) {
      await this.send(message, card({ title: 'A game is running', body: [existing], color: COLORS.warning }));
      return true;
    }
    const session = this.sessions.create({
      id: newSessionId(),
      game: def.code,
      guildId,
      channelId,
      ownerId: message.author.id,
      players: [message.author.id],
      participants: [message.author.id],
      names: { [message.author.id]: message.member?.displayName || message.author.username },
      status: 'active',
      channel: message.channel,
      state: {},
    });
    const lock = this.locks.acquire(guildId, channelId, {
      game: def.code,
      ownerId: message.author.id,
      sessionId: session.id,
    });
    if (!lock.ok) {
      this.sessions.delete(session);
      await this.send(
        message,
        card({ title: 'A game is running', body: [this.busyText(lock.holder)], color: COLORS.warning }),
      );
      return true;
    }
    await def.start(session);
    this.sessions.schedule(session, def.roundMs || DEFAULT_ROUND_MS, () => def.onTimeout(session));
    return true;
  }

  async handleAnswer(message, content) {
    if (looksLikeCommand(content)) return false;
    const guildId = message.guild.id;
    const session = this.sessions.inChannel(guildId, message.channel.id);
    if (!session || session.status !== 'active') return false;
    const chatDef = this.chatGames[session.game];
    if (chatDef) return await chatDef.onMessage(session, message, content);
    if (!this.soloGames[session.game]) return false;
    const state = session.state;
    if (!answerMatches(content, state.alts ? [state.answer, ...state.alts] : state.answer, { kind: state.kind }))
      return false;
    const speedMs = Math.max(0, this.now() - state.startedAt);
    const base = state.hints ? Math.max(5, 20 - 5 * (state.hintIndex || 0)) : null;
    const result = this.points.award(guildId, message.author.id, { game: session.game, speedMs, base });
    const name = message.member?.displayName || message.author.username;
    await this.finish(session, {
      title: `${this.soloGames[session.game].name} — win`,
      intro: `<@${message.author.id}> (${name}) answered correctly.`,
      body: [this.api().rewardLine(result), `Speed: **${seconds(speedMs)}**`, `Answer: **${state.answer}**`],
      color: COLORS.success,
    });
    return true;
  }

  async timeoutSolo(session) {
    if (!session || session.status !== 'active') return;
    await this.finish(session, {
      title: `${this.soloGames[session.game].name} — out of time`,
      intro: 'Nobody answered in time.',
      body: [`The answer was **${session.state.answer}**`],
      color: COLORS.warning,
    });
  }

  // ------------------------------------------------------------ group games

  async startGroup(message, def, guildId, channelId) {
    const existing = this.busyReason(guildId, channelId);
    if (existing) {
      await this.send(message, card({ title: 'A game is running', body: [existing], color: COLORS.warning }));
      return true;
    }
    const session = this.sessions.create({
      id: newSessionId(),
      game: def.code,
      guildId,
      channelId,
      ownerId: message.author.id,
      players: [message.author.id],
      participants: [],
      names: { [message.author.id]: message.member?.displayName || message.author.username },
      status: 'lobby',
      channel: message.channel,
      minPlayers: def.minPlayers,
      maxPlayers: def.maxPlayers,
      state: {},
    });
    const lock = this.locks.acquire(guildId, channelId, {
      game: def.code,
      ownerId: message.author.id,
      sessionId: session.id,
    });
    if (!lock.ok) {
      this.sessions.delete(session);
      await this.send(
        message,
        card({ title: 'A game is running', body: [this.busyText(lock.holder)], color: COLORS.warning }),
      );
      return true;
    }
    const sent = await this.send(message, this.lobbyPayload(session));
    session.messageId = sent?.id || null;
    this.sessions.touch(session);
    this.sessions.schedule(session, LOBBY_MS, () => this.timeoutLobby(session));
    return true;
  }

  lobbyPayload(session) {
    const def = this.groupGames[session.game];
    const players = session.players.map((id) => `• <@${id}>`).join('\n');
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(this.api().cid(session, 'join')).setLabel('Join').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(this.api().cid(session, 'start')).setLabel('Start').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(this.api().cid(session, 'cancel')).setLabel('Cancel').setStyle(ButtonStyle.Danger),
    );
    return {
      ...card({
        title: def.name,
        intro: def.lobbyText,
        body: [
          `**Players (${session.players.length}/${def.maxPlayers})**`,
          players || '—',
          '',
          `Minimum: **${def.minPlayers}** • sign-up closes in 90 seconds.`,
        ],
      }),
      components: [row],
    };
  }

  async joinLobby(session, interaction) {
    const userId = interaction.user.id;
    if (session.players.includes(userId)) {
      await interaction.reply({ content: 'You are already signed up.', flags: EPH }).catch(() => {});
      return;
    }
    if (session.players.length >= session.maxPlayers) {
      await interaction.reply({ content: 'The game is full.', flags: EPH }).catch(() => {});
      return;
    }
    session.players.push(userId);
    session.names[userId] = interaction.member?.displayName || interaction.user.username;
    this.sessions.touch(session);
    await interaction.deferUpdate().catch(() => {});
    await this.post(session, this.lobbyPayload(session));
  }

  async startLobby(session, interaction) {
    const def = this.groupGames[session.game];
    if (interaction.user.id !== session.ownerId) {
      await interaction.reply({ content: 'Only the host can start.', flags: EPH }).catch(() => {});
      return;
    }
    if (session.players.length < def.minPlayers) {
      await interaction
        .reply({ content: `You need at least **${def.minPlayers}** players.`, flags: EPH })
        .catch(() => {});
      return;
    }
    session.status = 'active';
    session.participants = session.players.slice();
    this.sessions.touch(session);
    await interaction.deferUpdate().catch(() => {});
    await def.start(session);
  }

  async timeoutLobby(session) {
    if (!session || session.status !== 'lobby') return;
    await this.finish(session, {
      title: this.groupGames[session.game].name,
      intro: 'Sign-up closed before the game started.',
      body: ['Run the command again if you want to play.'],
      color: COLORS.warning,
    });
  }

  async handleComponent(interaction) {
    const id = String(interaction.customId || '');
    if (!id.startsWith('ga:')) return false;
    const [, game, sessionId, action, ...extra] = id.split(':');
    const session = this.sessions.get(sessionId);
    if (!session || session.game !== game) {
      await interaction
        .reply({ content: 'That game has ended (or the bot restarted). Start a new one.', flags: EPH })
        .catch(() => {});
      return true;
    }
    if (action === 'cancel') {
      await this.cancelLobby(session, interaction);
      return true;
    }
    if (action === 'join') {
      await this.joinLobby(session, interaction);
      return true;
    }
    if (action === 'start') {
      await this.startLobby(session, interaction);
      return true;
    }
    if (session.status !== 'active') {
      await interaction.reply({ content: 'No game is running right now.', flags: EPH }).catch(() => {});
      return true;
    }
    const def = this.groupGames[session.game] || this.boardGames[session.game];
    if (!def || typeof def.onComponent !== 'function') return false;
    const ctx = {
      action,
      values: interaction.values || extra,
      userId: interaction.user.id,
      async ephemeral(content) {
        await interaction.reply({ content, flags: EPH }).catch(() => {});
      },
      async ephemeralMenu(menu) {
        await interaction
          .reply({ components: [new ActionRowBuilder().addComponents(menu)], flags: EPH })
          .catch(() => {});
      },
      async ack() {
        await interaction.deferUpdate().catch(() => {});
      },
    };
    return await def.onComponent(session, ctx);
  }

  async cancelLobby(session, interaction) {
    const allowed = interaction.user.id === session.ownerId || isAdmin(interaction.member, this.app);
    if (!allowed) {
      await interaction.reply({ content: 'Only the host or staff.', flags: EPH }).catch(() => {});
      return;
    }
    await interaction.deferUpdate().catch(() => {});
    await this.finish(session, {
      title: this.gameName(session.game),
      intro: 'اللعبة اتلغت.',
      color: COLORS.warning,
    });
  }

  // ---------------------------------------------------------------- helpers

  busyReason(guildId, channelId) {
    const active = this.sessions.inChannel(guildId, channelId);
    if (active) return `في لعبة شغالة هنا دلوقتي (${this.gameName(active.game)}). خلصوها أو اكتب \`${PREFIX}الغاء\`.`;
    const lock = this.locks.peek(guildId, channelId);
    if (lock && !this.locks.isStale(lock)) return 'القناة مشغولة بلعبة لسه شغالة. استنوا شوية أو اكتبوا `!الغاء`.';
    if (lock) this.locks.release(guildId, channelId);
    return null;
  }

  busyText(holder) {
    return `القناة مشغولة بلعبة ${this.gameName(holder?.game)}. اكتبوا \`${PREFIX}الغاء\` لو عايزين تقفلوها.`;
  }

  gameName(code) {
    return this.allGames[code]?.name || code || 'لعبة';
  }

  async send(message, payload) {
    try {
      return await message.channel.send({ ...payload, allowedMentions: { parse: [] } });
    } catch (err) {
      warn('games-ar', 'send failed', err);
      return null;
    }
  }

  async channelOf(session) {
    if (session.channel) return session.channel;
    try {
      const channel = await this.app.client.channels.fetch(session.channelId);
      session.channel = channel;
      return channel;
    } catch {
      return null;
    }
  }

  async post(session, payload) {
    const channel = await this.channelOf(session);
    if (!channel) return null;
    const body = { ...payload, allowedMentions: { parse: [] } };
    if (session.messageId) {
      try {
        const msg = await channel.messages.fetch(session.messageId);
        if (msg) return await msg.edit(body);
      } catch {
        /* message deleted: fall through and post a fresh one */
      }
    }
    try {
      const sent = await channel.send(body);
      session.messageId = sent?.id || null;
      this.sessions.touch(session);
      return sent;
    } catch (err) {
      warn('games-ar', 'post failed', err);
      return null;
    }
  }

  async finish(session, { title, intro = '', body = [], color = COLORS.neutral }) {
    const payload = card({ title, intro, body, color });
    await this.post(session, payload);
    this.locks.release(session.guildId, session.channelId, session.id);
    this.sessions.delete(session);
  }

  async cancelCommand(message, guildId, channelId) {
    const session = this.sessions.inChannel(guildId, channelId);
    if (!session) {
      await this.send(
        message,
        card({ title: 'مفيش لعبة', body: ['مفيش لعبة شغالة في الروم ده.'], color: COLORS.warning }),
      );
      return;
    }
    const allowed = session.ownerId === message.author.id || isAdmin(message.member, this.app);
    if (!allowed) {
      await this.send(
        message,
        card({ title: 'مش مسموح', body: ['صاحب اللعبة أو الإدارة بس اللي يلغي.'], color: COLORS.warning }),
      );
      return;
    }
    await this.finish(session, { title: this.gameName(session.game), intro: 'اللعبة اتلغت.', color: COLORS.warning });
  }

  async resetCommand(message, guildId, args) {
    if (!isAdmin(message.member, this.app)) {
      await this.send(message, card({ title: 'مش مسموح', body: ['الأمر ده للإدارة بس.'], color: COLORS.error }));
      return;
    }
    const match = (args || []).join(' ').match(/<@!?(\d+)>/);
    const userId = match ? match[1] : null;
    const count = this.points.reset(guildId, userId);
    await this.send(
      message,
      card({
        title: 'تصفير النقاط',
        body: [userId ? `نقاط <@${userId}> اتصفرت.` : `نقاط **${count}** لاعب اتصفرت.`],
        color: COLORS.success,
      }),
    );
  }

  helpPayload() {
    const line = (def) => `• \`${PREFIX}${(def.aliases || [def.code])[0]}\` — ${def.name}`;
    const group = Object.values(this.groupGames).map(line).join('\n');
    const solo = [...Object.values(this.soloGames), ...Object.values(this.chatGames), ...Object.values(this.boardGames)]
      .map(line)
      .join('\n');
    return card({
      title: 'الألعاب',
      intro: 'لعبة واحدة بس في الروم في نفس الوقت.',
      sections: [
        { heading: 'ألعاب جماعية', text: group },
        { heading: 'ألعاب فردية', text: solo },
        { label: 'النقاط', text: `\`${PREFIX}نقاطي\` • \`${PREFIX}المتصدرين\`` },
        { label: 'الإدارة', text: `\`${PREFIX}الغاء\` • \`${PREFIX}تصفير [@عضو]\`` },
      ],
    });
  }

  profilePayload(guildId, userId) {
    const stats = this.points.stats(guildId, userId);
    const rank = this.points.rank(guildId, userId);
    const winRate = stats.gamesPlayed ? ((stats.wins / stats.gamesPlayed) * 100).toFixed(1) : '0.0';
    const fastest = stats.fastestMs === null ? '—' : seconds(stats.fastestMs);
    return card({
      title: 'إحصائياتي',
      intro: `<@${userId}>`,
      sections: [
        { label: 'الترتيب', text: rank ? `#${rank}` : '—' },
        { label: 'النقاط', text: `**${stats.points}**` },
        { label: 'الألعاب', text: `**${stats.gamesPlayed}**` },
        { label: 'الانتصارات', text: `**${stats.wins}** • نسبة الفوز **${winRate}%**` },
        { label: 'السلسلة', text: `الحالية **${stats.streak}** • أطول سلسلة **${stats.bestStreak}**` },
        { label: 'أسرع إجابة', text: `**${fastest}**` },
        {
          label: 'آخر لعب',
          text: stats.lastPlayedAt ? `<t:${Math.floor(stats.lastPlayedAt / 1000)}:R>` : '—',
        },
      ],
    });
  }

  leaderboardPayload(guildId) {
    const rows = this.points.leaderboard(guildId, 10);
    const medals = ['🥇', '🥈', '🥉'];
    const body = rows.length
      ? rows.map(
          (row, i) => `${medals[i] || `**#${i + 1}**`} <@${row.userId}> — **${row.points}** نقطة • ${row.wins} فوز`,
        )
      : ['مفيش نتايج لسه. ابدأوا لعبة بأمر `!الالعاب`.'];
    return card({ title: 'المتصدرين', intro: 'أفضل 10 لاعبين بالنقاط.', body });
  }
}

module.exports = GamesAr;
