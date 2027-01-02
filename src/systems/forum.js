'use strict';

const { EmbedBuilder } = require('discord.js');
const { resolveEmojiText } = require('../utils/emoji');
const { hexToRgb } = require('../utils/draw');
const { warn } = require('../utils/errors');
const { canSelfAssignRole } = require('../utils/permissions');
const { dayKey, utcDayKey } = require('./xpRules');

const DAY_MS = 24 * 3600 * 1000;

const CATCH_UP_WINDOW_MS = 24 * 3600 * 1000;
const POST_REWARD_COINS = 5000;
// A member can open as many threads as they like, so the post reward is capped
// per member per day (config: forum.postRewardDailyCap, default two posts).
// Without a cap a single member can mint unlimited coins by opening threads
// and buy every shop role for free.
const POST_REWARD_DAILY_CAP = 10000;

function postReward(app, guildId, userId, now = Date.now()) {
  const configured = app.config.forum?.postRewardDailyCap;
  const cap = Math.max(0, Math.floor(Number(configured === undefined ? POST_REWARD_DAILY_CAP : configured) || 0));
  const today = dayKey(now);
  // The daily counter moved from the UTC day to the Cairo day. A reward paid
  // under the old boundary less than a day ago still counts, held until 24h
  // after it, so the change neither doubles the cap nor costs a day.
  const lastPath = `forumPostRewardsAt.${guildId}.${userId}`;
  const last = app.store.getPath(lastPath) || null;
  if (last && last.day === utcDayKey(now) && last.day !== today && now - Number(last.at) < DAY_MS) return 0;
  const path = `forumPostRewards.${guildId}.${userId}.${today}`;
  const used = Math.max(0, Math.floor(Number(app.store.getPath(path, 0)) || 0));
  const grant = Math.max(0, Math.min(POST_REWARD_COINS, cap - used));
  if (grant > 0) {
    app.store.setPath(path, used + grant);
    app.store.setPath(lastPath, { day: today, at: now });
  }
  return grant;
}

async function resolveOwnerId(thread) {
  if (thread.ownerId) return thread.ownerId;
  if (thread.member?.id) return thread.member.id;
  try {
    if (typeof thread.fetchOwner === 'function') {
      const owner = await thread.fetchOwner();
      if (owner?.id) return owner.id;
    }
  } catch (_) {
    /* fall through */
  }
  try {
    if (typeof thread.fetchStarterMessage === 'function') {
      const starter = await thread.fetchStarterMessage();
      if (starter?.author?.id) return starter.author.id;
    }
  } catch (_) {
    /* fall through */
  }
  return null;
}

// Grants the configured booster role to the post owner.
// Returns 'granted' (newly added), 'already', 'failed', or 'none' (no member/role).
async function grantBoosterRole(app, guild, member, ownerId) {
  const roleId = app.config.forum?.boosterRoleId || app.config.roles?.boosterReward;
  if (!roleId || !member) return 'none';
  if (member.roles.cache.has(roleId)) return 'already';
  const roleObj = guild?.roles?.cache?.get(roleId);
  if (!roleObj) {
    warn('forum', `booster role ${roleId} was not found in this server; cannot grant it`);
    return 'failed';
  }
  if (roleObj.managed) {
    warn(
      'forum',
      `booster role ${roleId} is managed by Discord and cannot be granted; configure a custom role in forum.boosterRoleId`,
    );
    return 'failed';
  }
  // Never auto-grant a protected/staff role (Administrator, ManageRoles, ...)
  // from configuration; the bot hierarchy must also allow it.
  const allowed = canSelfAssignRole(app, guild, roleObj);
  if (!allowed.ok) {
    warn('forum', `booster role ${roleId} was not granted: ${allowed.reason}`);
    return 'failed';
  }
  try {
    await member.roles.add(roleId, 'Forum post thanks');
    console.log(`[forum] granted booster role ${roleId} to ${ownerId}`);
    return 'granted';
  } catch (err) {
    warn('forum', `could not grant booster role ${roleId} to ${ownerId}`, err);
    return 'failed';
  }
}

// Thanks the owner of every new post in the forum channel (once per thread):
// mentions them, hands them the booster role ("اتفضل @رول"), explains the ×2 XP
// boost, pays 5000 coins for the post and raises them to level 10 — all spelled
// out in one embed styled like the level-up announcement.
async function handleThreadCreate(app, thread) {
  if (!thread || String(thread.parentId) !== String(app.settings.channel('forumThanks'))) return false;
  if (thread.id && app.store.getPath(`forumThanked.${thread.id}`)) return false;
  try {
    const ownerId = await resolveOwnerId(thread);
    if (!ownerId) return false;
    const guild = thread.guild;
    const boosterRoleId = app.config.forum?.boosterRoleId || app.config.roles?.boosterReward;
    const member = guild?.members?.cache?.get(ownerId) || (await guild?.members.fetch(ownerId).catch(() => null));
    const roleState = await grantBoosterRole(app, guild, member, ownerId);

    // Post reward: 5000 coins (capped per member per day), and raise the
    // poster to at least level 10.
    const coinReward = postReward(app, guild.id, ownerId);
    if (coinReward > 0) app.coins.add(guild.id, ownerId, coinReward);
    const rec = app.levels.user(guild.id, ownerId);
    const beforeLevel = app.levels.math.levelFromXp(rec.xp || 0);
    let finalLevel = beforeLevel;
    let raisedTo10 = false;
    let levelResult = null;
    if (beforeLevel < 10) {
      rec.xp = Math.max(Number(rec.xp) || 0, app.levels.math.xpForLevel(10));
      app.levels.save(guild.id, ownerId, rec);
      if (member) levelResult = await app.levels.applyLevelRewards(guild, member);
      finalLevel = levelResult?.level ?? app.levels.math.levelFromXp(rec.xp);
      raisedTo10 = finalLevel >= 10;
    }

    // Owner's own emoji first (unchanged look), then the configured key so a
    // deleted/renamed emoji never leaves a broken raw id in the message.
    let emoji = await resolveEmojiText(app.client, '1570818868098637945', thread.guild);
    if (!emoji) emoji = await resolveEmojiText(app.client, app.config.emojis.forumPostThanks, thread.guild);
    if (!emoji) emoji = '<:e:1570818868098637945>';
    const coinsEmoji = await resolveEmojiText(app.client, app.config.emojis.coins, thread.guild);
    const statusEmoji = await resolveEmojiText(app.client, app.config.emojis.statusIcon, thread.guild);
    const tier = app.levels.math.statusTier(finalLevel);
    const thanked = (app.store.data && app.store.data.forumThanked) || {};
    const postCount = Object.keys(thanked).filter((k) => thanked[k]).length + 1;

    const lines = [`Thanks for the boost, <@${ownerId}>${emoji ? ` ${emoji}` : ''}`];
    lines.push(`Because of you we are at ${postCount} boosts`);
    if (roleState === 'granted' || roleState === 'already') {
      lines.push(`Here is <@&${boosterRoleId}>`);
      lines.push('You level up faster now! Your XP is doubled');
    }

    const rewardLines = [
      coinReward > 0
        ? `Coins: +${coinReward} ${coinsEmoji}`.trim()
        : `Coins: +0 ${coinsEmoji} (daily post reward already claimed)`.trim(),
    ];
    if (raisedTo10) rewardLines.push('Reached Level 10');
    if (levelResult?.rewards?.levelRole) rewardLines.push(`Level Role: <@&${levelResult.rewards.levelRole}>`);
    if (levelResult?.rewards?.bonus) rewardLines.push(`Bonus: <@&${app.settings.role('levelPermanent')}>`);

    const embed = new EmbedBuilder()
      .setColor(hexToRgb(tier.color).reduce((a, c) => a * 256 + c, 0))
      .setDescription(lines.join('\n'))
      .addFields(
        { name: 'Level up', value: `Your Level Now: <@${ownerId}>\nLevel: **${finalLevel}**`, inline: false },
        { name: 'Rewards', value: rewardLines.join('\n'), inline: false },
        { name: 'Status', value: `${statusEmoji} <@&${tier.roleId}>`.trim(), inline: false },
      );
    await thread.send({ content: `<@${ownerId}>`, embeds: [embed], allowedMentions: { users: [ownerId] } });
    if (thread.id) app.store.setPath(`forumThanked.${thread.id}`, Date.now());
    console.log(`[forum] thanks sent to ${ownerId} in thread ${thread.id}`);
    return true;
  } catch (err) {
    warn('forum', 'could not send forum thanks', err);
    return false;
  }
}

// On startup, thank owners of posts created while the bot was offline (last 24h),
// skipping anything already thanked so restarts never repeat a message.
async function catchUpForumThanks(app) {
  try {
    const forumId = app.settings.channel('forumThanks');
    if (!forumId) return 0;
    const forum =
      app.client.channels.cache.get(forumId) || (await app.client.channels.fetch(forumId).catch(() => null));
    if (!forum || typeof forum.threads?.fetchActive !== 'function') return 0;
    const { threads } = await forum.threads.fetchActive();
    const cutoff = Date.now() - CATCH_UP_WINDOW_MS;
    let sent = 0;
    for (const thread of threads.values()) {
      if (!thread.createdTimestamp || thread.createdTimestamp < cutoff) continue;
      if (app.store.getPath(`forumThanked.${thread.id}`)) continue;
      if (await handleThreadCreate(app, thread)) sent += 1;
    }
    if (sent) console.log(`[forum] sent ${sent} belated thanks message(s) for posts made while offline`);
    return sent;
  } catch (err) {
    warn('forum', 'catch-up thanks failed', err);
    return 0;
  }
}

module.exports = { handleThreadCreate, catchUpForumThanks, postReward };
