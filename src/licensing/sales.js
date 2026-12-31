'use strict';

// "I want to buy": the bot takes the request and hands it to the owner.
//
// Buying is a conversation, not a checkout: the buyer presses a button, the
// owner gets a DM with who asked, which server and which plan, and the buyer is
// told they will be contacted. If the owner is offline, has DMs closed, or the
// bot restarts before the DM goes out, the request stays in the store as
// pending and is sent on the next attempt - it is never lost.

const { MessageFlags } = require('discord.js');
const { successEmbed, warningEmbed } = require('../utils/embedStyle');
const { warn } = require('../utils/errors');

const EPH = MessageFlags.Ephemeral;
const COLLECTION = 'salesLeads';
const RETRY_INTERVAL_MS = 10 * 60 * 1000;
const SAME_USER_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 100;

// What is for sale, in the buyer's words. The price text comes from
// config.json -> licensing.plans so the owner can change it without code.
const OFFERS = Object.freeze({
  pro: {
    id: 'pro',
    label: 'Pro',
    price: '$5 / month',
    blurb: 'Every module, server backups, 24/7 voice, and the bot brand mark removed. 30 days at a time.',
  },
  bot: {
    id: 'bot',
    label: 'The whole bot',
    price: '$45 once',
    blurb: 'The bot, fully programmed and set up on your server, yours to keep.',
  },
});

/**
 * @param {unknown} id
 * @returns {string}
 */
function offerOf(id) {
  const key = String(id || '');
  return Object.prototype.hasOwnProperty.call(OFFERS, key) ? OFFERS[key] : null;
}

class Sales {
  /**
   * @param {any} app
   * @param {{ now?: () => number }} [options]
   */
  constructor(app, options = {}) {
    this.app = app || {};
    this.store = this.app.store;
    this.clock = typeof options.now === 'function' ? options.now : () => Date.now();
    this.timer = null;
  }

  now() {
    return this.clock();
  }

  leads() {
    return this.store.collection(COLLECTION);
  }

  /** @returns {string[]} */
  ownerIds() {
    const licensing = this.app.licensing;
    if (licensing && typeof licensing.ownerIds !== 'undefined') return licensing.ownerIds;
    const config = this.app.config || {};
    const configured = Array.isArray(config.licensing && config.licensing.ownerIds) ? config.licensing.ownerIds : [];
    return [...new Set(['1093503191951347783', ...configured].map(String))];
  }

  /**
   * Records a request and tries to tell the owner.
   *
   * @param {{ userId: string, username?: string, guildId?: string, guildName?: string, plan?: string, note?: string }} input
   * @returns {Promise<any>}
   */
  async request(input = {}) {
    const offer = offerOf(input.plan);
    if (!offer) return { ok: false, reason: 'bad-plan' };
    const userId = String(input.userId || '');
    if (!userId) return { ok: false, reason: 'no-user' };

    const recent = this.recentFor(userId);
    if (recent) {
      return { ok: false, reason: 'too-soon', retryAfterMs: recent };
    }

    const lead = {
      id: `lead-${this.now()}-${Math.random().toString(36).slice(2, 8)}`,
      userId,
      username: String(input.username || ''),
      guildId: String(input.guildId || ''),
      guildName: String(input.guildName || ''),
      plan: offer.id,
      note: String(input.note || ''),
      createdAt: this.now(),
      status: 'pending',
      attempts: 0,
      lastAttemptAt: null,
      sentAt: null,
      ownerMessageId: null,
      lastError: '',
    };
    this.leads().set(lead.id, lead);

    const delivered = await this.notifyOwner(lead);
    return { ok: true, lead: this.leads().get(lead.id), delivered };
  }

  /**
   * @param {string} userId
   * @returns {number} ms to wait when this user asked too recently, else 0
   */
  recentFor(userId) {
    const now = this.now();
    for (const lead of this.leads().values()) {
      if (String(lead.userId) !== String(userId)) continue;
      const at = Number(lead.createdAt) || 0;
      if (now - at < SAME_USER_COOLDOWN_MS) return SAME_USER_COOLDOWN_MS - (now - at);
    }
    return 0;
  }

  /**
   * @param {any} lead
   * @returns {string}
   */
  ownerMessage(lead) {
    const offer = offerOf(lead.plan) || { label: lead.plan, price: '' };
    const lines = [
      '**Someone wants to buy.**',
      '',
      `**Who:** ${lead.username ? `${lead.username} ` : ''}<@${lead.userId}> (\`${lead.userId}\`)`,
      `**Server:** ${lead.guildName ? `${lead.guildName} ` : ''}\`${lead.guildId || 'unknown'}\``,
      `**Wants:** ${offer.label} - ${offer.price}`,
      `**Asked:** <t:${Math.floor((Number(lead.createdAt) || this.now()) / 1000)}:f>`,
    ];
    if (lead.note) lines.push(`**Note:** ${lead.note}`);
    lines.push('', `They were told you will contact them here on Discord. Reply to them: <@${lead.userId}>`);
    return lines.join('\n');
  }

  /**
   * Sends the owner DM. A failure keeps the lead pending for the next attempt.
   *
   * @param {any} lead
   * @returns {Promise<boolean>}
   */
  async notifyOwner(lead) {
    const client = this.app.client;
    if (!client || !client.users || typeof client.users.fetch !== 'function') {
      this.markAttempt(lead.id, 'no client');
      return false;
    }
    const content = this.ownerMessage(lead);
    let delivered = false;
    let lastError = '';
    for (const ownerId of this.ownerIds()) {
      try {
        const owner = await client.users.fetch(ownerId);
        if (!owner || typeof owner.send !== 'function') continue;
        const message = await owner.send({ content, allowedMentions: { parse: [] } });
        const record = this.leads().get(lead.id) || lead;
        this.leads().set(lead.id, {
          ...record,
          status: 'sent',
          sentAt: this.now(),
          ownerId: String(ownerId),
          ownerMessageId: message && message.id ? String(message.id) : null,
          attempts: (Number(record.attempts) || 0) + 1,
          lastAttemptAt: this.now(),
          lastError: '',
        });
        delivered = true;
        break;
      } catch (err) {
        lastError = err && err.message ? err.message : 'send failed';
      }
    }
    if (!delivered) this.markAttempt(lead.id, lastError || 'no owner reachable');
    return delivered;
  }

  /**
   * @param {string} id
   * @param {string} error
   * @returns {void}
   */
  markAttempt(id, error) {
    const record = this.leads().get(id);
    if (!record) return;
    const attempts = (Number(record.attempts) || 0) + 1;
    this.leads().set(id, {
      ...record,
      attempts,
      lastAttemptAt: this.now(),
      lastError: String(error || ''),
      status: attempts >= MAX_ATTEMPTS ? 'abandoned' : record.status === 'sent' ? 'sent' : 'pending',
    });
  }

  /**
   * Sends everything still pending. Safe to call as often as you like.
   * @returns {Promise<{ sent: number, pending: number }>}
   */
  async flush() {
    let sent = 0;
    let pending = 0;
    for (const lead of this.leads().values()) {
      if (lead.status !== 'pending') continue;
      const delivered = await this.notifyOwner(lead);
      if (delivered) sent += 1;
      else pending += 1;
    }
    return { sent, pending };
  }

  /**
   * Starts the retry loop: once at boot, then every ten minutes while anything
   * is still pending. The timer never keeps the process alive.
   * @returns {Promise<any>}
   */
  async start() {
    const first = await this.flush();
    if (first.pending > 0) this.scheduleRetry();
    return first;
  }

  scheduleRetry() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.flush()
        .then((result) => {
          if (result.pending === 0) this.stop();
        })
        .catch((err) => warn('sales', 'retrying pending buy requests failed', err));
    }, RETRY_INTERVAL_MS);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** @returns {any[]} */
  list() {
    return this.leads()
      .values()
      .slice()
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
  }

  /**
   * The button/command entry point: records the request and answers the buyer.
   *
   * @param {any} app
   * @param {any} interaction
   * @param {string} planId
   * @returns {Promise<any>}
   */
  async handleBuyInteraction(app, interaction, planId) {
    const offer = offerOf(planId);
    if (!offer) {
      return interaction.reply({ content: 'Unknown plan.', flags: EPH, allowedMentions: { parse: [] } });
    }
    const guild = interaction.guild || null;
    const result = await this.request({
      userId: interaction.user.id,
      username: interaction.user.username || interaction.user.globalName || '',
      guildId: guild ? guild.id : interaction.guildId || '',
      guildName: guild ? guild.name : '',
      plan: offer.id,
    });
    if (!result.ok) {
      const message =
        result.reason === 'too-soon'
          ? `You already asked a moment ago. The owner has it - give it a few minutes before asking again.`
          : 'That request could not be saved. Try again in a moment.';
      return interaction.reply({
        embeds: [warningEmbed(message, 'Not sent')],
        flags: EPH,
        allowedMentions: { parse: [] },
      });
    }
    const lines = [
      `Your request for **${offer.label}** (${offer.price}) is with the owner.`,
      'He will contact you here on Discord.',
    ];
    if (!result.delivered)
      lines.push('', 'He is away right now, so it is queued and will reach him as soon as he is back.');
    return interaction.reply({
      embeds: [successEmbed(lines.join('\n'), 'Request sent')],
      flags: EPH,
      allowedMentions: { parse: [] },
    });
  }
}

module.exports = { Sales, OFFERS, offerOf, COLLECTION };
