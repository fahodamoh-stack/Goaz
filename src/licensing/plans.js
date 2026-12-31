'use strict';

// The single source of truth for what the bot sells: the plans, their term and
// grace defaults, and the list of features that are paid. Every gate in the bot
// asks this catalogue (through src/licensing/gate.js) instead of deciding for
// itself, so moving a feature between tiers is one edit here - or one edit in
// config.json -> licensing.featurePlans, which overrides the tier without
// touching code.

const DAY_MS = 24 * 60 * 60 * 1000;

const PLAN_IDS = Object.freeze(['free', 'pro', 'owner']);

// `all: true` means every feature, including ones added later. It is only used
// for the bot owner's own server and for a build with licensing turned off.
const PLANS = Object.freeze({
  free: Object.freeze({
    id: 'free',
    label: 'Free',
    rank: 0,
    all: false,
    termDays: 0,
    graceDays: 0,
    maxServers: 0,
    summary: 'The commands, your own branding, and the welcome and filter modules.',
  }),
  pro: Object.freeze({
    id: 'pro',
    label: 'Pro',
    rank: 1,
    all: false,
    termDays: 30,
    graceDays: 3,
    maxServers: 3,
    summary: 'Every module, server backups and 24/7 voice, and the bot branding removed.',
  }),
  owner: Object.freeze({
    id: 'owner',
    label: 'Owner',
    rank: 99,
    all: true,
    termDays: 0,
    graceDays: 0,
    maxServers: 0,
    summary: "Every feature, no expiry. The bot owner's own server, and a build with licensing off.",
  }),
});

// Each feature names the cheapest plan that includes it. Gates never compare
// plans themselves: they pass a feature key to requireFeature().
//
// `group` only decides how the list is laid out in /license plans:
//   module  - a system the customer can switch on or off (see src/branding/modules.js)
//   extra   - a capability that is not a module
const FEATURES = Object.freeze({
  welcome: Object.freeze({
    key: 'welcome',
    label: 'Welcome',
    tier: 'free',
    group: 'module',
    summary: 'Welcome cards, goodbyes and the welcome channel.',
  }),
  filters: Object.freeze({
    key: 'filters',
    label: 'Filters',
    tier: 'free',
    group: 'module',
    summary: 'Bad words, auto emoji and the automatic replies.',
  }),
  moderation: Object.freeze({
    key: 'moderation',
    label: 'Moderation',
    tier: 'free',
    group: 'module',
    summary: 'Ban, kick, timeout, warnings and the moderation log.',
  }),
  levels: Object.freeze({
    key: 'levels',
    label: 'Levels',
    tier: 'pro',
    group: 'module',
    summary: 'XP, level roles and the rank card.',
  }),
  economy: Object.freeze({
    key: 'economy',
    label: 'Economy',
    tier: 'pro',
    group: 'module',
    summary: 'Coins, daily rewards, work shifts and transfers.',
  }),
  shop: Object.freeze({
    key: 'shop',
    label: 'Shop',
    tier: 'pro',
    group: 'module',
    summary: 'The role shop and its panel.',
  }),
  tickets: Object.freeze({
    key: 'tickets',
    label: 'Tickets',
    tier: 'pro',
    group: 'module',
    summary: 'The ticket panel, staff applications and transcripts.',
  }),
  music: Object.freeze({
    key: 'music',
    label: 'Music',
    tier: 'pro',
    group: 'module',
    summary: 'The music player, queue and playlists.',
  }),
  games: Object.freeze({
    key: 'games',
    label: 'Games',
    tier: 'pro',
    group: 'module',
    summary: 'The mini-game suite (/games) and its panel.',
  }),
  logs: Object.freeze({
    key: 'logs',
    label: 'Logs',
    tier: 'pro',
    group: 'module',
    summary: 'The split log rooms and their per-category switches.',
  }),
  protection: Object.freeze({
    key: 'protection',
    label: 'Protection',
    tier: 'pro',
    group: 'module',
    summary: 'Anti-nuke, anti-raid and the owner protection.',
  }),
  tempvoice: Object.freeze({
    key: 'tempvoice',
    label: 'Temp voice',
    tier: 'pro',
    group: 'module',
    summary: 'Temporary voice channels and their control panel.',
  }),
  backups: Object.freeze({
    key: 'backups',
    label: 'Server backups',
    tier: 'pro',
    group: 'extra',
    summary: '/rec snapshots and the restore of roles and channels.',
  }),
  voice247: Object.freeze({
    key: 'voice247',
    label: '24/7 voice',
    tier: 'pro',
    group: 'extra',
    summary: 'Keep the bot in a voice channel around the clock (/vc).',
  }),
  whiteLabel: Object.freeze({
    key: 'whiteLabel',
    label: 'No bot branding',
    tier: 'pro',
    group: 'extra',
    summary: "Removes the bot's own name and footer from its messages and the dashboard.",
  }),
});

/**
 * @param {unknown} id
 * @returns {boolean}
 */
function isPlanId(id) {
  return PLAN_IDS.includes(String(id || ''));
}

/**
 * @param {unknown} id
 * @returns {(typeof PLANS)[keyof typeof PLANS]}
 */
function plan(id) {
  return isPlanId(id) ? PLANS[/** @type {keyof typeof PLANS} */ (String(id))] : PLANS.free;
}

/**
 * @returns {(typeof FEATURES)[keyof typeof FEATURES][]}
 */
function featureList() {
  return Object.values(FEATURES);
}

/**
 * @param {unknown} id
 * @returns {(typeof FEATURES)[keyof typeof FEATURES] | null}
 */
function feature(id) {
  const key = String(id || '');
  return Object.prototype.hasOwnProperty.call(FEATURES, key)
    ? FEATURES[/** @type {keyof typeof FEATURES} */ (key)]
    : null;
}

/** Plans a licence key can be generated for. */
function sellablePlanIds() {
  return PLAN_IDS.filter((id) => id !== 'free' && id !== 'owner');
}

/**
 * Builds the catalogue the bot runs with: the defaults above, with the owner's
 * overrides from config.json -> licensing applied on top.
 *
 * Overridable per plan: label, priceLabel, summary, termDays, graceDays, maxServers.
 * Overridable per feature: tier (which plan starts to include it).
 *
 * @param {any} settings the licensing block of config.json
 * @returns {{ plans: Record<string, any>, features: Record<string, any>, order: string[] }}
 */
function buildCatalog(settings = {}) {
  const source = settings && typeof settings === 'object' ? settings : {};
  const planOverrides = source.plans && typeof source.plans === 'object' ? source.plans : {};
  /** @type {Record<string, any>} */
  const plans = {};
  for (const id of PLAN_IDS) {
    const base = PLANS[/** @type {keyof typeof PLANS} */ (id)];
    /** @type {any} */
    const merged = { ...base, priceLabel: '' };
    const over = planOverrides[id];
    if (over && typeof over === 'object') {
      for (const key of ['label', 'priceLabel', 'summary']) {
        if (typeof over[key] === 'string') merged[key] = over[key];
      }
      for (const key of ['termDays', 'graceDays', 'maxServers']) {
        const value = Number(over[key]);
        if (over[key] !== undefined && over[key] !== null && Number.isFinite(value) && value >= 0) {
          merged[key] = Math.trunc(value);
        }
      }
      if (over.all === true) merged.all = true;
    }
    // The owner plan always includes everything, whatever the config says.
    if (id === 'owner') merged.all = true;
    plans[id] = merged;
  }

  const featureOverrides = source.featurePlans && typeof source.featurePlans === 'object' ? source.featurePlans : {};
  /** @type {Record<string, any>} */
  const features = {};
  for (const [key, base] of Object.entries(FEATURES)) {
    const tier =
      isPlanId(featureOverrides[key]) && featureOverrides[key] !== 'owner' ? String(featureOverrides[key]) : base.tier;
    features[key] = { ...base, tier };
  }
  return { plans, features, order: [...PLAN_IDS] };
}

module.exports = {
  DAY_MS,
  PLAN_IDS,
  PLANS,
  FEATURES,
  isPlanId,
  plan,
  feature,
  featureList,
  sellablePlanIds,
  buildCatalog,
};
