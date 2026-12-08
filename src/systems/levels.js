'use strict';

const path = require('node:path');
const { AttachmentBuilder, EmbedBuilder } = require('discord.js');
const { config } = require('../utils/config');
const { db } = require('../database/store');
const { fetchChannel } = require('../utils/settings');
const { resolveEmoji } = require('../utils/emojis');
const logger = require('../utils/logger');
const { generateLevelGif } = require('./levelGif');

function getLevelSettings() {
  const saved = db.getPath('settings.levelSystem') || {};
  const cfg = config.levelSystem || {};
  return {
    enabled: saved.enabled ?? cfg.enabled ?? true,
    textXpPerMessage: Number(saved.textXpPerMessage ?? cfg.textXpPerMessage ?? 3),
    textCooldownSeconds: Number(saved.textCooldownSeconds ?? cfg.textCooldownSeconds ?? 2),
    voiceXpEnabled: false, // explicitly removed per user
    rankCommand: cfg.rankCommand || 'رانك',
    levelRoles: cfg.levelRoles || [],
    maxRoleId: cfg.maxRoleId,
    permanentRoleId: cfg.permanentRoleId,
    messageMilestones: cfg.messageMilestones || [],
    coinRewards: cfg.coinRewards || [],
    statusTiers: cfg.statusTiers || [],
  };
}

function milestones() {
  return (getLevelSettings().messageMilestones || []).slice().sort((a, b) => a.level - b.level);
}

// Linear interpolation between configured milestones. Returns required messages for a level.
function requiredMessagesForLevel(level) {
  const ms = milestones();
  if (!ms.length) return Math.max(1, level);
  if (level <= ms[0].level) return ms[0].messages;
  for (let i = 0; i < ms.length - 1; i++) {
    const a = ms[i];
    const b = ms[i + 1];
    if (level >= a.level && level <= b.level) {
      const span = b.level - a.level;
      const t = span === 0 ? 0 : (level - a.level) / span;
      return Math.round(a.messages + t * (b.messages - a.messages));
    }
  }
  const last = ms[ms.length - 1];
  if (level === last.level) return last.messages;
  if (ms.length >= 2) {
    const a = ms[ms.length - 2];
    const b = last;
    const slope = (b.messages - a.messages) / Math.max(1, (b.level - a.level));
    return Math.round(b.messages + slope * (level - b.level));
  }
  return last.messages;
}

function levelFromMessages(totalMessages) {
  const ms = milestones();
  const maxLevel = ms.length ? ms[ms.length - 1].level : 100;
  let level = 0;
  for (let l = 1; l <= maxLevel; l++) {
    if (totalMessages >= requiredMessagesForLevel(l)) level = l;
    else break;
  }
  // cap at 100 for role naming, but allow 101 as MAX milestone marker
  return level;
}

function nextLevelInfo(totalMessages) {
  const current = levelFromMessages(totalMessages);
  const ms = milestones();
  const maxLevel = ms.length ? ms[ms.length - 1].level : 100;
  const next = current >= maxLevel ? maxLevel : current + 1;
  const curReq = current <= 0 ? 0 : requiredMessagesForLevel(current);
  const nextReq = requiredMessagesForLevel(next);
  const base = current === 0 ? 0 : curReq;
  const span = Math.max(1, nextReq - base);
  const progress = current >= maxLevel ? 1 : Math.max(0, Math.min(1, (totalMessages - base) / span));
  return { current, next, nextReq, curReq: base, progress, maxLevel };
}

function getUserLevelData(guildId, userId) {
  const key = `levels.${guildId}.${userId}`;
  const data = db.getPath(key) || { messages: 0, xp: 0, level: 0, lastTextXpAt: 0, voiceMs: 0, rewardsGiven: [] };
  return { key, data: { messages: 0, xp: 0, level: 0, lastTextXpAt: 0, voiceMs: 0, rewardsGiven: [], ...data } };
}

function saveUserLevelData(key, data) {
  db.setPath(key, data);
}

function getCoins(guildId, userId) {
  const key = `coins.${guildId}.${userId}`;
  return { key, amount: Number(db.getPath(key) || 0) };
}
function setCoins(guildId, userId, amount) {
  const value = Math.max(0, Math.floor(Number(amount) || 0));
  db.setPath(`coins.${guildId}.${userId}`, value);
  return value;
}
function addCoins(guildId, userId, delta) {
  const cur = getCoins(guildId, userId).amount;
  return setCoins(guildId, userId, cur + Number(delta || 0));
}

function coinRewardForLevel(level) {
  // Boundaries: 1-25=>100, 25-50=>250, 50-75=>500, 75-100=>1000 (spec table)
  if (level >= 75 && level <= 100) return 1000;
  if (level >= 50) return 500;
  if (level >= 25) return 250;
  if (level >= 1) return 100;
  return 0;
}

function statusRoleForLevel(level) {
  // 1-<25 yellow, 25-<50 green, 50-<75 blue, 75-100 purple(display only role in table)
  if (level >= 75) return '1579916413336813598';
  if (level >= 50) return '1579916011975610399';
  if (level >= 25) return '1579916266112811029';
  if (level >= 1) return '1579916337663451216';
  return null;
}

function levelRoleForLevel(level, settings) {
  // pick highest level role <= level
  const sorted = (settings.levelRoles || []).slice().sort((a,b)=>Number(a.level)-Number(b.level));
  let found = null;
  for (const r of sorted) if (Number(level) >= Number(r.level)) found = r.roleId;
  return found;
}

async function applyLevelRewards(member, oldLevel, newLevel, totalMessages) {
  const settings = getLevelSettings();
  const guild = member.guild;
  const { key, data } = getUserLevelData(guild.id, member.id);
  const rewardsGiven = new Set(data.rewardsGiven || []);

  const gainedLevels = [];
  for (let l = oldLevel + 1; l <= newLevel; l++) gainedLevels.push(l);
  if (!gainedLevels.length) return null;

  // Managed level roles only (do not touch other roles). Never remove permanent role.
  const levelRoleIds = new Set((settings.levelRoles || []).map(r => String(r.roleId)).filter(Boolean));
  const maxRoleId = settings.maxRoleId ? String(settings.maxRoleId) : null;
  const permanentRoleId = settings.permanentRoleId ? String(settings.permanentRoleId) : null;
  const displayOnlyStatusRole = String(config.roles?.status100DisplayOnly || '1579916413336813598');

  const targetLevelRole = levelRoleForLevel(newLevel, settings);
  for (const roleId of levelRoleIds) {
    if (targetLevelRole && roleId === String(targetLevelRole)) continue;
    if (member.roles.cache.has(roleId)) await member.roles.remove(roleId).catch(() => {});
  }
  if (targetLevelRole && !member.roles.cache.has(targetLevelRole)) {
    await member.roles.add(targetLevelRole).catch(() => {});
  }

  // MAX role: on reaching level 100 / 1600+ (and keep). Spec says "at completing level 100".
  const earnedMax = newLevel >= 100 || totalMessages >= 2844;
  if (earnedMax && maxRoleId && !member.roles.cache.has(maxRoleId)) {
    await member.roles.add(maxRoleId).catch(() => {});
  }

  // Permanent role at level 10+ (never removed)
  if (newLevel >= 10 && permanentRoleId && !member.roles.cache.has(permanentRoleId)) {
    await member.roles.add(permanentRoleId).catch(() => {});
  }

  // Never grant display-only status role
  if (member.roles.cache.has(displayOnlyStatusRole)) {
    // do not grant; if somehow present we leave it alone? better not remove unrelated management, but spec says "لا يتم منحها" only
  }

  let totalCoinsAdded = 0;
  for (const lvl of gainedLevels) {
    const rewardKey = `level:${lvl}`;
    if (rewardsGiven.has(rewardKey)) continue;
    const coins = coinRewardForLevel(lvl);
    if (coins > 0) {
      addCoins(guild.id, member.id, coins);
      totalCoinsAdded += coins;
    }
    rewardsGiven.add(rewardKey);
    await sendLevelUp(guild.client, member, lvl, coins, settings).catch(err => logger.error(`Level up announce failed: ${err.message}`));
  }

  data.level = newLevel;
  data.rewardsGiven = [...rewardsGiven];
  saveUserLevelData(key, data);
  return { totalCoinsAdded, gainedLevels };
}

async function sendLevelUp(client, member, level, coins, settings) {
  const guild = member.guild;
  const gifChannel = await fetchChannel(client, config.channels.levelUpGif);
  const embedChannel = await fetchChannel(client, config.channels.levelUpEmbed);

  // GIF
  let gifBuffer = null;
  try {
    gifBuffer = await generateLevelGif(member, level);
  } catch (err) {
    logger.error(`Level GIF generation failed: ${err.stack || err.message}`);
  }

  if (gifChannel && gifChannel.isTextBased()) {
    const payload = { allowedMentions: { parse: ['users'] } };
    if (gifBuffer) {
      const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle('LEVEL UP')
        .setDescription(`Level ${level}\n<@${member.id}>`)
        .setImage('attachment://levelup.gif');
      payload.embeds = [embed];
      payload.files = [new AttachmentBuilder(gifBuffer, { name: 'levelup.gif' })];
      payload.content = `<@${member.id}>`;
    } else {
      payload.content = `LEVEL UP\nLevel ${level}\n<@${member.id}>`;
    }
    await gifChannel.send(payload).catch(err => logger.warn(`Level GIF send failed: ${err.message}`));
  }

  // Level 10 special (text) in the same GIF announcement room (confirmed by user)
  if (Number(level) === 10 && gifChannel && gifChannel.isTextBased()) {
    await gifChannel.send({ content: 'Add *photo*', allowedMentions: { parse: [] } }).catch(() => {});
  }

  // Embed (separate room)
  if (embedChannel && embedChannel.isTextBased()) {
    const coinsEmoji = await resolveEmoji(client, config.emojis?.coins || '1570692209244635186');
    const statusIcon = await resolveEmoji(client, config.emojis?.statusIcon || '1579914554044059729');
    const levelRoleId = levelRoleForLevel(level, settings);
    const statusRoleId = statusRoleForLevel(level);

    const rewardsLines = [];
    if (levelRoleId) rewardsLines.push(`Level Role: <@&${levelRoleId}>`);
    if (settings.permanentRoleId && Number(level) === 10) rewardsLines.push(`Bonus: <@&${settings.permanentRoleId}>`);
    if (settings.maxRoleId && level >= 100) rewardsLines.push(`MAX: <@&${settings.maxRoleId}>`);
    rewardsLines.push(`Coins: +${coins} ${coinsEmoji}`);

    const statusLines = [];
    if (statusRoleId) statusLines.push(`${statusIcon} <@&${statusRoleId}>`);

    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .addFields(
        { name: 'Level Up', value: `Your Level Now: <@${member.id}>\nLevel: **${level}**`, inline: false },
        { name: 'Rewards', value: rewardsLines.join('\n') || '—', inline: false },
        { name: 'Status', value: statusLines.join('\n') || '—', inline: false },
      )
      .setTimestamp();
    await embedChannel.send({ content: `<@${member.id}>`, embeds: [embed], allowedMentions: { parse: ['users'] } }).catch(err => logger.warn(`Level embed send failed: ${err.message}`));
  }
}

async function handleTextXp(message) {
  const settings = getLevelSettings();
  if (!settings.enabled) return;
  if (!message.guild || !message.member || message.author.bot || message.webhookId) return;
  const { key, data } = getUserLevelData(message.guild.id, message.author.id);
  const now = Date.now();
  const cooldownMs = Math.max(0, Number(settings.textCooldownSeconds || 0)) * 1000;
  if (cooldownMs > 0 && now - Number(data.lastTextXpAt || 0) < cooldownMs) return;

  const oldLevel = Number(data.level || 0);
  data.messages = Number(data.messages || 0) + 1;
  data.xp = Number(data.xp || 0) + Math.max(0, Number(settings.textXpPerMessage || 0));
  data.lastTextXpAt = now;
  const newLevel = levelFromMessages(data.messages);
  data.level = Math.max(oldLevel, newLevel);
  saveUserLevelData(key, data);

  if (newLevel > oldLevel) {
    await applyLevelRewards(message.member, oldLevel, newLevel, data.messages);
  }
}

function formatBar(progress, size = 12) {
  const filled = Math.round(Math.max(0, Math.min(1, progress)) * size);
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, size - filled));
}

async function buildRankPayload(client, guild, user) {
  const settings = getLevelSettings();
  const member = await guild.members.fetch(user.id).catch(() => null);
  const { data } = getUserLevelData(guild.id, user.id);
  const totalMessages = Number(data.messages || 0);
  const info = nextLevelInfo(totalMessages);
  const coins = getCoins(guild.id, user.id).amount;
  const level = info.current;
  const nextReq = info.nextReq;
  const pct = Math.floor(info.progress * 100);
  const rankEmoji = await resolveEmoji(client, config.emojis?.rankTitle || '1579914578043863161');
  const coinsEmoji = await resolveEmoji(client, config.emojis?.coins || '1570692209244635186');
  const xpEmoji = await resolveEmoji(client, config.emojis?.xp || '1570692211018965092');
  const statusEmoji = await resolveEmoji(client, config.emojis?.status || '1570692207449473144');
  const voiceEmoji = await resolveEmoji(client, config.emojis?.voice || '1570692205553782814');

  let barEmoji = await resolveEmoji(client, config.emojis?.barYellow || '1579916337663451216');
  if (level >= 75) barEmoji = await resolveEmoji(client, config.emojis?.barPurple || '1579916413336813598');
  else if (level >= 50) barEmoji = await resolveEmoji(client, config.emojis?.barBlue || '1579916011975610399');
  else if (level >= 25) barEmoji = await resolveEmoji(client, config.emojis?.barGreen || '1579916266112811029');

  const bar = formatBar(info.progress, 12);
  const statusRoleId = statusRoleForLevel(level);
  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle(`${rankEmoji} ${member?.displayName || user.username}`)
    .setThumbnail(user.displayAvatarURL({ size: 256 }))
    .setDescription(`**Progress**\n${barEmoji} ${bar} \`${pct}%\`\n${xpEmoji} **${totalMessages}** / **${nextReq}**\nLevel: **${level}**`)
    .addFields(
      { name: `${coinsEmoji} Coins`, value: `${coins}`, inline: false },
      { name: `${xpEmoji} XP`, value: `${Number(data.xp || 0)}`, inline: false },
      { name: `${statusEmoji} Status`, value: statusRoleId ? `<@&${statusRoleId}>` : '-', inline: false },
      { name: `${voiceEmoji} Voice`, value: `${Math.floor(Number(data.voiceMs || 0) / 60000)}`, inline: false },
    )
    .setTimestamp();
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

async function handleRankMessage(message, client) {
  const settings = getLevelSettings();
  const content = (message.content || '').trim();
  if (content !== (settings.rankCommand || 'رانك')) return false;

  const rankRoomId = config.channels.rankRoom;
  if (!rankRoomId) return false;
  // Only in rank room.
  if (String(message.channelId) !== String(rankRoomId)) return false;

  const payload = await buildRankPayload(client, message.guild, message.author);
  await message.channel.send({ content: `<@${message.author.id}>`, ...payload, allowedMentions: { parse: ['users'] } }).catch(() => {});
  return true;
}

module.exports = {
  getLevelSettings,
  requiredMessagesForLevel,
  levelFromMessages,
  handleTextXp,
  handleRankMessage,
  buildRankPayload,
  getCoins,
  addCoins,
  setCoins,
  coinRewardForLevel,
  statusRoleForLevel,
  getUserLevelData,
  saveUserLevelData,
  applyLevelRewards,
};
