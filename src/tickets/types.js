'use strict';

// Ticket type metadata in one place. Behaviour/roles/prefixes match the
// original hard-coded branches exactly; the panel order is
// Support -> Staff -> Female Verification -> Partner.
// New panels/features read from these definitions instead of repeating
// `type === 'support' ? ...` checks.

const SUPPORT_TEAM_FALLBACK = '1565446860359868508';

// First configured role for a ticket option card (roleId wins, then roleIds[0]).
function firstConfiguredRole(app, configKey) {
  const cfg = app.config.ticketOptions?.[configKey];
  if (!cfg) return null;
  if (cfg.roleId) return cfg.roleId;
  if (Array.isArray(cfg.roleIds) && cfg.roleIds.length) return cfg.roleIds[0] || null;
  return null;
}

const TYPES = Object.freeze({
  support: Object.freeze({
    key: 'support',
    configKey: 'support',
    labelFallback: 'Support',
    channelPrefix: 'support',
    extendedControls: true,
    // Panel option: description shown under the label and the config emoji id.
    description: 'اي مشكله افتح تيكت',
    emojiKey: 'ticketSupport',
    // Arabic type name rendered in the welcome embed's Type field.
    ticketMessage: 'مساعده',
    staffRole: (app) => app.settings.role('support') || firstConfiguredRole(app, 'support'),
    displayRole: (app) => app.settings.role('support') || firstConfiguredRole(app, 'support') || SUPPORT_TEAM_FALLBACK,
  }),
  staff: Object.freeze({
    key: 'staff',
    configKey: 'staff',
    labelFallback: 'Staff Application',
    channelPrefix: 'staff',
    extendedControls: false,
    description: 'تقديم الاداره',
    emojiKey: 'ticketStaff',
    ticketMessage: 'تقديم الاداره',
    staffRole: (app) => firstConfiguredRole(app, 'staff'),
    displayRole: (app) => firstConfiguredRole(app, 'staff'),
  }),
  female_verification: Object.freeze({
    key: 'female_verification',
    configKey: 'female_verification',
    labelFallback: 'Female Verification',
    channelPrefix: 'verify',
    extendedControls: false,
    description: 'توثيق بنات',
    emojiKey: 'ticketFemaleVerify',
    ticketMessage: 'توثيق بنات',
    staffRole: (app) => firstConfiguredRole(app, 'female_verification'),
    displayRole: (app) => firstConfiguredRole(app, 'female_verification'),
  }),
  buy_bot: Object.freeze({
    key: 'buy_bot',
    configKey: 'buyBot',
    labelFallback: 'Buy Bot',
    channelPrefix: 'buy-bot',
    extendedControls: false,
    description: 'شراء بوت',
    emojiKey: null,
    ticketMessage: 'شراء بوت',
    staffRole: (app) => app.config.buyBotId || null,
    displayRole: (app) => app.config.buyBotId || null,
  }),
  partner: Object.freeze({
    key: 'partner',
    configKey: 'partner',
    labelFallback: 'Partner',
    channelPrefix: 'partner',
    extendedControls: false,
    description: 'بارتنر او شراكه',
    emojiKey: 'ticketPartner',
    ticketMessage: 'شراكة',
    staffRole: (app) => app.config.ticketOptions?.partner?.roleId || null,
    displayRole: (app) => app.config.ticketOptions?.partner?.roleId || null,
  }),
});

function getType(type) {
  return Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type] : null;
}

function hasType(type) {
  return Boolean(getType(type));
}

// Built-in Arabic names for the known ticket types. Used before the configured
// name, so a panel never shows an English key just because the config has one.
const AR_TYPE_NAMES = {
  support: 'دعم فني',
  female_verification: 'تأكيد البنات',
  partner: 'شراكة',
  staff: 'تقديم الإدارة',
  question: 'استفسار',
  complaint: 'شكوى',
  boost: 'بوست',
  report: 'بلاغ',
};

const ARABIC_RE = /[\u0600-\u06FF]/;

// The type names the owner himself uses, in English, for the panel select and
// the ticket card's type field. Everything else about those surfaces stays as
// it was; only the type name is read from here.
const TYPE_NAMES_EN = {
  support: 'Support',
  staff: 'Staff Application',
  female_verification: 'Female Verification',
  buy_bot: 'Buy Bot',
  partner: 'Partner',
  question: 'Question',
  complaint: 'Complaint',
  boost: 'Boost',
  report: 'Report',
};

function typeNameEn(type) {
  const def = getType(type);
  return TYPE_NAMES_EN[type] || (def && def.labelFallback) || String(type || '');
}

// Resolution order: his own Arabic label, then the built-in Arabic name for a
// known key, then whatever he configured, then the key itself.
function typeLabel(app, type) {
  const def = getType(type);
  const opt = def ? app.config.ticketOptions?.[def.configKey] : null;
  const custom = opt?.labelAr || opt?.label_ar || (opt?.label && ARABIC_RE.test(opt.label) ? opt.label : null);
  if (custom) return custom;
  if (AR_TYPE_NAMES[type]) return AR_TYPE_NAMES[type];
  const configured = (opt && opt.label) || app.config.ticketOptions?.[type]?.label || null;
  return configured || (def && def.labelFallback) || String(type || 'تذكرة');
}

function channelPrefix(type) {
  return getType(type)?.channelPrefix || 'ticket';
}

function staffRoleFor(app, type) {
  const def = getType(type);
  return def ? def.staffRole(app) || null : null;
}

// Every staff/visibility role for a ticket type: the optional per-type
// `roleIds` list from config.json plus the single `staffRole` fallback,
// de-duplicated. Support keeps `roles.support`, partner keeps `roleId`.
function staffRolesFor(app, type) {
  const def = getType(type);
  if (!def) return [];
  const cfg = app.config.ticketOptions?.[def.configKey];
  const ids = Array.isArray(cfg?.roleIds) ? cfg.roleIds : [];
  const single = def.staffRole(app);
  const merged = [...ids, ...(single ? [single] : [])].filter((id) => typeof id === 'string' && id);
  return [...new Set(merged)];
}
// Role shown as the ticket's team in the welcome embed and pinged on open.
function displayRoleFor(app, type) {
  const def = getType(type);
  return def ? def.displayRole(app) || null : null;
}

function hasExtendedControls(type) {
  return Boolean(getType(type)?.extendedControls);
}

// The ticket panel offers Support, Staff, Female Verification and Partner
// (Buy Bot is kept for legacy tickets/commands but not shown as a panel option).
// The Staff option is additionally gated by settings.staffApplicationsOpen at
// render time (see tickets.panelComponents).
function panelTypeKeys() {
  return ['support', 'staff', 'female_verification', 'partner'];
}

module.exports = {
  AR_TYPE_NAMES,
  SUPPORT_TEAM_FALLBACK,
  TYPES,
  getType,
  hasType,
  typeLabel,
  typeNameEn,
  channelPrefix,
  staffRoleFor,
  staffRolesFor,
  displayRoleFor,
  hasExtendedControls,
  panelTypeKeys,
};
