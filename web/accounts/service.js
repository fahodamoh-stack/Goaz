'use strict';

// Accounts and plans for the site.
//
// Free: the commands, the customer's own branding, and the welcome and filter
// sections. Pro ($5/month): every section, and the bot's own brand mark is
// removed. The whole bot is also sold once for $45, by contacting the owner.
//
// A plan is never decided by the page: this module answers, and the routes only
// render what it says.

const crypto = require('crypto');
const fs = require('fs');
const { openDatabase } = require('./db');

const DAY_MS = 24 * 60 * 60 * 1000;

// The owner's Discord id, from the bot's own config (licensing.ownerIds), with
// the id the bot already hardcodes as a fallback. No handle is invented: the
// link is the id-based profile URL Discord uses.
const FALLBACK_OWNER_ID = '1093503191951347783';

// The mark a Free account keeps on its pages. Pro removes it.
const BRAND_MARK = 'Powered by Glory · Dev by فهد اسد السجون';

// Which dashboard section needs which paid feature. Sections missing here are
// part of the free customisation.
const SECTION_FEATURE = Object.freeze({
  welcome: 'welcome',
  protection: 'filters',
  autoroles: 'filters',
  general: 'welcome',
  logs: 'logs',
  economy: 'economy',
  levels: 'levels',
  shop: 'shop',
  music: 'music',
  tickets: 'tickets',
  bot: 'whiteLabel',
});

const FREE_FEATURES = Object.freeze(['welcome', 'filters']);

const PLANS = Object.freeze({
  free: Object.freeze({
    id: 'free',
    label: 'Free',
    price: 'Free',
    term: 'no expiry',
    summary: 'The commands, your own branding, the welcome and filter sections.',
    brandingMark: true,
  }),
  pro: Object.freeze({
    id: 'pro',
    label: 'Pro',
    price: '$5 / month',
    term: '30 days, 3 days of grace',
    summary: 'Every section, every module, and the bot brand mark removed.',
    brandingMark: false,
  }),
  owner: Object.freeze({
    id: 'owner',
    label: 'Owner',
    price: '—',
    term: 'no expiry',
    summary: 'Everything, for the bot owner.',
    brandingMark: false,
  }),
});

const ONE_TIME = Object.freeze({
  label: 'The whole bot, fully programmed',
  price: '$45',
  once: true,
  summary: 'Bought once, set up on your server, yours to keep.',
});

// The bot owns the canonical licence key format (src/licensing/keys.js). The
// site reads it when that module is present, and otherwise normalises the same
// way and lets the bot's key records decide: a key is valid because the bot has
// a record for it, never because of how it is spelled.
const KEY_PREFIX = 'GOAZ';

/**
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeLicenceKey(raw) {
  const cleaned = String(raw || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '');
  const body = cleaned.startsWith(KEY_PREFIX) ? cleaned.slice(KEY_PREFIX.length) : cleaned;
  return body.replace(/[IL]/g, '1').replace(/O/g, '0');
}

/**
 * @param {unknown} raw
 * @returns {{ ok: true, key: string, body: string } | { ok: false, reason: 'format' | 'checksum' }}
 */
function parseLicenceKey(raw) {
  try {
    return require('../../src/licensing/keys').parse(raw);
  } catch (_err) {
    const body = normalizeLicenceKey(raw);
    if (!/^[0-9A-Z]{16}$/.test(body)) return { ok: false, reason: 'format' };
    return {
      ok: true,
      key: `${KEY_PREFIX}-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}-${body.slice(12)}`,
      body,
    };
  }
}

/**
 * The stored form of a key. The bot hashes with src/licensing/keys.js when that
 * module is part of the build; without it the same SHA-256 (or HMAC when a
 * pepper is set) is computed here, so the site looks a key up either way.
 * @param {string} key a normalised key
 * @param {string} [pepper]
 * @returns {string}
 */
function hashLicenceKey(key, pepper = '') {
  try {
    return require('../../src/licensing/keys').hashKey(key, pepper);
  } catch (_err) {
    const secret = String(pepper || '');
    return secret
      ? crypto.createHmac('sha256', secret).update(String(key)).digest('hex')
      : crypto.createHash('sha256').update(String(key)).digest('hex');
  }
}

/**
 * @param {string} body twelve characters
 * @returns {string}
 */
function formatLicenceKey(body) {
  const clean = normalizeLicenceKey(body).slice(0, 12);
  try {
    const keys = require('../../src/licensing/keys');
    return keys.format(clean);
  } catch (_err) {
    // Same alphabet and salt as src/licensing/keys.js, so a key made here reads
    // the same once the licensing module is part of the build.
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const digest = crypto.createHash('sha256').update(`goaz-licence-v1:${clean}`).digest();
    let check = '';
    for (let i = 0; i < 4; i += 1) check += alphabet[digest[i] % alphabet.length];
    return `${KEY_PREFIX}-${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 12)}-${check}`;
  }
}

/**
 * @param {unknown} id
 * @returns {string}
 */
function sectionFeature(section) {
  const key = String(section || '');
  return Object.prototype.hasOwnProperty.call(SECTION_FEATURE, key) ? SECTION_FEATURE[key] : 'whiteLabel';
}

class Accounts {
  /**
   * @param {{ dbPath: string, botStorePath?: string, configFile?: string, now?: () => number }} options
   */
  constructor(options = {}) {
    if (!options.dbPath) throw new Error('accounts database path is required');
    this.dbPath = options.dbPath;
    this.botStorePath = options.botStorePath || null;
    this.configFile = options.configFile || null;
    this.clock = typeof options.now === 'function' ? options.now : () => Date.now();
    this.db = openDatabase(this.dbPath);
  }

  now() {
    return this.clock();
  }

  /** @returns {string} */
  pepper() {
    if (this.configFile) {
      try {
        const config = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
        const value = config.licensing && config.licensing.pepper;
        if (value) return String(value);
      } catch (_err) {
        // an unreadable config only means no pepper
      }
    }
    return String(process.env.GLORY_LICENSE_PEPPER || '');
  }

  close() {
    try {
      this.db.close();
    } catch (_err) {
      // already closed
    }
  }

  /**
   * @param {string} discordId
   * @param {string} [username]
   * @returns {any}
   */
  upsertAccount(discordId, username = '') {
    const id = String(discordId || '').trim();
    if (!/^\d{5,25}$/.test(id)) throw new Error('a Discord id is required');
    const now = this.now();
    const existing = this.accountByDiscordId(id);
    if (existing) {
      this.db
        .prepare('UPDATE accounts SET username = ?, updated_at = ? WHERE id = ?')
        .run(String(username || existing.username || ''), now, existing.id);
      return this.accountByDiscordId(id);
    }
    this.db
      .prepare('INSERT INTO accounts (discord_id, username, plan, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, String(username || ''), 'free', now, now);
    this.log(null, 'account.created', id);
    return this.accountByDiscordId(id);
  }

  /**
   * @param {string} discordId
   * @returns {any | null}
   */
  accountByDiscordId(discordId) {
    const row = this.db.prepare('SELECT * FROM accounts WHERE discord_id = ?').get(String(discordId || ''));
    return row || null;
  }

  /**
   * @param {number} accountId
   * @returns {any | null}
   */
  accountById(accountId) {
    return this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(Number(accountId)) || null;
  }

  /**
   * @param {string} discordId
   * @param {string} guildId
   * @returns {any | null}
   */
  linkGuild(discordId, guildId) {
    const account = this.accountByDiscordId(discordId);
    if (!account) return null;
    const guild = String(guildId || '').trim();
    if (!/^\d{5,25}$/.test(guild)) throw new Error('a server id is required');
    this.db.prepare('UPDATE accounts SET guild_id = ?, updated_at = ? WHERE id = ?').run(guild, this.now(), account.id);
    this.log(account.id, 'account.guild', guild);
    return this.accountById(account.id);
  }

  /** @returns {string[]} */
  ownerIds() {
    let configured = [];
    if (this.configFile) {
      try {
        const config = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
        if (Array.isArray(config.superusers)) configured = config.superusers.map(String);
        if (config.licensing && Array.isArray(config.licensing.ownerIds)) {
          configured = configured.concat(config.licensing.ownerIds.map(String));
        }
      } catch (_err) {
        // a missing or unreadable config only means no owner ids from it
      }
    }
    const ids = [...new Set([...configured, FALLBACK_OWNER_ID].filter(Boolean))];
    return ids;
  }

  /** @returns {string} */
  ownerProfileUrl() {
    return `https://discord.com/users/${this.ownerIds()[0]}`;
  }

  /**
   * The plan an account is on right now, after expiry.
   * @param {any} account
   * @returns {{ id: string, label: string, price: string, term: string, summary: string, brandingMark: boolean, expiresAt: number | null, expired: boolean }}
   */
  planFor(account) {
    if (!account) return { ...PLANS.free, expiresAt: null, expired: false };
    if (this.ownerIds().includes(String(account.discord_id))) {
      return { ...PLANS.owner, expiresAt: null, expired: false };
    }
    const expiresAt = Number(account.plan_expires_at) || null;
    const expired = Boolean(expiresAt && this.now() >= expiresAt);
    if (account.plan === 'pro' && !expired) {
      return { ...PLANS.pro, expiresAt, expired: false };
    }
    if (account.plan === 'pro' && expired) {
      return { ...PLANS.free, expiresAt, expired: true };
    }
    return { ...PLANS.free, expiresAt: null, expired: false };
  }

  /**
   * @param {any} account
   * @param {string} section dashboard section id
   * @returns {boolean}
   */
  canEdit(account, section) {
    const plan = this.planFor(account);
    if (plan.id === 'owner' || plan.id === 'pro') return true;
    const feature = sectionFeature(section);
    return FREE_FEATURES.includes(feature);
  }

  /**
   * @param {any} account
   * @returns {string | null}
   */
  brandMark(account) {
    const plan = this.planFor(account);
    return plan.brandingMark ? BRAND_MARK : null;
  }

  /**
   * Reads the bot's licence keys without writing anything. The bot stays the
   * only writer of its own database.
   * @param {string} rawKey
   * @returns {{ ok: boolean, reason?: string, record?: any }}
   */
  checkLicenceKey(rawKey) {
    const parsed = parseLicenceKey(rawKey);
    if (!parsed.ok) return { ok: false, reason: parsed.reason === 'checksum' ? 'bad-checksum' : 'bad-format' };
    if (!this.botStorePath) return { ok: false, reason: 'no-bot-database' };
    let data;
    try {
      data = JSON.parse(fs.readFileSync(this.botStorePath, 'utf8'));
    } catch (_err) {
      return { ok: false, reason: 'no-bot-database' };
    }
    // The bot stores hashes, so the lookup is by hash and never by key text.
    const hash = hashLicenceKey(parsed.key, this.pepper());
    const record = data && data.licenseKeys ? data.licenseKeys[hash] : null;
    if (!record) return { ok: false, reason: 'unknown-key' };
    if (record.revoked) return { ok: false, reason: 'revoked' };
    return { ok: true, record: { ...record, key: parsed.key, hash } };
  }

  /**
   * Accepts a key on the site: verifies it against the bot's keys, puts the
   * account on Pro straight away, and queues the activation the bot applies.
   *
   * @param {string} discordId
   * @param {string} rawKey
   * @returns {any}
   */
  activateLicence(discordId, rawKey) {
    const account = this.accountByDiscordId(discordId);
    if (!account) return { ok: false, reason: 'no-account' };
    const checked = this.checkLicenceKey(rawKey);
    if (!checked.ok) return { ok: false, reason: checked.reason };

    const record = checked.record;
    const plan = String(record.plan || '');
    if (plan !== 'pro') return { ok: false, reason: 'bad-plan' };

    const now = this.now();
    const termDays = Number(record.termDays) || 30;
    const expiresAt = now + termDays * DAY_MS;
    this.db
      .prepare("UPDATE accounts SET plan = 'pro', licence_key = ?, plan_expires_at = ?, updated_at = ? WHERE id = ?")
      // Only the key's public id is kept; the key text is never stored.
      .run(`${record.prefix || ''}…${record.id || ''}`, expiresAt, now, account.id);
    this.db
      .prepare(
        `INSERT INTO licence_activations (account_id, discord_id, guild_id, licence_key, status, requested_at)
         VALUES (?, ?, ?, ?, 'pending', ?)`,
      )
      .run(account.id, account.discord_id, account.guild_id, `${record.prefix || ''}…${record.id || ''}`, now);
    this.log(account.id, 'licence.activate', record.prefix || '');
    return { ok: true, keyId: record.id || null, plan: 'pro', expiresAt };
  }

  /**
   * The activations the bot has not applied yet.
   * @returns {any[]}
   */
  pendingActivations() {
    return this.db
      .prepare("SELECT * FROM licence_activations WHERE status = 'pending' ORDER BY requested_at ASC")
      .all();
  }

  /**
   * @param {number} id
   * @param {'applied' | 'failed'} status
   * @param {string} [reason]
   * @returns {boolean}
   */
  markActivation(id, status, reason = '') {
    const row = this.db.prepare('SELECT * FROM licence_activations WHERE id = ?').get(Number(id));
    if (!row) return false;
    this.db
      .prepare('UPDATE licence_activations SET status = ?, reason = ?, applied_at = ? WHERE id = ?')
      .run(status, String(reason || ''), this.now(), Number(id));
    return true;
  }

  /**
   * @param {number | null} accountId
   * @param {string} kind
   * @param {string} detail
   * @returns {void}
   */
  log(accountId, kind, detail) {
    this.db
      .prepare('INSERT INTO account_events (account_id, kind, detail, at) VALUES (?, ?, ?, ?)')
      .run(accountId === null ? null : Number(accountId), String(kind), String(detail || ''), this.now());
  }

  /**
   * Everything a page needs to describe the offer.
   * @returns {any}
   */
  pricing() {
    return {
      plans: [PLANS.free, PLANS.pro],
      oneTime: ONE_TIME,
      owner: { profileUrl: this.ownerProfileUrl(), id: this.ownerIds()[0] },
      brandMark: BRAND_MARK,
    };
  }
}

module.exports = {
  Accounts,
  parseLicenceKey,
  formatLicenceKey,
  hashLicenceKey,
  normalizeLicenceKey,
  PLANS,
  ONE_TIME,
  BRAND_MARK,
  FREE_FEATURES,
  SECTION_FEATURE,
  sectionFeature,
  DAY_MS,
};
