'use strict';

// Text payloads for the rank card and the level-up announcement.
//
// The canvas card stays the default path; this module is the switchable text
// path beside it, so the same numbers can be posted as an embed without
// touching src/systems/rankCard.js or src/systems/levelUp.js. Every value comes
// from live guild config and the member's own record; when a value is missing
// the field says so instead of inventing one.
const { EmbedBuilder } = require('discord.js');

const NOT_SET = 'مش متظبط';

// Numbers go through one formatter so every surface prints them the same way.
function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString('en-US') : NOT_SET;
}

function roleName(guild, roleId) {
  if (!roleId) return NOT_SET;
  const role = guild?.roles?.cache?.get(String(roleId));
  return role?.name || NOT_SET;
}

function configuredRoleName(app, guild, key) {
  const roleId = app?.settings?.roles?.[key] || app?.config?.roles?.[key];
  return roleName(guild, roleId);
}

// What the rank surface shows, in one fixed order: who, level, tier, XP,
// voice points, ranking.
function rankFields({ member, level, tier, xp, xpNext, voicePoints, rankText }) {
  const name = member?.displayName || member?.user?.username || NOT_SET;
  const handle = member?.user?.username ? ` (@${member.user.username})` : '';
  const fields = [
    { name: 'العضو', value: `**${name}**${handle}`, inline: false },
    { name: 'المستوى', value: level === undefined || level === null ? NOT_SET : String(level), inline: true },
    { name: 'الرتبة', value: tier || NOT_SET, inline: true },
  ];
  const xpLine =
    xpNext === undefined || xpNext === null ? `${num(xp)} خبرة` : `${num(xp)} / ${num(xpNext)} · ${Math.round((Number(xp) / Number(xpNext || 1)) * 100)}%`;
  fields.push({ name: 'الخبرة', value: xpLine, inline: false });
  if (voicePoints !== undefined && voicePoints !== null) {
    fields.push({ name: 'نقاط الصوت', value: num(voicePoints), inline: true });
  }
  if (rankText) fields.push({ name: 'الترتيب', value: rankText, inline: true });
  return fields;
}

function buildRankEmbed(app, data) {
  const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle('رانك');
  embed.addFields(...rankFields(data));
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

function buildLevelUpEmbed(app, { member, level, tier, xp, xpNext, grantedRoleId, guild }) {
  const fields = rankFields({ member, level, tier, xp, xpNext });
  if (grantedRoleId) {
    const name = roleName(guild, grantedRoleId);
    fields.push({ name: 'الرتبة الجديدة', value: name === NOT_SET ? NOT_SET : `<@&${grantedRoleId}>`, inline: false });
  }
  const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle('لفل جديد').addFields(...fields);
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

// The switch: 'embed' posts the text payload, anything else keeps the card.
function rankSurfaceMode(app) {
  return String(app?.settings?.rankSurface || app?.config?.rankSurface || 'card').toLowerCase();
}

function levelUpSurfaceMode(app) {
  return String(app?.settings?.levelUpSurface || app?.config?.levelUpSurface || 'card').toLowerCase();
}

module.exports = {
  buildRankEmbed,
  buildLevelUpEmbed,
  rankSurfaceMode,
  levelUpSurfaceMode,
  rankFields,
  NOT_SET,
  num,
  configuredRoleName,
};
