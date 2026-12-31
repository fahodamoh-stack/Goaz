'use strict';

const { EmbedBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { COLORS } = require('../../utils/embedStyle');
const { isAdmin } = require('../../utils/permissions');
const { warn } = require('../../utils/errors');
const { Sessions } = require('./session');
const { ChannelLocks } = require('./locks');
const { Points } = require('./points');
const createSoloGames = require('./solo');
const createGroupGames = require('./group');
const { normalizeCommand, answerMatches, looksLikeCommand } = require('./text');

const EPH = MessageFlags.Ephemeral;
const PREFIX = '!';
const LOBBY_MS = 90 * 1000;

function newSessionId() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function commandKey(token) {
  return normalizeCommand(token);
}

function seconds(ms) {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} ث`;
}

// The Arabic ! games: group games with buttons, solo race games answered in
// chat, one shared points system on top of the existing coin wallet, and one
// game per channel guarded by a lock that survives nothing but a restart.
class GamesAr {
  constructor(app, options = {}) {
    this.app = app;
    this.now = options.now || Date.now;
    this.rng = options.rng || Math.random;
    this.timers = options.timers;
    this.sessions = new Sessions({
      store: app.store,
      now: this.now,
      timers: options.timers,
      onError: (err, session) => warn('games-ar', `timer failed ${session ? session.game : '?'}`, err),
    });
    this.locks = new ChannelLocks({ store: app.store, now: this.now, ttlMs: options.lockTtlMs });
    this.points = new Points({ store: app.store, coins: app.coins, now: this.now, levels: app.levels || null });
    this.soloGames = createSoloGames({ rng: this.rng });
    this.groupGames = createGroupGames(this.api());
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
      sessions: this.sessions,
      points: this.points,
      now: this.now,
      cid(session, action, extra) {
        return ['ga', session.game, session.id, action, extra].filter((x) => x !== undefined && x !== null).join(':');
      },
      embed(title, description, color = COLORS.neutral) {
        return {
          embeds: [
            new EmbedBuilder().setColor(color).setTitle(title).setDescription(String(description).slice(0, 3900)),
          ],
          allowedMentions: { parse: [] },
        };
      },
      schedule(session, ms, fn) {
        self.sessions.schedule(session, ms, fn);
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
      rewardLine(result) {
        if (!result) return '';
        const parts = [`+**${result.points}** نقطة`];
        if (result.bonus) parts.push(`(مكافأة سلسلة +${result.bonus})`);
        if (result.multiplier > 1) parts.push(`(هابي آور ×${result.multiplier})`);
        return `🎁 ${parts.join(' ')} • سلسلة ${result.streak} فوز`;
      },
      async finish(session, { title, description, color }) {
        return self.finish(session, { title, description, color });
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
    for (const game of Object.values(this.groupGames)) add(game, [game.code, ...game.aliases]);
    for (const game of Object.values(this.soloGames)) add(game, [game.code, ...game.aliases]);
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
    if (typeof command === 'object' && command.code && this.groupGames[command.code]) {
      return await this.startGroup(message, command, guildId, channelId);
    }
    if (typeof command === 'object' && command.code && this.soloGames[command.code]) {
      return await this.startSolo(message, command, guildId, channelId);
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

  // ------------------------------------------------------------- solo races

  async startSolo(message, def, guildId, channelId) {
    const existing = this.busyReason(guildId, channelId);
    if (existing) {
      await this.send(message, this.api().embed('🎮 في لعبة شغالة', existing, COLORS.warning));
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
      },
    });
    const lock = this.locks.acquire(guildId, channelId, {
      game: def.code,
      ownerId: message.author.id,
      sessionId: session.id,
    });
    if (!lock.ok) {
      this.sessions.delete(session);
      await this.send(message, this.api().embed('🎮 في لعبة شغالة', this.busyText(lock.holder), COLORS.warning));
      return true;
    }
    const payload = this.api().embed(
      `${def.name}`,
      `${state.prompt}\n\n⏱️ عندكم **${session.state.seconds}** ثانية.\nاكتب الجواب في الشات، أول واحد يكتبه صح ياخد النقاط.`,
    );
    const sent = await this.send(message, payload);
    session.messageId = sent?.id || null;
    this.sessions.touch(session);
    this.sessions.schedule(session, session.state.seconds * 1000, () => this.timeoutSolo(session));
    return true;
  }

  async handleAnswer(message, content) {
    if (looksLikeCommand(content)) return false;
    const guildId = message.guild.id;
    const session = this.sessions.inChannel(guildId, message.channel.id);
    if (!session || session.status !== 'active' || !this.soloGames[session.game]) return false;
    const state = session.state;
    if (!answerMatches(content, state.answer, { kind: state.kind })) return false;
    const speedMs = Math.max(0, this.now() - state.startedAt);
    const result = this.points.award(guildId, message.author.id, { game: session.game, speedMs });
    const name = message.member?.displayName || message.author.username;
    await this.finish(session, {
      title: `${this.soloGames[session.game].name} — فوز`,
      description: `<@${message.author.id}> (${name}) جاوب صح! ✅\n${this.api().rewardLine(result)}\nالسرعة: **${seconds(speedMs)}**\nالجواب: **${state.answer}**`,
      color: COLORS.success,
    });
    return true;
  }

  async timeoutSolo(session) {
    if (!session || session.status !== 'active') return;
    await this.finish(session, {
      title: `${this.soloGames[session.game].name} — الوقت خلص`,
      description: `محدش جاوب في الوقت.\nالجواب الصح: **${session.state.answer}**`,
      color: COLORS.warning,
    });
  }

  // ------------------------------------------------------------ group games

  async startGroup(message, def, guildId, channelId) {
    const existing = this.busyReason(guildId, channelId);
    if (existing) {
      await this.send(message, this.api().embed('🎮 في لعبة شغالة', existing, COLORS.warning));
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
      await this.send(message, this.api().embed('🎮 في لعبة شغالة', this.busyText(lock.holder), COLORS.warning));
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
    const players = session.players.map((id) => `• <@${id}>`).join('\n') || '—';
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(this.api().cid(session, 'join')).setLabel('انضم').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(this.api().cid(session, 'start')).setLabel('ابدأ').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(this.api().cid(session, 'cancel')).setLabel('إلغاء').setStyle(ButtonStyle.Danger),
    );
    return {
      ...this.api().embed(
        `🎮 ${def.name}`,
        `${def.lobbyText}\n\nاللاعبين (${session.players.length}/${def.maxPlayers}):\n${players}\n\nأقل عدد: **${def.minPlayers}** • التسجيل بيقفل بعد 90 ثانية.`,
      ),
      components: [row],
    };
  }

  async joinLobby(session, interaction) {
    const userId = interaction.user.id;
    if (session.players.includes(userId)) {
      await interaction.reply({ content: 'أنت مسجل بالفعل.', flags: EPH }).catch(() => {});
      return;
    }
    if (session.players.length >= session.maxPlayers) {
      await interaction.reply({ content: 'اللعبة كاملة.', flags: EPH }).catch(() => {});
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
      await interaction.reply({ content: 'صاحب اللعبة بس اللي يبدأ.', flags: EPH }).catch(() => {});
      return;
    }
    if (session.players.length < def.minPlayers) {
      await interaction
        .reply({
          content: `محتاجين **${def.minPlayers}** لاعبين على الأقل.`,
          flags: EPH,
        })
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
      title: `🎮 ${this.groupGames[session.game].name}`,
      description: 'التسجيل خلص من غير ما اللعبة تبدأ. اكتب الأمر تاني لو عايزين تلعبوا.',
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
        .reply({ content: 'اللعبة دي انتهت (أو البوت اتعاد تشغيله). ابدأوا لعبة جديدة.', flags: EPH })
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
      await interaction.reply({ content: 'اللعبة مش شغالة دلوقتي.', flags: EPH }).catch(() => {});
      return true;
    }
    const def = this.groupGames[session.game];
    if (!def || typeof def.onComponent !== 'function') return false;
    const ctx = {
      action,
      values: interaction.values || extra,
      userId: interaction.user.id,
      async ephemeral(content) {
        await interaction.reply({ content, flags: EPH }).catch(() => {});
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
      await interaction.reply({ content: 'صاحب اللعبة أو الإدارة بس.', flags: EPH }).catch(() => {});
      return;
    }
    await interaction.deferUpdate().catch(() => {});
    await this.finish(session, {
      title: `🎮 ${this.groupGames[session.game].name}`,
      description: 'اللعبة اتلغت.',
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
    return this.groupGames[code]?.name || this.soloGames[code]?.name || code || 'لعبة';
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

  async finish(session, { title, description, color = COLORS.neutral }) {
    const payload = this.api().embed(title, description, color);
    await this.post(session, payload);
    this.locks.release(session.guildId, session.channelId, session.id);
    this.sessions.delete(session);
  }

  async cancelCommand(message, guildId, channelId) {
    const session = this.sessions.inChannel(guildId, channelId);
    if (!session) {
      await this.send(message, this.api().embed('🎮 مفيش لعبة', 'مفيش لعبة شغالة في الروم ده.', COLORS.warning));
      return;
    }
    const allowed = session.ownerId === message.author.id || isAdmin(message.member, this.app);
    if (!allowed) {
      await this.send(message, this.api().embed('🎮 مش مسموح', 'صاحب اللعبة أو الإدارة بس اللي يلغي.', COLORS.warning));
      return;
    }
    await this.finish(session, {
      title: `🎮 ${this.gameName(session.game)}`,
      description: 'اللعبة اتلغت.',
      color: COLORS.warning,
    });
  }

  async resetCommand(message, guildId, args) {
    if (!isAdmin(message.member, this.app)) {
      await this.send(message, this.api().embed('🎮 مش مسموح', 'الأمر ده للإدارة بس.', COLORS.error));
      return;
    }
    const match = (args || []).join(' ').match(/<@!?(\d+)>/);
    const userId = match ? match[1] : null;
    const count = this.points.reset(guildId, userId);
    await this.send(
      message,
      this.api().embed(
        '🎮 تصفير النقاط',
        userId ? `نقاط <@${userId}> اتصفرت.` : `نقاط **${count}** لاعب اتصفرت.`,
        COLORS.success,
      ),
    );
  }

  helpPayload() {
    const group = Object.values(this.groupGames)
      .map((g) => `• \`${PREFIX}${g.aliases[0]}\` — ${g.name}`)
      .join('\n');
    const solo = Object.values(this.soloGames)
      .map((g) => `• \`${PREFIX}${g.aliases[0]}\` — ${g.name}`)
      .join('\n');
    return this.api().embed(
      '🎮 الألعاب',
      [
        '**ألعاب جماعية** (سجل وابدأ، والبوت يدير الجولات):',
        group,
        '',
        '**ألعاب فردية** (السؤال يطلع للكل وأول واحد يجاوب ياخد النقاط):',
        solo,
        '',
        `**النقاط:** \`${PREFIX}نقاطي\` • \`${PREFIX}المتصدرين\``,
        `**الإدارة:** \`${PREFIX}الغاء\` • \`${PREFIX}تصفير [@عضو]\``,
        '',
        'لعبة واحدة بس في الروم في نفس الوقت.',
      ].join('\n'),
    );
  }

  profilePayload(guildId, userId) {
    const stats = this.points.stats(guildId, userId);
    const rank = this.points.rank(guildId, userId);
    const winRate = stats.gamesPlayed ? ((stats.wins / stats.gamesPlayed) * 100).toFixed(1) : '0.0';
    const fastest = stats.fastestMs === null ? '—' : seconds(stats.fastestMs);
    return this.api().embed(
      `📊 إحصائيات <@${userId}>`,
      [
        `الترتيب: **${rank ? `#${rank}` : '—'}**`,
        `النقاط: **${stats.points}**`,
        `مجموع الألعاب: **${stats.gamesPlayed}**`,
        `الانتصارات: **${stats.wins}**`,
        `نسبة الفوز: **${winRate}%**`,
        `أطول سلسلة: **${stats.bestStreak}** (الحالية: ${stats.streak})`,
        `أسرع إجابة: **${fastest}**`,
        stats.lastPlayedAt ? `آخر لعب: <t:${Math.floor(stats.lastPlayedAt / 1000)}:R>` : 'آخر لعب: —',
      ].join('\n'),
    );
  }

  leaderboardPayload(guildId) {
    const rows = this.points.leaderboard(guildId, 10);
    const medals = ['🥇', '🥈', '🥉'];
    const body = rows.length
      ? rows
          .map(
            (row, i) => `${medals[i] || `**#${i + 1}**`} <@${row.userId}> — **${row.points}** نقطة • ${row.wins} فوز`,
          )
          .join('\n')
      : 'مفيش نتايج لسه. ابدأوا لعبة بأمر `!العاب`.';
    return this.api().embed('🏆 المتصدرين', body);
  }
}

module.exports = GamesAr;
