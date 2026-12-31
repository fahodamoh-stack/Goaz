'use strict';

const verification = require('./verification');
const honeypot = require('./honeypot');
const antiraid = require('./antiraid');
const trust = require('./trust');
const { securityEvent, alertOwner, routeFor } = require('./log');
const { securityCard, cardPayload, COLORS } = require('./cards');

// The security suite, wired as one entry point so events have a single place to
// call. Each feature keeps its own module, config block, log event and card.
//
// Message path order (first handler that consumes the message wins):
//   honeypot -> verification gate -> [bad-word filter, which lives in
//   src/systems/badwords.js and is called next by the message handler].
function createSecurity(app) {
  const api = {
    verification,
    honeypot,
    antiraid,
    trust,
    securityEvent,
    alertOwner,
    routeFor,
    securityCard,
    cardPayload,
    COLORS,

    /** Status of every feature, for the `.security` card. */
    status() {
      const v = verification.cfg(app);
      const h = honeypot.cfg(app);
      const a = antiraid.cfg(app);
      return {
        verification: { enabled: v.enabled, mode: v.mode, pending: verification.pendingCount(app) },
        honeypot: { enabled: h.enabled, channels: h.channelIds.length, action: h.action },
        antiraid: { enabled: a.enabled, threshold: a.joinThreshold, window: a.windowSeconds, active: false },
        trust: trust.summary(app),
      };
    },

    async onMemberJoin(member) {
      const gate = await verification.onJoin(app, member).catch(() => ({ gated: false }));
      const raid = await antiraid.onJoin(app, member).catch(() => ({ raid: false }));
      return { ...gate, ...raid };
    },

    /** @returns {Promise<boolean>} true when the message was consumed */
    async handleMessage(message) {
      if (await honeypot.handleMessage(app, message)) return true;
      if (await verification.handleMessage(app, message)) return true;
      return false;
    },

    /** @returns {Promise<boolean>} true when the interaction was handled */
    async handleInteraction(interaction) {
      return verification.handleInteraction(app, interaction);
    },

    start() {
      verification.start(app);
      antiraid.start(app);
    },

    stop() {
      verification.stop();
      antiraid.stop();
    },

    sweepVerification(now) {
      return verification.sweep(app, now);
    },

    sweepAntiraid(now) {
      return antiraid.sweep(app, now);
    },
  };
  return api;
}

module.exports = { createSecurity };
