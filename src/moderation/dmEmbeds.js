'use strict';

const { EmbedBuilder } = require('discord.js');
const { warn } = require('../utils/errors');
const { warningsOf } = require('./moderation');
const { formatDuration } = require('../utils/time');

const COLOR = 0x2b2d31;

function guildIconUrl(guild) {
  try {
    return (
      (guild &&
        typeof guild.iconURL === 'function' &&
        guild.iconURL({ extension: 'png', size: 128, dynamic: false })) ||
      null
    );
  } catch (_) {
    return null;
  }
}

function styledEmbed(guild, title) {
  const embed = new EmbedBuilder().setColor(COLOR).setTitle(title).setFooter({ text: 'Glory' });
  const icon = guildIconUrl(guild);
  if (icon) embed.setThumbnail(icon);
  return embed;
}

async function sendDm(app, userId, embed, { components = null } = {}) {
  try {
    const user = app.client.users.cache.get(userId) || (await app.client.users.fetch(userId).catch(() => null));
    if (!user || typeof user.createDM !== 'function') return false;
    const dm = await user.createDM().catch(() => null);
    if (!dm || typeof dm.send !== 'function') return false;
    const payload = { embeds: [embed], allowedMentions: { parse: [] } };
    if (Array.isArray(components) && components.length) payload.components = components;
    await dm.send(payload);
    return true;
  } catch (err) {
    warn('dm', `could not DM ${userId}`, err);
    return false;
  }
}

// ----- timeout counter (persisted) -----
function timeoutCount(app, guildId, userId) {
  return Number(app.store.getPath(`timeoutCounts.${guildId}.${userId}`, 0)) || 0;
}

function recordTimeout(app, guildId, userId) {
  const next = timeoutCount(app, guildId, userId) + 1;
  app.store.setPath(`timeoutCounts.${guildId}.${userId}`, next);
  return next;
}

// ----- moderation DMs (same style for every action) -----
async function sendModerationDm(app, { guild, member, user, kind, reason, total, durationMs }) {
  const userId = (member && member.id) || (user && user.id) || null;
  if (!userId || !guild) return false;
  const server = guild.name || 'Glory';
  const why = reason || 'No reason provided';
  // Wording comes from /customize moderation.* (title + text per action).
  const custom = (key, vars) => app.customize.render(guild.id, key, vars);
  const text = (key, vars) => {
    const rendered = custom(key, vars);
    // A blank line left by an empty {duration} would look broken; drop those.
    return String(rendered || '')
      .split('\n')
      .filter((line) => line.trim())
      .join('\n');
  };
  const vars = { server, reason: why, user: `<@${userId}>`, duration: durationMs ? formatDuration(durationMs) : '' };
  let embed;

  if (kind === 'warn') {
    const count = total !== undefined ? total : warningsOf(app, guild.id, userId).length;
    embed = styledEmbed(guild, custom('moderation.warnTitle')).setDescription(
      text('moderation.warnText', { ...vars, count }),
    );
  } else if (kind === 'kick') {
    embed = styledEmbed(guild, custom('moderation.kickTitle')).setDescription(text('moderation.kickText', vars));
  } else if (kind === 'timeout') {
    const count = timeoutCount(app, guild.id, userId);
    embed = styledEmbed(guild, custom('moderation.timeoutTitle')).setDescription(
      text('moderation.timeoutText', { ...vars, count }),
    );
  } else if (kind === 'ban') {
    embed = styledEmbed(guild, custom('moderation.banTitle')).setDescription(text('moderation.banText', vars));
  } else if (kind === 'softban') {
    embed = styledEmbed(guild, 'Softban').setDescription(
      [
        `You received a softban in **${server}**.`,
        `**Reason:** ${why}`,
        durationMs ? `**Duration:** ${formatDuration(durationMs)}` : null,
      ]
        .filter(Boolean)
        .join('\n'),
    );
  } else if (kind === 'unwarn') {
    const count = total !== undefined ? total : warningsOf(app, guild.id, userId).length;
    embed = styledEmbed(guild, 'Warning Removed').setDescription(
      `A warning was removed for you in **${server}**.\n**Your warnings:** ${count}`,
    );
  } else if (kind === 'warnall') {
    embed = styledEmbed(guild, 'Warnings Cleared').setDescription(`All your warnings in **${server}** were cleared.`);
  } else if (kind === 'untimeout') {
    embed = styledEmbed(guild, 'Timeout Removed').setDescription(`Your timeout in **${server}** was removed.`);
  } else if (kind === 'unban') {
    embed = styledEmbed(guild, 'Unban').setDescription(`You were unbanned from **${server}**.`);
  } else {
    return false;
  }
  return sendDm(app, userId, embed);
}

// ----- ticket DMs -----
function formatOpenFor(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const parts = [];
  if (d) parts.push(`${d} day(s)`);
  if (h) parts.push(`${h} hour(s)`);
  if (m) parts.push(`${m} minute(s)`);
  if (s || !parts.length) parts.push(`${s} second(s)`);
  return parts.join(', ');
}

function typeLabel(app, type) {
  return type === 'support' ? 'مساعده' : type === 'partner' ? 'شراكة' : 'شراء بوت';
}

async function sendTicketDm(app, record, kind, { closedBy = null, components = null } = {}) {
  const guild = app.client.guilds.cache.get(record.guildId) || app.client.guilds.cache.first();
  if (!guild) return false;
  const server = guild.name || 'Glory';
  const num = record.number ? String(record.number).padStart(4, '0') : record.channelId;
  const type = typeLabel(app, record.type);
  let embed;

  if (kind === 'opened') {
    embed = styledEmbed(guild, `Ticket #${num} Opened`)
      .setDescription(`Your ticket in **${server}** is now open — the support team will reply in the ticket channel.`)
      .addFields(
        { name: 'Server', value: server },
        { name: 'Type', value: type },
        { name: 'Channel', value: `<#${record.channelId}>` },
        { name: 'Opened', value: `<t:${Math.floor(record.createdAt / 1000)}:f>` },
      )
      .setFooter({ text: 'You will be notified here when the ticket is closed' });
  } else {
    const closedAt = record.closedAt || Date.now();
    embed = styledEmbed(guild, `Ticket #${num} Closed`)
      .setDescription(`Your ticket in **${server}** has been closed.`)
      .addFields(
        { name: 'Server', value: server },
        { name: 'Type', value: type },
        { name: 'Opened', value: `<t:${Math.floor(record.createdAt / 1000)}:f>` },
        { name: 'Closed', value: `<t:${Math.floor(closedAt / 1000)}:F>` },
        { name: 'Closed By', value: closedBy ? `<@${closedBy}>` : 'System' },
        { name: 'Open For', value: formatOpenFor(closedAt - record.createdAt) },
      )
      .setFooter({ text: 'Thanks for reaching out' });
  }
  return sendDm(app, record.userId, embed, { components: kind === 'opened' ? null : components });
}

module.exports = {
  sendDm,
  sendModerationDm,
  sendTicketDm,
  recordTimeout,
  timeoutCount,
  guildIconUrl,
  formatOpenFor,
};
