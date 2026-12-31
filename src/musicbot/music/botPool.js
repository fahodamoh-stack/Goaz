'use strict';

const { Client, GatewayIntentBits } = require('discord.js');
const { UserError, describeError } = require('../utils/errors');

/**
 * The music bot accounts.
 *
 * Every account in `config.musicBots` logs in as its own Discord user, next to
 * the main bot (which is always the first music bot). A guild is handed to
 * whichever account is free; the player keeps that account until it is
 * destroyed, so one guild's music never moves under the listeners' feet.
 *
 * Two rules matter more than the rest:
 *   - one account failing to log in must never stop the others, and
 *   - adding or removing an account is a config edit, never a code change.
 */
class MusicBotPool {
  constructor({ config, logger, createClient, primaryClient = null }) {
    this.config = config;
    this.logger = logger;
    this.createClient = createClient || defaultCreateClient;
    this.primaryClient = primaryClient;
    this.bots = new Map();
    this.assignments = new Map();
  }

  /** Every configured account, main bot first. */
  entries() {
    const list = [];
    // The main bot is a music bot whether or not its token is visible here:
    // the app may have logged in with a different variable name.
    if (this.config.token || this.primaryClient) {
      list.push({
        id: 'primary',
        label: this.config.primaryBotLabel || 'Main bot',
        token: this.config.token || '',
        primary: true,
      });
    }
    for (const bot of this.config.musicBots || []) {
      if (!bot || !bot.token) continue;
      list.push({ id: bot.id, label: bot.label, token: bot.token, primary: false });
    }
    return list;
  }

  /**
   * Log every account in. Failures are recorded per account and never thrown:
   * a broken token leaves the others working.
   */
  async start() {
    const results = [];
    for (const entry of this.entries()) {
      if (this.bots.has(entry.id)) continue;
      const record = {
        id: entry.id,
        label: entry.label,
        token: entry.token,
        primary: entry.primary,
        client: null,
        status: 'starting',
        error: null,
      };
      this.bots.set(entry.id, record);

      if (entry.primary) {
        record.client = this.primaryClient;
        record.status = this.primaryClient ? 'ready' : 'failed';
        if (!this.primaryClient) record.error = 'the main bot client is not available';
        results.push(record);
        continue;
      }

      try {
        const client = this.createClient();
        await client.login(entry.token);
        record.client = client;
        record.status = 'ready';
        this.logger.info('music bot logged in', {
          id: entry.id,
          label: entry.label,
          user: client.user?.tag || null,
        });
      } catch (error) {
        record.status = 'failed';
        record.error = describeError(error);
        this.logger.error('music bot login failed; the other music bots keep working', {
          id: entry.id,
          label: entry.label,
          error: record.error,
        });
      }
      results.push(record);
    }
    return results;
  }

  /** The main bot logs in through the app, not through this pool. */
  setPrimaryClient(client) {
    this.primaryClient = client;
    const record = this.bots.get('primary');
    if (!record) return;
    if (!client) {
      record.client = null;
      record.status = 'failed';
      record.error = 'the main bot client is not available';
      return;
    }
    record.client = client;
    record.status = 'ready';
    record.error = null;
  }

  guildOf(record, guildId) {
    const cache = record?.client?.guilds?.cache;
    if (!cache || typeof cache.get !== 'function') return null;
    return cache.get(String(guildId)) || null;
  }

  isUsable(record, guildId) {
    return Boolean(record && record.status === 'ready' && this.guildOf(record, guildId));
  }

  /** Free = logged in, in this guild, and not already playing in another one. */
  isFree(record, guildId) {
    if (!this.isUsable(record, guildId)) return false;
    for (const [otherGuild, botId] of this.assignments) {
      if (botId === record.id && otherGuild !== String(guildId)) return false;
    }
    return true;
  }

  /** The account for this guild: the one it already has, else the next free one. */
  acquire(guildId) {
    const key = String(guildId);
    const current = this.assignments.get(key);
    if (current) {
      const record = this.bots.get(current);
      if (this.isUsable(record, key)) return record;
      this.assignments.delete(key);
    }
    for (const record of this.bots.values()) {
      if (this.isFree(record, key)) {
        this.assignments.set(key, record.id);
        this.logger.info('music bot assigned', { guildId: key, id: record.id, label: record.label });
        return record;
      }
    }
    return null;
  }

  release(guildId, botId = null) {
    const key = String(guildId);
    const current = this.assignments.get(key);
    if (!current) return false;
    if (botId && current !== botId) return false;
    this.assignments.delete(key);
    return true;
  }

  /** Counts that make a plain "why can't it play" answer possible. */
  availability(guildId) {
    const key = String(guildId);
    let ready = 0;
    let inGuild = 0;
    let busy = 0;
    let failed = 0;
    for (const record of this.bots.values()) {
      if (record.status === 'failed') {
        failed += 1;
        continue;
      }
      if (record.status !== 'ready') continue;
      ready += 1;
      if (!this.isUsable(record, key)) continue;
      inGuild += 1;
      if (!this.isFree(record, key)) busy += 1;
    }
    return { total: this.bots.size, ready, inGuild, busy, failed, free: Math.max(0, inGuild - busy) };
  }

  /** A plain sentence for "no music bot is free", never a silent queue. */
  explainUnavailable(guildId) {
    const { total, ready, inGuild, failed } = this.availability(guildId);
    if (total === 0) {
      return new UserError('No music bot is configured yet. Add one token in the music config.', {
        code: 'MUSIC_BOTS_NONE',
      });
    }
    if (inGuild === 0) {
      if (ready > 0) {
        return new UserError('No music bot is in this server yet. Invite one of the music bot accounts.', {
          code: 'MUSIC_BOTS_NOT_IN_GUILD',
        });
      }
      return new UserError(
        failed > 0
          ? 'No music bot could log in right now. Check the bot tokens in the logs.'
          : 'The music bots are still starting up. Try again in a few seconds.',
        { code: 'MUSIC_BOTS_OFFLINE' },
      );
    }
    return new UserError('All music bots are busy right now. Try again in a minute.', {
      code: 'MUSIC_BOTS_BUSY',
    });
  }

  statuses() {
    return [...this.bots.values()].map((record) => ({
      id: record.id,
      label: record.label,
      status: record.status,
      error: record.error,
      guildId: [...this.assignments.entries()].find(([, botId]) => botId === record.id)?.[0] || null,
    }));
  }

  get size() {
    return this.bots.size;
  }

  /** Shut down the extra accounts. The main bot belongs to the app. */
  async destroy() {
    for (const record of this.bots.values()) {
      if (record.primary || !record.client) continue;
      try {
        record.client.destroy();
      } catch (error) {
        this.logger.debug('music bot destroy failed', { id: record.id, error: describeError(error) });
      }
      record.status = 'stopped';
      record.client = null;
    }
    this.assignments.clear();
  }
}

function defaultCreateClient() {
  return new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
}

module.exports = { MusicBotPool, defaultCreateClient };
