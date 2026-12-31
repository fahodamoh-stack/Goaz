'use strict';

const { EmbedBuilder } = require('discord.js');
const { warn } = require('../utils/errors');
const { warningsOf } = require('./moderation');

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
  const why = reason || 'مش متظبط';
  let embed;

  // House style: Arabic title, then one fact per line, no English label inside
  // an Arabic sentence. Durations use the shared Arabic formatter.
  const durationLine = durationMs ? `المدة · ${formatOpenFor(durationMs)}` : null;
  if (kind === 'warn') {
    const count = total !== undefined ? total : warningsOf(app, guild.id, userId).length;
    embed = styledEmbed(guild, 'إنذار').setDescription(
      [`خدت إنذار في **${server}**`, `السبب · ${why}`, `إنذاراتك · ${count}`].join('\n'),
    );
  } else if (kind === 'kick') {
    embed = styledEmbed(guild, 'طرد').setDescription([`اتطردت من **${server}**`, `السبب · ${why}`].join('\n'));
  } else if (kind === 'timeout') {
    const count = timeoutCount(app, guild.id, userId);
    embed = styledEmbed(guild, 'تايم أوت').setDescription(
      [`خدت تايم أوت في **${server}**`, `السبب · ${why}`, durationLine, `مرات التايم أوت · ${count}`]
        .filter(Boolean)
        .join('\n'),
    );
  } else if (kind === 'ban') {
    embed = styledEmbed(guild, 'حظر').setDescription(
      [`اتحظرت من **${server}**`, `السبب · ${why}`, durationLine].filter(Boolean).join('\n'),
    );
  } else if (kind === 'softban') {
    embed = styledEmbed(guild, 'سوفت بان').setDescription(
      [`اتعمل لك سوفت بان في **${server}**`, `السبب · ${why}`, durationLine].filter(Boolean).join('\n'),
    );
  } else if (kind === 'unwarn') {
    const count = total !== undefined ? total : warningsOf(app, guild.id, userId).length;
    embed = styledEmbed(guild, 'شيل إنذار').setDescription(
      [`اتشال إنذار منك في **${server}**`, `إنذاراتك · ${count}`].join('\n'),
    );
  } else if (kind === 'warnall') {
    embed = styledEmbed(guild, 'مسح الإنذارات').setDescription(`كل إنذاراتك في **${server}** اتشالت.`);
  } else if (kind === 'untimeout') {
    embed = styledEmbed(guild, 'شيل التايم أوت').setDescription(`التايم أوت بتاعك في **${server}** اتشال.`);
  } else if (kind === 'unban') {
    embed = styledEmbed(guild, 'فك الحظر').setDescription(`اتفك الحظر عنك في **${server}**.`);
  } else {
    return false;
  }
  return sendDm(app, userId, embed);
}

// ----- ticket DMs -----
// One duration formatter across the bot: Arabic units with their own plurals,
// never "2 hour(s)" inside an Arabic message.
const { arabicDuration } = require('../utils/arabicDuration');

function formatOpenFor(ms) {
  return arabicDuration(ms);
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
      .setDescription([`تذكرتك في **${server}** اتفتحت.`, 'فريق الدعم هيرد جوه روم التذكرة.'].join('\n'))
      .addFields(
        { name: 'السيرفر', value: server },
        { name: 'النوع', value: type },
        { name: 'الروم', value: `<#${record.channelId}>` },
        { name: 'اتفتحت', value: `<t:${Math.floor(record.createdAt / 1000)}:f>` },
      )
      .setFooter({ text: 'You will be notified here when the ticket is closed' });
  } else {
    const closedAt = record.closedAt || Date.now();
    embed = styledEmbed(guild, `Ticket #${num} Closed`)
      .setDescription(`تذكرتك في **${server}** اتقفلت.`)
      .addFields(
        { name: 'السيرفر', value: server },
        { name: 'النوع', value: type },
        { name: 'اتفتحت', value: `<t:${Math.floor(record.createdAt / 1000)}:f>` },
        { name: 'اتقفلت', value: `<t:${Math.floor(closedAt / 1000)}:F>` },
        { name: 'قفلها', value: closedBy ? `<@${closedBy}>` : 'النظام' },
        { name: 'مفتوحة من', value: formatOpenFor(closedAt - record.createdAt) },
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
