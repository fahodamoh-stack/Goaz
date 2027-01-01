'use strict';

const verification = require('./verification');
const honeypot = require('./honeypot');
const antiraid = require('./antiraid');
const antilink = require('./antilink');
const beast = require('./beast');
const automod = require('./automod');
const trust = require('./trust');
const { securityEvent, alertOwner, routeFor } = require('./log');
const { securityCard, cardPayload, COLORS } = require('./cards');
const { warn } = require('../utils/errors');

// The security suite, wired as one entry point so events have a single place to
// call. Each feature keeps its own module, config block, log event and card.
//
// Message path order (first handler that consumes the message wins):
//   honeypot -> verification gate -> beast-mode risk scan -> anti-link
//   -> bad-word filter (src/systems/badwords.js, called next by the message
//   handler) -> anti-spam.
const MENTION_RE = /<@!?\d+>/g;

function createSecurity(app) {
  // Risky things beast mode punishes on sight, reusing the existing detectors
  // instead of re-implementing them.
  function riskOf(message) {
    try {
      const { findBadWord } = require('../systems/badwords');
      const word = findBadWord(app, message.content);
      if (word) return { kind: 'Banned word', reason: String(word).slice(0, 100) };
    } catch (err) {
      warn('security', 'beast mode bad-word check failed', err);
    }
    const links = antilink.scan(message.content, antilink.cfg(app));
    if (links.length)
      return { kind: `Link ${antilink.KIND_LABEL[links[0].kind] || links[0].kind}`, reason: links[0].host };
    const mentions = (String(message.content || '').match(MENTION_RE) || []).length;
    const limit = automod.cfg(app).mentions.limit;
    if (mentions >= limit) return { kind: 'Mention spam', reason: `${mentions} mentions` };
    return null;
  }

  const api = {
    verification,
    honeypot,
    antiraid,
    antilink,
    beast,
    automod,
    trust,
    securityEvent,
    alertOwner,
    routeFor,
    securityCard,
    cardPayload,
    COLORS,
    riskOf,

    /** Status of every feature, for the `.security` card. */
    status() {
      const v = verification.cfg(app);
      const h = honeypot.cfg(app);
      const a = antiraid.cfg(app);
      const l = antilink.cfg(app);
      const am = automod.cfg(app);
      return {
        verification: { enabled: v.enabled, mode: v.mode, pending: verification.pendingCount(app) },
        honeypot: { enabled: h.enabled, channels: h.channelIds.length, action: h.action },
        antiraid: { enabled: a.enabled, threshold: a.joinThreshold, window: a.windowSeconds },
        antilink: { enabled: l.enabled, action: l.action },
        beast: { enabled: beast.isActive(app) },
        automod: { enabled: am.enabled, dryRun: am.dryRun },
        trust: trust.summary(app),
      };
    },

    async onMemberJoin(member) {
      const gate = await verification.onJoin(app, member).catch(() => ({ gated: false }));
      const raid = await antiraid.onJoin(app, member).catch(() => ({ raid: false }));
      if (raid.raid && member?.guild) {
        await beast
          .onRaid(app, member.guild, 'join surge')
          .catch((err) => warn('security', 'beast mode raid hook failed', err));
      }
      return { ...gate, ...raid };
    },

    /** @returns {Promise<boolean>} true when the message was consumed */
    async handleMessage(message) {
      if (await honeypot.handleMessage(app, message)) return true;
      if (await verification.handleMessage(app, message)) return true;
      if (beast.isActive(app) && message?.member && !message.author?.bot) {
        const risk = riskOf(message);
        if (risk) {
          const punished = await beast.punish(app, message.member, risk);
          try {
            await message.delete();
          } catch (err) {
            warn('security', 'could not delete a beast-mode message', err);
          }
          if (punished) return true;
        }
      }
      if (await antilink.handleMessage(app, message)) return true;
      return false;
    },

    /** @returns {Promise<boolean>} true when the interaction was handled */
    async handleInteraction(interaction) {
      const id = String(interaction?.customId || '');
      if (id.startsWith('verify:')) return verification.handleInteraction(app, interaction);
      if (id.startsWith('secam:')) return automod.handleInteraction(app, interaction);
      return false;
    },

    /** Anti-nuke hook: an unauthorized admin grant, punished while beast mode is on. */
    async onAdminGrant(guild, executor) {
      return beast.onAdminGrant(app, guild, executor);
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

    sweepBeast(now) {
      return beast.sweep(app, now);
    },
  };
  return api;
}

module.exports = { createSecurity };
