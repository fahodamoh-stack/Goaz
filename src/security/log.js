'use strict';

const { sendLog } = require('../logs/logger');
const { securityCard, COLORS } = require('./cards');
const { warn } = require('../utils/errors');

// Every security feature announces its own event. The dedicated room is
// `securityLogs` when /logs created it; until then the existing protection room
// is used, so an event is never silently dropped for want of a new channel.
function routeFor(app) {
  const dedicated = app.settings?.logChannel?.('securityLogs');
  if (dedicated) return 'securityLogs';
  return 'protectionLogs';
}

/**
 * @param {{ title: string, lines?: (string|{name?:string,value?:string})[], color?: number }} spec
 */
async function securityEvent(app, { title, lines = [], color = COLORS.neutral }) {
  const embed = securityCard({ title, lines, color });
  try {
    return await sendLog(app, routeFor(app), { embeds: [embed] });
  } catch (err) {
    warn('security', `could not send "${title}" security event`, err);
    return null;
  }
}

/** DM the guild owner (never a channel) about something that needs a human. */
async function alertOwner(app, guild, { title, lines = [] }) {
  try {
    if (!guild) return false;
    const ownerId = guild.ownerId;
    if (!ownerId) return false;
    const user = app.client.users.cache.get(ownerId) || (await app.client.users.fetch(ownerId).catch(() => null));
    if (!user || typeof user.createDM !== 'function') return false;
    const dm = await user.createDM().catch(() => null);
    if (!dm || typeof dm.send !== 'function') return false;
    const embed = securityCard({ title, lines, color: COLORS.error });
    await dm.send({ embeds: [embed], allowedMentions: { parse: [] } });
    return true;
  } catch (err) {
    warn('security', 'could not alert the server owner', err);
    return false;
  }
}

module.exports = { securityEvent, alertOwner, routeFor };
