'use strict';

const { AuditLogEvent } = require('discord.js');
const { config } = require('../utils/config');
const { logChannel, fetchChannel } = require('../utils/settings');
const { logEmbed, COLORS } = require('../utils/embeds');
const logger = require('../utils/logger');

// Exactly one destination per event family.
const EVENT_ROUTES = {
  // 1) Member logs — join/leave only.
  'Member Joined': 'logs',
  'Member Left': 'logs',

  // 2) Admin logs — every moderation/administrative command.
  'Ban': 'moderationLogs',
  'Unban': 'moderationLogs',
  'Softban': 'moderationLogs',
  'Kick': 'moderationLogs',
  'Timeout': 'moderationLogs',
  'Timeout Removed': 'moderationLogs',
  'Warning Added': 'moderationLogs',
  'Warning Removed': 'moderationLogs',
  'Warnings Cleared': 'moderationLogs',
  'Clear Messages': 'moderationLogs',
  'Lock Channel': 'moderationLogs',
  'Unlock Channel': 'moderationLogs',
  'Slowmode': 'moderationLogs',
  'Hide Channel': 'moderationLogs',
  'Show Channel': 'moderationLogs',
  'Nickname Changed': 'moderationLogs',
  'Role Add': 'moderationLogs',
  'Role Remove': 'moderationLogs',
  'Say': 'moderationLogs',
  'Embed': 'moderationLogs',
  'Set Prefix': 'moderationLogs',
  'Autorole Updated': 'moderationLogs',
  'Welcome Updated': 'moderationLogs',
  'Log Channel Updated': 'moderationLogs',
  'Member Banned': 'moderationLogs',
  'Member Unbanned': 'moderationLogs',
  'Member Kicked': 'moderationLogs',
  'Member Timed Out': 'moderationLogs',
  'Role Added': 'moderationLogs',
  'Role Removed': 'moderationLogs',

  // 3) Message logs — deleted/edited messages only.
  'Message Deleted': 'deletedMessages',
  'Message Edited': 'editedMessages',

  // 4) Owner logs — server configuration and asset changes.
  'Channel Created': 'serverLogs',
  'Channel Deleted': 'serverLogs',
  'Channel Updated': 'serverLogs',
  'Category Created': 'serverLogs',
  'Category Deleted': 'serverLogs',
  'Permission Changes': 'serverLogs',
  'Role Created': 'serverLogs',
  'Role Deleted': 'serverLogs',
  'Role Updated': 'serverLogs',
  'Server Settings Updated': 'serverLogs',
  'Emoji Created': 'serverLogs',
  'Emoji Deleted': 'serverLogs',
  'Webhook Created': 'serverLogs',
  'Webhook Deleted': 'serverLogs',
  'Webhooks Updated': 'serverLogs',

  // 5) Ticket logs — ticket lifecycle only.
  'Ticket • Opened': 'ticketLogs',
  'Ticket • Claimed': 'ticketLogs',
  'Ticket • Member Added': 'ticketLogs',
  'Ticket • Escalated': 'ticketLogs',
  'Ticket • Closed': 'ticketLogs',
  'Ticket • Reopened': 'ticketLogs',
  'Ticket • Deleted': 'ticketLogs',
};

function routeFor(title) {
  if (EVENT_ROUTES[title]) return EVENT_ROUTES[title];
  if (String(title).startsWith('Ticket')) return 'ticketLogs';
  // Never let an unknown event leak into the join/leave-only member channel.
  logger.warn(`Unrouted log event "${title}" sent to owner logs.`);
  return 'serverLogs';
}

async function sendTo(client, key, payload) {
  const channel = logChannel(client, key) || (await fetchChannel(client, config.channels[key]));
  if (!channel || !channel.isTextBased() || !channel.send) {
    logger.warn(`Log channel "${key}" is not available.`);
    return null;
  }
  try {
    return await channel.send({ allowedMentions: { parse: [] }, ...payload });
  } catch (err) {
    logger.error(`Failed to write to log channel "${key}": ${err.message}`);
    return null;
  }
}

async function logEvent(client, title, fields = [], color = COLORS.info, extra = {}) {
  return sendTo(client, routeFor(title), { embeds: [logEmbed(title, fields, color, extra)] });
}

// ---- de-duplication: a bot command log and its gateway audit event are the same action ----
const recentActions = new Map();

function markAction(key, ttlMs = 30_000) {
  if (!key) return;
  recentActions.set(String(key), Date.now() + ttlMs);
}

function wasRecentAction(key, windowMs = 30_000) {
  if (!key) return false;
  const keyText = String(key);
  const expires = recentActions.get(keyText);
  if (!expires) return false;
  if (expires <= Date.now()) {
    recentActions.delete(keyText);
    return false;
  }
  return true;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, expires] of recentActions) if (expires <= now) recentActions.delete(key);
}, 60_000).unref();

// ---- audit log actor resolution ----
async function auditActor(guild, types, targetId = null, maxAgeMs = 30_000) {
  if (!guild || typeof guild.fetchAuditLogs !== 'function') return null;
  const list = Array.isArray(types) ? types : [types];
  const pages = await Promise.all(list.map(async (type) => {
    try {
      return await guild.fetchAuditLogs({ type, limit: 10 });
    } catch {
      return null;
    }
  }));
  const entries = pages.flatMap((page) => (page ? [...page.entries.values()] : []));
  const entry = entries.find((item) => (
    Date.now() - item.createdTimestamp <= maxAgeMs
    && (!targetId || (item.target && item.target.id === targetId))
    && item.executor
    && item.executor.id
  ));
  return entry ? entry.executor : null;
}

function auditFields(actor) {
  return [{
    name: 'Moderator',
    value: actor ? `${actor} (\`${actor.id}\`)` : 'Unknown (not confirmed from Audit Logs)',
  }];
}

function label(entity, fallback = 'Unknown') {
  if (!entity) return fallback;
  return `${entity.toString ? entity.toString() : (entity.tag || entity.username || entity.name || entity.id)} (\`${entity.id || 'unknown'}\`)`;
}

function nowField() {
  return { name: 'Time', value: `<t:${Math.floor(Date.now() / 1000)}:F>` };
}

// Full admin-command log: moderator, target, command, reason, duration, channel, time.
async function logAdminAction(client, details = {}) {
  const {
    action = 'Admin Command',
    moderator,
    target,
    command,
    reason,
    duration,
    channel,
    extra = [],
    dedupe = [],
  } = details;

  const fields = [
    { name: 'Moderator', value: label(moderator) },
    { name: 'Moderator ID', value: moderator ? String(moderator.id) : 'Unknown' },
    { name: 'Target', value: label(target, 'None') },
    { name: 'Target ID', value: target ? String(target.id) : 'None' },
    { name: 'Command', value: command ? String(command).slice(0, 1024) : action },
    { name: 'Reason', value: reason || 'No reason provided' },
  ];
  if (duration) fields.push({ name: 'Duration', value: String(duration) });
  fields.push({ name: 'Channel', value: channel ? `<#${channel.id}>` : 'Unknown' }, nowField());
  fields.push(...extra);

  for (const key of dedupe) markAction(key);
  return logEvent(client, action, fields, COLORS.moderation);
}

function attachmentsField(message) {
  const attachments = message && message.attachments;
  if (!attachments || typeof attachments.values !== 'function') return null;
  const list = [...attachments.values()].map((a) => a.name || a.url || 'attachment');
  if (!list.length) return null;
  return { name: 'Attachments', value: list.join('\n').slice(0, 1024) };
}

async function logDeleted(client, message) {
  if (!message) return null;
  const fields = [
    { name: 'Author', value: label(message.author) },
    { name: 'Author ID', value: message.author ? String(message.author.id) : 'Unknown' },
    { name: 'Content', value: message.content ? String(message.content).slice(0, 1024) : '*No content*' },
    { name: 'Channel', value: message.channel ? `<#${message.channel.id}>` : 'Unknown' },
    nowField(),
  ];
  const attachments = attachmentsField(message);
  if (attachments) fields.push(attachments);
  return sendTo(client, 'deletedMessages', { embeds: [logEmbed('Message Deleted', fields, COLORS.error)] });
}

async function logEdited(client, oldMessage, newMessage) {
  const fields = [
    { name: 'Author', value: label(newMessage.author) },
    { name: 'Author ID', value: newMessage.author ? String(newMessage.author.id) : 'Unknown' },
    { name: 'Before', value: oldMessage.content ? String(oldMessage.content).slice(0, 1024) : '*No content*' },
    { name: 'After', value: newMessage.content ? String(newMessage.content).slice(0, 1024) : '*No content*' },
    { name: 'Channel', value: newMessage.channel ? `<#${newMessage.channel.id}>` : 'Unknown' },
    nowField(),
  ];
  const attachments = attachmentsField(newMessage);
  if (attachments) fields.push(attachments);
  return sendTo(client, 'editedMessages', { embeds: [logEmbed('Message Edited', fields, COLORS.warn)] });
}

function ticketFields(ticket, extra = []) {
  if (!ticket) return extra;
  const added = (ticket.addedUsers || []).map((id) => `<@${id}>`).join(', ') || 'None';
  return [
    { name: 'Ticket Channel', value: `<#${ticket.channelId}> (\`${ticket.channelId}\`)` },
    { name: 'Type', value: ticket.type === 'support' ? 'Support' : 'Buy Bot', inline: true },
    { name: 'Status', value: ticket.status || 'open', inline: true },
    { name: 'Owner', value: `<@${ticket.ownerId}> (\`${ticket.ownerId}\`)` },
    { name: 'Claimed By', value: ticket.claimedBy ? `<@${ticket.claimedBy}>` : 'None', inline: true },
    { name: 'Escalated', value: ticket.escalated ? 'Yes' : 'No', inline: true },
    { name: 'Added Users', value: added },
    { name: 'Created At', value: ticket.createdAt ? `<t:${Math.floor(ticket.createdAt / 1000)}:F>` : 'Unknown' },
    ...(ticket.closedAt ? [{ name: 'Closed At', value: `<t:${Math.floor(ticket.closedAt / 1000)}:F>` }] : []),
    ...(ticket.reopenedAt ? [{ name: 'Reopened At', value: `<t:${Math.floor(ticket.reopenedAt / 1000)}:F>` }] : []),
    ...extra,
  ];
}

async function logTicket(client, action, fields = []) {
  return sendTo(client, 'ticketLogs', {
    embeds: [logEmbed(`Ticket • ${action}`, fields, COLORS.ticket, { footer: 'Glory Tickets' })],
  });
}

function diffFields(pairs) {
  return pairs.filter(([name, before, after]) => String(before) !== String(after)).map(([name, before, after]) => ({
    name,
    value: `**Before:** ${before}\n**After:** ${after}`,
    inline: false,
  }));
}

module.exports = {
  sendTo,
  logEvent,
  logAdminAction,
  logTicket,
  logDeleted,
  logEdited,
  diffFields,
  routeFor,
  auditActor,
  auditFields,
  markAction,
  wasRecentAction,
  ticketFields,
  nowField,
  EVENT_ROUTES,
  AuditLogEvent,
};
