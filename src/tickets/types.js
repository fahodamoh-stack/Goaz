'use strict';

// Ticket type metadata in one place. Behaviour/roles/prefixes match the
// original hard-coded branches exactly; the panel order stays Support+Partner.
// New panels/features read from these definitions instead of repeating
// `type === 'support' ? ...` checks.

const SUPPORT_TEAM_FALLBACK = '1565446860359868508';
const PARTNER_MENTION_FALLBACK = '1580863075307884635';

const TYPES = Object.freeze({
  support: Object.freeze({
    key: 'support',
    configKey: 'support',
    labelFallback: 'Support',
    channelPrefix: 'support',
    extendedControls: true,
    staffRole: (app) => app.settings.role('support') || null,
    displayRole: (app) => app.settings.role('escalation') || SUPPORT_TEAM_FALLBACK,
  }),
  buy_bot: Object.freeze({
    key: 'buy_bot',
    configKey: 'buyBot',
    labelFallback: 'Buy Bot',
    channelPrefix: 'buy-bot',
    extendedControls: false,
    staffRole: (app) => app.config.buyBotId || null,
    displayRole: (app) => app.config.buyBotId || null,
  }),
  partner: Object.freeze({
    key: 'partner',
    configKey: 'partner',
    labelFallback: 'Partner',
    channelPrefix: 'partner',
    extendedControls: false,
    staffRole: (app) => app.config.ticketOptions?.partner?.roleId || null,
    displayRole: (app) => app.config.ticketOptions?.partner?.roleId || null,
    mentionRole: (app) => app.config.ticketOptions?.partner?.mentionRoleId || PARTNER_MENTION_FALLBACK,
  }),
});

function getType(type) {
  return Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type] : null;
}

function hasType(type) {
  return Boolean(getType(type));
}

function typeLabel(app, type) {
  const def = getType(type);
  const opt = def ? app.config.ticketOptions?.[def.configKey] : null;
  return (opt && opt.label) || (def && def.labelFallback) || String(type || 'Ticket');
}

function channelPrefix(type) {
  return getType(type)?.channelPrefix || 'ticket';
}

function staffRoleFor(app, type) {
  const def = getType(type);
  return def ? def.staffRole(app) || null : null;
}

// Role shown and pinged as the ticket's team (for support this is the
// escalation role with the long-standing fallback id).
function displayRoleFor(app, type) {
  const def = getType(type);
  return def ? def.displayRole(app) || null : null;
}

function partnerMentionRoleId(app) {
  const def = getType('partner');
  return def.mentionRole(app) || null;
}

function hasExtendedControls(type) {
  return Boolean(getType(type)?.extendedControls);
}

// The ticket panel offers Support and Partner (Buy Bot is kept for legacy
// tickets/commands but not shown as a panel option).
function panelTypeKeys() {
  return ['support', 'partner'];
}

module.exports = {
  SUPPORT_TEAM_FALLBACK,
  PARTNER_MENTION_FALLBACK,
  TYPES,
  getType,
  hasType,
  typeLabel,
  channelPrefix,
  staffRoleFor,
  displayRoleFor,
  partnerMentionRoleId,
  hasExtendedControls,
  panelTypeKeys,
};
