'use strict';

// Plans, licence keys, activation and the answer to "may this server use that
// feature". The rules:
//
//   * one licence record per server, one key per server (a Pro key may sit on
//     up to three servers; every other plan on one),
//   * keys are 64 characters and are stored as hashes, never as the key text,
//   * a key is bound to the first server that activates it and stays bound
//     until it is deactivated there, so it cannot be passed around,
//   * after the paid term the server keeps the plan for the plan's grace days
//     and then falls back to Free - the bot keeps running and nothing is lost,
//   * the bot owner's own server, and a build with licensing turned off, get
//     the owner plan: every feature, no expiry, no key.
//
// Everything is stored in the bot's own database (licenseKeys, licenseGuilds),
// so a restart never changes who paid for what.

const plans = require('./plans');
const keys = require('./keys');
const payments = require('./payments');
const { warn } = require('../utils/errors');

const DAY_MS = plans.DAY_MS;
const KEY_COLLECTION = 'licenseKeys';
const GUILD_COLLECTION = 'licenseGuilds';
const MAX_GENERATE = 25;
const MAX_EXTEND_DAYS = 3650;

// Trusted people who may use the owner licence tools even when they are not the
// server owner. config.json -> licensing.ownerIds extends this.
const DEFAULT_OWNER_IDS = Object.freeze(['1093503191951347783', '1551340851047702528']);

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function toPositiveInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.trunc(n);
}

class Licensing {
  /**
   * @param {any} app
   * @param {{ now?: () => number }} [options]
   */
  constructor(app, options = {}) {
    this.app = app || {};
    this.store = this.app.store;
    this.config = this.app.config || {};
    this.clock = typeof options.now === 'function' ? options.now : () => Date.now();
    this.catalog = plans.buildCatalog(this.settings);
    // An optional secret mixed into every key hash, so a copy of the database on
    // its own does not let anybody check guesses offline.
    this.pepper = String(this.settings.pepper || process.env.GLORY_LICENSE_PEPPER || '');
  }

  get settings() {
    const block = this.config.licensing;
    return block && typeof block === 'object' ? block : {};
  }

  get enabled() {
    return this.settings.enabled !== false;
  }

  /** @returns {string[]} */
  get ownerIds() {
    const configured = Array.isArray(this.settings.ownerIds) ? this.settings.ownerIds.map(String) : [];
    const all = [...DEFAULT_OWNER_IDS, ...configured];
    return [...new Set(all.filter(Boolean))];
  }

  /** Servers granted Pro without a key (config.json -> licensing.proGuildIds). */
  get proGuildIds() {
    return Array.isArray(this.settings.proGuildIds) ? this.settings.proGuildIds.map(String) : [];
  }

  /** @returns {string[]} */
  get homeGuildIds() {
    return Array.isArray(this.settings.homeGuildIds) ? this.settings.homeGuildIds.map(String) : [];
  }

  /** @returns {number} */
  now() {
    return this.clock();
  }

  keys() {
    return this.store.collection(KEY_COLLECTION);
  }

  guilds() {
    return this.store.collection(GUILD_COLLECTION);
  }

  /**
   * @param {unknown} id
   * @returns {any}
   */
  planInfo(id) {
    const key = String(id || '');
    return this.catalog.plans[key] || this.catalog.plans.free;
  }

  /**
   * @param {unknown} id
   * @returns {any | null}
   */
  featureInfo(id) {
    const key = String(id || '');
    return Object.prototype.hasOwnProperty.call(this.catalog.features, key) ? this.catalog.features[key] : null;
  }

  /**
   * @param {unknown} planId
   * @param {unknown} featureKey
   * @returns {boolean}
   */
  planHasFeature(planId, featureKey) {
    const plan = this.planInfo(planId);
    if (plan.all) return true;
    const feature = this.featureInfo(featureKey);
    if (!feature) return false;
    const tier = this.planInfo(feature.tier);
    return tier.rank <= plan.rank;
  }

  /**
   * @param {unknown} planId
   * @returns {any[]}
   */
  featuresFor(planId) {
    return Object.values(this.catalog.features).filter((f) => this.planHasFeature(planId, f.key));
  }

  /**
   * @param {unknown} planId
   * @returns {any[]}
   */
  lockedFor(planId) {
    return Object.values(this.catalog.features).filter((f) => !this.planHasFeature(planId, f.key));
  }

  /**
   * The owner's own server: named in config, or owned by a trusted owner id.
   * @param {any} guild
   * @returns {boolean}
   */
  isHomeGuild(guild) {
    if (!guild) return false;
    const id = String(guild.id || '');
    if (id && this.homeGuildIds.includes(id)) return true;
    const ownerId = String(guild.ownerId || '');
    return Boolean(ownerId) && this.ownerIds.includes(ownerId);
  }

  /**
   * What a server's plan is right now.
   *
   * status: owner | disabled | active | grace | expired | revoked | orphaned | free
   *
   * @param {unknown} guildId
   * @param {{ guild?: any }} [options]
   * @returns {any}
   */
  resolve(guildId, options = {}) {
    const id = String(guildId || '');
    const free = {
      guildId: id,
      plan: 'free',
      planLabel: this.planInfo('free').label,
      status: 'free',
      valid: false,
      key: null,
      activatedAt: null,
      expiresAt: null,
      graceEndsAt: null,
      graceDays: 0,
      daysLeft: 0,
      reason: 'no-licence',
    };

    if (!this.enabled) {
      return {
        ...free,
        plan: 'owner',
        planLabel: this.planInfo('owner').label,
        status: 'disabled',
        valid: true,
        reason: 'disabled',
      };
    }
    if (this.isHomeGuild(options.guild)) {
      return {
        ...free,
        plan: 'owner',
        planLabel: this.planInfo('owner').label,
        status: 'owner',
        valid: true,
        reason: 'home-guild',
      };
    }
    if (!id) return { ...free, reason: 'no-guild' };

    if (this.proGuildIds.includes(id)) {
      const plan = this.planInfo('pro');
      return {
        ...free,
        plan: 'pro',
        planLabel: plan.label,
        status: 'granted',
        valid: true,
        reason: 'granted-pro',
      };
    }

    const record = this.guilds().get(id);
    if (!record || !record.keyHash) return free;

    const keyRecord = this.keys().get(record.keyHash);
    if (!keyRecord) {
      return {
        ...free,
        status: 'orphaned',
        reason: 'key-missing',
        keyId: record.keyId || null,
        prefix: record.prefix || null,
      };
    }

    const plan = this.planInfo(keyRecord.plan);
    const base = {
      ...free,
      plan: plan.id,
      planLabel: plan.label,
      keyId: keyRecord.id,
      prefix: keyRecord.prefix,
    };

    if (keyRecord.revoked) return { ...base, status: 'revoked', reason: 'revoked' };

    const now = this.now();
    const expiresAt = Number(record.expiresAt) || 0;
    const graceDays = toPositiveInt(record.graceDays) ?? plan.graceDays;
    const graceEndsAt = expiresAt + graceDays * DAY_MS;
    const activatedAt = Number(record.activatedAt) || null;

    if (now < expiresAt) {
      return {
        ...base,
        status: 'active',
        valid: true,
        reason: 'paid',
        activatedAt,
        expiresAt,
        graceEndsAt,
        graceDays,
        daysLeft: Math.max(0, Math.ceil((expiresAt - now) / DAY_MS)),
      };
    }
    if (now < graceEndsAt) {
      return {
        ...base,
        status: 'grace',
        valid: true,
        reason: 'in-grace',
        activatedAt,
        expiresAt,
        graceEndsAt,
        graceDays,
        daysLeft: 0,
      };
    }
    return {
      ...base,
      status: 'expired',
      valid: false,
      reason: 'expired',
      activatedAt,
      expiresAt,
      graceEndsAt,
      graceDays,
      daysLeft: 0,
    };
  }

  /**
   * May this server use this feature? Gates call this through
   * src/licensing/gate.js and never look at plans themselves.
   *
   * @param {unknown} guildId
   * @param {string} featureKey
   * @param {{ guild?: any }} [options]
   * @returns {any}
   */
  check(guildId, featureKey, options = {}) {
    const state = this.resolve(guildId, options);
    const feature = this.featureInfo(featureKey);
    if (!feature) {
      // A typo in a gate must not lock a command; say so in the log instead.
      warn('licensing', `unknown feature "${featureKey}" - allowing it`);
      return { allowed: true, feature: null, state, requiredPlan: null, reason: 'unknown-feature' };
    }
    // A server without a live licence still gets everything the Free plan
    // includes, so a free feature is never blocked by the licence state.
    const effectivePlan = state.valid ? state.plan : 'free';
    const allowed = this.planHasFeature(effectivePlan, feature.key);
    return {
      allowed,
      feature,
      state,
      effectivePlan,
      requiredPlan: this.planInfo(feature.tier),
      reason: allowed ? 'allowed' : state.status,
    };
  }

  /**
   * The bot owner only: the ids in config (licensing.ownerIds) plus the built-in
   * ones. Being the owner of the Discord server the bot happens to sit in is
   * NOT this - on a customer's copy that person is the customer, and the owner
   * tools (generate/revoke/list/servers/extend) must never be theirs.
   *
   * @param {any} member
   * @returns {boolean}
   */
  isBotOwner(member) {
    return Boolean(member && this.ownerIds.includes(String(member.id || '')));
  }

  /**
   * The server owner, or a bot owner. Used for activate/deactivate only.
   * @param {any} member
   * @returns {boolean}
   */
  isOwnerMember(member) {
    if (!member) return false;
    if (this.ownerIds.includes(String(member.id || ''))) return true;
    const guild = member.guild;
    return Boolean(guild && member.id && String(guild.ownerId) === String(member.id));
  }

  /**
   * Creates keys. Paid plans only: Free needs no key, and the owner plan is
   * never handed out as a key.
   *
   * @param {{ plan?: string, termDays?: number, graceDays?: number, count?: number, note?: string, actorId?: string }} options
   * @returns {any}
   */
  generate(options = {}) {
    const plan = this.planInfo(options.plan);
    if (!plans.isPlanId(options.plan) || plan.id === 'free' || plan.id === 'owner') {
      return { ok: false, reason: 'bad-plan' };
    }
    const count = Math.min(Math.max(1, toPositiveInt(options.count) || 1), MAX_GENERATE);
    const termDays = toPositiveInt(options.termDays) || plan.termDays;
    const graceDays = toPositiveInt(options.graceDays);
    const created = [];
    for (let n = 0; n < count; n += 1) {
      let made = keys.generate();
      let hash = keys.hashKey(made.key, this.pepper);
      while (this.keys().has(hash)) {
        made = keys.generate();
        hash = keys.hashKey(made.key, this.pepper);
      }
      const record = {
        id: hash.slice(0, 10),
        hash,
        prefix: made.prefix,
        plan: plan.id,
        termDays,
        graceDays: graceDays === null ? plan.graceDays : graceDays,
        note: String(options.note || ''),
        createdAt: this.now(),
        createdBy: String(options.actorId || ''),
        revoked: false,
        activations: [],
        released: [],
      };
      this.keys().set(hash, record);
      // The key text leaves this function once and is never written down.
      created.push({ ...record, key: made.key });
    }
    return {
      ok: true,
      keys: created,
      plan: plan.id,
      planLabel: plan.label,
      termDays,
      graceDays: graceDays === null ? plan.graceDays : graceDays,
    };
  }

  /**
   * Puts a key on a server.
   *
   * @param {unknown} rawKey
   * @param {{ guildId?: string, guild?: any, actorId?: string }} options
   * @returns {any}
   */
  activate(rawKey, options = {}) {
    const guildId = String(options.guildId || (options.guild && options.guild.id) || '');
    if (!guildId) return { ok: false, reason: 'no-guild' };
    if (!this.enabled) return { ok: false, reason: 'disabled' };

    const parsed = keys.parse(rawKey);
    if (!parsed.ok) return { ok: false, reason: parsed.reason === 'checksum' ? 'bad-checksum' : 'bad-format' };
    const hash = keys.hashKey(parsed.key, this.pepper);

    const keyRecord = this.keys().get(hash);
    if (!keyRecord) return { ok: false, reason: 'unknown-key' };
    if (keyRecord.revoked) return { ok: false, reason: 'revoked' };

    const plan = this.planInfo(keyRecord.plan);
    const existing = this.guilds().get(guildId);
    if (existing && existing.keyHash === hash) {
      return {
        ok: true,
        already: true,
        plan: plan.id,
        planLabel: plan.label,
        licence: existing,
        state: this.resolve(guildId, options),
      };
    }

    const activations = Array.isArray(keyRecord.activations) ? keyRecord.activations : [];
    const onThisServer = activations.some((a) => a && String(a.guildId) === guildId);
    const elsewhere = activations.filter((a) => a && String(a.guildId) !== guildId);
    const maxServers = toPositiveInt(plan.maxServers) || 0;
    if (!onThisServer && maxServers > 0 && elsewhere.length >= maxServers) {
      return {
        ok: false,
        reason: 'in-use-elsewhere',
        plan: plan.id,
        planLabel: plan.label,
        guildIds: elsewhere.map((a) => String(a.guildId)),
        maxServers,
      };
    }

    const now = this.now();
    const termDays = toPositiveInt(keyRecord.termDays) || plan.termDays;
    const graceDays = toPositiveInt(keyRecord.graceDays) ?? plan.graceDays;
    const licence = {
      guildId,
      keyHash: hash,
      keyId: keyRecord.id,
      prefix: keyRecord.prefix,
      plan: plan.id,
      termDays,
      graceDays,
      activatedAt: now,
      activatedBy: String(options.actorId || ''),
      expiresAt: now + termDays * DAY_MS,
      extendedDays: 0,
    };
    this.guilds().set(guildId, licence);

    const nextActivations = onThisServer
      ? activations
      : [...activations, { guildId, at: now, by: licence.activatedBy }];
    this.keys().set(hash, { ...keyRecord, activations: nextActivations });

    return {
      ok: true,
      plan: plan.id,
      planLabel: plan.label,
      licence,
      replaced: existing ? { keyId: existing.keyId, plan: existing.plan } : null,
      state: this.resolve(guildId, options),
    };
  }

  /**
   * Releases the key from a server so it can be used somewhere else.
   *
   * @param {unknown} guildId
   * @param {{ actorId?: string }} [options]
   * @returns {any}
   */
  deactivate(guildId, options = {}) {
    const id = String(guildId || '');
    const record = this.guilds().get(id);
    if (!record) return { ok: false, reason: 'no-licence' };

    this.guilds().delete(id);
    const keyRecord = record.keyHash ? this.keys().get(record.keyHash) : null;
    if (keyRecord) {
      const activations = (Array.isArray(keyRecord.activations) ? keyRecord.activations : []).filter(
        (a) => a && String(a.guildId) !== id,
      );
      const released = [
        ...(Array.isArray(keyRecord.released) ? keyRecord.released : []),
        { guildId: id, at: this.now(), by: String(options.actorId || ''), plan: record.plan },
      ];
      this.keys().set(record.keyHash, { ...keyRecord, activations, released });
    }
    return {
      ok: true,
      keyId: record.keyId,
      prefix: record.prefix,
      plan: record.plan,
      planLabel: this.planInfo(record.plan).label,
    };
  }

  /**
   * @param {unknown} rawKey
   * @param {{ actorId?: string, reason?: string }} [options]
   * @returns {any}
   */
  revoke(rawKey, options = {}) {
    const parsed = keys.parse(rawKey);
    if (!parsed.ok) return { ok: false, reason: parsed.reason === 'checksum' ? 'bad-checksum' : 'bad-format' };
    const hash = keys.hashKey(parsed.key, this.pepper);
    const keyRecord = this.keys().get(hash);
    if (!keyRecord) return { ok: false, reason: 'unknown-key' };
    if (keyRecord.revoked) return { ok: false, reason: 'already-revoked' };

    const activations = Array.isArray(keyRecord.activations) ? keyRecord.activations : [];
    const affected = [];
    for (const activation of activations) {
      const gid = String((activation && activation.guildId) || '');
      if (!gid) continue;
      const record = this.guilds().get(gid);
      if (record && record.keyHash === hash) {
        this.guilds().delete(gid);
        affected.push(gid);
      }
    }
    this.keys().set(hash, {
      ...keyRecord,
      revoked: true,
      revokedAt: this.now(),
      revokedBy: String(options.actorId || ''),
      revokeReason: String(options.reason || ''),
    });
    return {
      ok: true,
      keyId: keyRecord.id,
      prefix: keyRecord.prefix,
      plan: keyRecord.plan,
      planLabel: this.planInfo(keyRecord.plan).label,
      affected,
    };
  }

  /**
   * Adds days to a key (every server on it) or to one server's licence.
   * An expired licence restarts from today, so an extension always gives the
   * customer the days they paid for.
   *
   * @param {{ key?: string, guildId?: string, days?: number, actorId?: string }} options
   * @returns {any}
   */
  extend(options = {}) {
    const days = toPositiveInt(options.days);
    if (!days) return { ok: false, reason: 'bad-days' };
    if (days > MAX_EXTEND_DAYS) return { ok: false, reason: 'too-many-days' };
    if (!options.key && !options.guildId) return { ok: false, reason: 'no-target' };

    const now = this.now();
    const extendRecord = (guildId, record, actorId) => {
      const base = Math.max(now, Number(record.expiresAt) || 0);
      const expiresAt = base + days * DAY_MS;
      const next = {
        ...record,
        expiresAt,
        extendedDays: (toPositiveInt(record.extendedDays) || 0) + days,
        lastExtendedAt: now,
        lastExtendedBy: String(actorId || ''),
      };
      this.guilds().set(guildId, next);
      return next;
    };

    if (options.key) {
      const parsed = keys.parse(options.key);
      if (!parsed.ok) return { ok: false, reason: parsed.reason === 'checksum' ? 'bad-checksum' : 'bad-format' };
      const hash = keys.hashKey(parsed.key, this.pepper);
      const keyRecord = this.keys().get(hash);
      if (!keyRecord) return { ok: false, reason: 'unknown-key' };
      const activations = Array.isArray(keyRecord.activations) ? keyRecord.activations : [];
      if (!activations.length) {
        // Never activated: lengthen the term every future activation gets.
        const termDays = (toPositiveInt(keyRecord.termDays) || 0) + days;
        this.keys().set(hash, { ...keyRecord, termDays });
        return {
          ok: true,
          keyId: keyRecord.id,
          extended: 0,
          termDays,
          plan: keyRecord.plan,
          planLabel: this.planInfo(keyRecord.plan).label,
        };
      }
      const results = [];
      for (const activation of activations) {
        const gid = String((activation && activation.guildId) || '');
        if (!gid) continue;
        const record = this.guilds().get(gid);
        if (!record || record.keyHash !== hash) continue;
        const next = extendRecord(gid, record, options.actorId);
        results.push({ guildId: gid, expiresAt: next.expiresAt });
      }
      return {
        ok: true,
        keyId: keyRecord.id,
        extended: results.length,
        results,
        plan: keyRecord.plan,
        planLabel: this.planInfo(keyRecord.plan).label,
      };
    }

    const guildId = String(options.guildId);
    const record = this.guilds().get(guildId);
    if (!record) return { ok: false, reason: 'no-licence' };
    const next = extendRecord(guildId, record, options.actorId);
    return {
      ok: true,
      keyId: record.keyId,
      extended: 1,
      results: [{ guildId, expiresAt: next.expiresAt }],
      plan: record.plan,
      planLabel: this.planInfo(record.plan).label,
    };
  }

  /** @returns {any[]} */
  listKeys() {
    return this.keys()
      .values()
      .map((record) => {
        const plan = this.planInfo(record.plan);
        const activations = Array.isArray(record.activations) ? record.activations : [];
        return {
          id: record.id,
          prefix: record.prefix,
          plan: plan.id,
          planLabel: plan.label,
          revoked: Boolean(record.revoked),
          createdAt: Number(record.createdAt) || null,
          note: record.note || '',
          termDays: toPositiveInt(record.termDays) || 0,
          graceDays: toPositiveInt(record.graceDays) || 0,
          activations: activations.map((a) => ({
            guildId: String((a && a.guildId) || ''),
            at: Number(a && a.at) || null,
          })),
          servers: activations.length,
        };
      })
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  /** @returns {any[]} */
  listServers() {
    return this.guilds()
      .values()
      .map((record) => {
        const state = this.resolve(record.guildId);
        return {
          guildId: String(record.guildId),
          plan: state.plan,
          planLabel: state.planLabel,
          status: state.status,
          valid: state.valid,
          keyId: record.keyId || null,
          prefix: record.prefix || null,
          expiresAt: state.expiresAt,
          graceEndsAt: state.graceEndsAt,
          daysLeft: state.daysLeft,
        };
      })
      .sort((a, b) => (a.expiresAt || 0) - (b.expiresAt || 0));
  }

  /**
   * @param {unknown} planId
   * @returns {any}
   */
  describePlan(planId) {
    const plan = this.planInfo(planId);
    return { ...plan, features: this.featuresFor(plan.id), locked: this.lockedFor(plan.id) };
  }

  /**
   * Payment seam: starts a checkout with the registered provider, if any.
   * Nothing is charged and no key exists until applyPurchase() verifies the
   * provider's event.
   *
   * @param {{ plan?: string, guildId?: string, actorId?: string, providerId?: string }} options
   * @returns {Promise<any>}
   */
  async beginPurchase(options = {}) {
    const plan = this.planInfo(options.plan);
    if (!plans.isPlanId(options.plan) || plan.id === 'free' || plan.id === 'owner') {
      return { ok: false, reason: 'bad-plan' };
    }
    const providerId = options.providerId || (this.settings.payments && this.settings.payments.provider) || null;
    const provider = payments.getProvider(providerId);
    if (!provider) return { ok: false, reason: 'no-provider', seam: 'src/licensing/payments.js' };

    try {
      const checkout = await provider.createCheckout({
        plan: plan.id,
        planLabel: plan.label,
        priceLabel: plan.priceLabel || '',
        termDays: plan.termDays,
        guildId: String(options.guildId || ''),
        actorId: String(options.actorId || ''),
      });
      if (!checkout || !checkout.url) return { ok: false, reason: 'provider-failed' };
      return { ok: true, url: checkout.url, reference: checkout.reference || null, provider: provider.id };
    } catch (err) {
      warn('licensing', 'checkout failed', err);
      return { ok: false, reason: 'provider-error' };
    }
  }

  /**
   * Payment seam: turns a verified provider event into a key on the server.
   *
   * @param {{ providerId?: string, headers?: any, rawBody?: any, payload?: any }} [input]
   * @returns {Promise<any>}
   */
  async applyPurchase(input = {}) {
    const provider = payments.getProvider(input.providerId);
    if (!provider) return { ok: false, reason: 'no-provider' };
    let verified;
    try {
      verified = await provider.verifyEvent({ headers: input.headers, rawBody: input.rawBody, payload: input.payload });
    } catch (err) {
      warn('licensing', 'payment event verification failed', err);
      return { ok: false, reason: 'verify-failed' };
    }
    if (!verified || verified.ok === false) return { ok: false, reason: 'unverified' };
    const event = verified.event || verified;
    if (!event || event.type !== 'purchase.completed') return { ok: false, reason: 'ignored-event' };

    const guildId = String(event.guildId || '');
    if (!guildId) return { ok: false, reason: 'no-guild' };
    const generated = this.generate({
      plan: event.plan,
      termDays: event.termDays,
      note: event.reference ? `paid: ${event.reference}` : `paid via ${provider.id}`,
      actorId: `payment:${provider.id}`,
    });
    if (!generated.ok) return { ok: false, reason: generated.reason };
    const key = generated.keys[0].key;
    const activation = this.activate(key, { guildId, actorId: `payment:${provider.id}` });
    return { ok: Boolean(activation.ok), key, plan: generated.plan, guildId, activation };
  }
}

module.exports = { Licensing, DAY_MS, KEY_COLLECTION, GUILD_COLLECTION, DEFAULT_OWNER_IDS };
