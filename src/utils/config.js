'use strict';

const fs = require('fs');
const path = require('path');

const SNOWFLAKE = /^\d{15,25}$/;

function loadConfig(rootDir) {
  const file = path.join(rootDir, 'config.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function* walkIds(config) {
  for (const [k, v] of Object.entries(config.channels || {})) yield [`channels.${k}`, v];
  for (const [k, v] of Object.entries(config.roles || {})) yield [`roles.${k}`, v];
  for (const [k, v] of Object.entries(config.emojis || {})) yield [`emojis.${k}`, v];
  for (const [k, v] of Object.entries(config.sticker || {})) yield [`sticker.${k}`, v];
  yield ['commandSuccessEmoji', config.commandSuccessEmoji];
  yield ['buyBotId', config.buyBotId];
  for (const [k, v] of Object.entries(config.ticketOptions || {})) {
    if (v && v.emoji) yield [`ticketOptions.${k}.emoji`, v.emoji];
  }
  for (const [r, e] of Object.entries(config.reactionRoles || {})) {
    yield [`reactionRoles.role.${r}`, r];
    yield [`reactionRoles.emoji.${r}`, e];
  }
  for (const r of Object.keys(config.shop?.items || {})) yield [`shop.items.${r}`, r];
  for (const [lv, r] of Object.entries(config.levelSystem?.levelRoles || {})) yield [`levelSystem.levelRoles.${lv}`, r];
  for (const t of config.levelSystem?.statusTiers || []) yield [`levelSystem.statusTiers.${t.name}`, t.roleId];
  for (const r of config.permissions?.roleManagerRoles || []) yield ['permissions.roleManagerRoles', r];
  for (const k of ['coinsManagerRole', 'staffManagerRole', 'shopManagerRole']) yield [`permissions.${k}`, config.permissions?.[k]];
}

// Returns a list of problems (empty = valid).
function validateConfig(config) {
  const problems = [];
  for (const [label, id] of walkIds(config)) {
    if (!SNOWFLAKE.test(String(id))) problems.push(`${label}: "${id}" is not a valid snowflake`);
  }
  if (config.guildId !== '0' && !SNOWFLAKE.test(String(config.guildId))) problems.push('guildId must be "0" or a snowflake');
  if (typeof config.prefix !== 'string' || !config.prefix) problems.push('prefix is missing');
  if (!config.levelSystem?.milestones?.length) problems.push('levelSystem.milestones is missing');
  const style = config.embedStyle;
  if (style !== undefined) {
    if (!style || typeof style !== 'object' || Array.isArray(style)) {
      problems.push('embedStyle must be an object');
    } else {
      for (const key of ['branding', 'footer']) {
        if (style[key] !== undefined && typeof style[key] !== 'string') problems.push(`embedStyle.${key} must be a string`);
      }
      if (style.colors !== undefined) {
        if (!style.colors || typeof style.colors !== 'object' || Array.isArray(style.colors)) {
          problems.push('embedStyle.colors must be an object');
        } else {
          for (const [name, value] of Object.entries(style.colors)) {
            const isNumber = typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffff;
            const isHex = typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
            if (!isNumber && !isHex) problems.push(`embedStyle.colors.${name}: "${value}" must be a #rrggbb hex color`);
          }
        }
      }
      if (style.emojis !== undefined) {
        if (!style.emojis || typeof style.emojis !== 'object' || Array.isArray(style.emojis)) {
          problems.push('embedStyle.emojis must be an object');
        } else {
          for (const [name, value] of Object.entries(style.emojis)) {
            if (typeof value !== 'string') problems.push(`embedStyle.emojis.${name} must be a string`);
          }
        }
      }
    }
  }
  return problems;
}

module.exports = { loadConfig, validateConfig, SNOWFLAKE };
