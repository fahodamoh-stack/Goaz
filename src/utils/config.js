'use strict';

const fs = require('fs');
const path = require('path');

const SNOWFLAKE = /^\d{15,25}$/;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * @typedef {Record<string, unknown>} JsonObject
 * @typedef {[label: string, value: unknown]} IdEntry
 */

/**
 * @param {unknown} v
 * @returns {v is JsonObject}
 */
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/**
 * @param {unknown} v
 * @returns {v is number}
 */
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * @param {unknown} v
 * @returns {boolean}
 */
const isSnowflakeLike = (v) => (typeof v === 'string' || typeof v === 'number') && SNOWFLAKE.test(String(v));

/**
 * @param {unknown} v
 * @returns {boolean}
 */
const hasValue = (v) => v !== undefined && v !== null && v !== '';

/**
 * @param {string} rootDir
 * @returns {unknown}
 */
function loadConfig(rootDir) {
  const file = path.join(rootDir, 'config.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * @param {JsonObject} config
 * @returns {Generator<IdEntry>}
 */
function* walkIds(config) {
  for (const key of ['channels', 'roles', 'emojis', 'sticker']) {
    const map = isObject(config[key]) ? config[key] : {};
    for (const [k, v] of Object.entries(map)) yield [`${key}.${k}`, v];
  }
  yield ['commandSuccessEmoji', config.commandSuccessEmoji];
  yield ['buyBotId', config.buyBotId];
  for (const key of ['autoroleId', 'botAutoroleId', 'allRoleId', 'pictureRoleId']) {
    if (hasValue(config[key])) yield [key, config[key]];
  }
  if (isObject(config.forum) && hasValue(config.forum.boosterRoleId))
    yield ['forum.boosterRoleId', config.forum.boosterRoleId];
  for (const [k, v] of Object.entries(isObject(config.ticketOptions) ? config.ticketOptions : {})) {
    if (!isObject(v)) continue;
    if (v.emoji) yield [`ticketOptions.${k}.emoji`, v.emoji];
    if (hasValue(v.roleId)) yield [`ticketOptions.${k}.roleId`, v.roleId];
    if (hasValue(v.mentionRoleId)) yield [`ticketOptions.${k}.mentionRoleId`, v.mentionRoleId];
    if (Array.isArray(v.roleIds)) {
      for (const [i, id] of v.roleIds.entries()) yield [`ticketOptions.${k}.roleIds[${i}]`, id];
    }
  }
  for (const [r, e] of Object.entries(isObject(config.reactionRoles) ? config.reactionRoles : {})) {
    yield [`reactionRoles.role.${r}`, r];
    yield [`reactionRoles.emoji.${r}`, e];
  }
  const shop = isObject(config.shop) ? config.shop : {};
  for (const r of Object.keys(isObject(shop.items) ? shop.items : {})) yield [`shop.items.${r}`, r];
  const games = isObject(config.games) ? config.games : {};
  if (Array.isArray(games.roles)) {
    for (const [i, entry] of games.roles.entries()) {
      if (!isObject(entry)) continue;
      yield [`games.roles[${i}].roleId`, entry.roleId];
      yield [`games.roles[${i}].emojiId`, entry.emojiId];
    }
  }
  if (isObject(config.roleImages)) {
    for (const key of Object.keys(isObject(config.roleImages.specialUsers) ? config.roleImages.specialUsers : {})) {
      yield [`roleImages.specialUsers.${key}`, key];
    }
    for (const key of Object.keys(isObject(config.roleImages.roles) ? config.roleImages.roles : {})) {
      yield [`roleImages.roles.${key}`, key];
    }
  }
  for (const key of ['badwordsExemptChannels', 'badwordsExemptUsers', 'imageAllowedChannels']) {
    if (Array.isArray(config[key])) {
      for (const [i, id] of config[key].entries()) yield [`${key}[${i}]`, id];
    }
  }
  const levelSystem = isObject(config.levelSystem) ? config.levelSystem : {};
  for (const [lv, r] of Object.entries(isObject(levelSystem.levelRoles) ? levelSystem.levelRoles : {}))
    yield [`levelSystem.levelRoles.${lv}`, r];
  if (Array.isArray(levelSystem.statusTiers)) {
    for (const t of levelSystem.statusTiers) {
      if (isObject(t)) yield [`levelSystem.statusTiers.${String(t.name)}`, t.roleId];
    }
  }
  const permissions = isObject(config.permissions) ? config.permissions : {};
  if (Array.isArray(permissions.roleManagerRoles)) {
    for (const r of permissions.roleManagerRoles) yield ['permissions.roleManagerRoles', r];
  }
  for (const k of ['coinsManagerRole', 'staffManagerRole', 'shopManagerRole']) {
    yield [`permissions.${k}`, permissions[k]];
  }

  // Security suite: every configured id must be a real snowflake too.
  const security = isObject(config.security) ? config.security : {};
  const whitelist = isObject(security.whitelist) ? security.whitelist : {};
  for (const key of ['users', 'roles']) {
    if (!Array.isArray(whitelist[key])) continue;
    for (const [i, id] of whitelist[key].entries()) yield [`security.whitelist.${key}[${i}]`, id];
  }
  const verification = isObject(security.verification) ? security.verification : {};
  for (const key of ['channelId', 'verifiedRoleId', 'unverifiedRoleId']) {
    if (hasValue(verification[key])) yield [`security.verification.${key}`, verification[key]];
  }
  for (const key of ['allowUsers', 'allowRoles']) {
    if (!Array.isArray(verification[key])) continue;
    for (const [i, id] of verification[key].entries()) yield [`security.verification.${key}[${i}]`, id];
  }
  const antilink = isObject(security.antilink) ? security.antilink : {};
  if (Array.isArray(antilink.exemptRoleIds)) {
    for (const [i, id] of antilink.exemptRoleIds.entries()) yield [`security.antilink.exemptRoleIds[${i}]`, id];
  }
  const honeypot = isObject(security.honeypot) ? security.honeypot : {};
  if (Array.isArray(honeypot.channelIds)) {
    for (const [i, id] of honeypot.channelIds.entries()) yield [`security.honeypot.channelIds[${i}]`, id];
  }
  const automod = isObject(security.automod) ? security.automod : {};
  if (hasValue(automod.alertChannelId)) yield ['security.automod.alertChannelId', automod.alertChannelId];
  const antiraid = isObject(security.antiraid) ? security.antiraid : {};
  if (Array.isArray(antiraid.lockChannelIds)) {
    for (const [i, id] of antiraid.lockChannelIds.entries()) yield [`security.antiraid.lockChannelIds[${i}]`, id];
  }
  const protection = isObject(config.protection) ? config.protection : {};
  if (Array.isArray(protection.whitelist)) {
    for (const [i, id] of protection.whitelist.entries()) yield [`protection.whitelist[${i}]`, id];
  }
  for (const key of ['antiNuke', 'antiRaid', 'antiSpam']) {
    const b = isObject(protection[key]) ? protection[key] : {};
    if (Array.isArray(b.whitelist)) {
      for (const [i, id] of b.whitelist.entries()) yield [`protection.${key}.whitelist[${i}]`, id];
    }
  }
  const antiNuke = isObject(protection.antiNuke) ? protection.antiNuke : {};
  if (Array.isArray(antiNuke.whitelistRoles)) {
    for (const [i, id] of antiNuke.whitelistRoles.entries()) yield [`protection.antiNuke.whitelistRoles[${i}]`, id];
  }
}

// TempVoice room types and roles: at most five types, each with a valid chat
// mode, limit and one of the bot's existing emojis.
/**
 * @param {JsonObject} config
 * @returns {string[]}
 */
function validateTempVoice(config) {
  const problems = [];
  const tv = isObject(config.tempVoice) ? config.tempVoice : {};
  const emojis = isObject(config.emojis) ? config.emojis : {};
  if (tv.logChannelId !== undefined && hasValue(tv.logChannelId) && !isSnowflakeLike(tv.logChannelId)) {
    problems.push(`tempVoice.logChannelId: "${tv.logChannelId}" is not a valid snowflake`);
  }
  for (const key of ['adminRoles', 'exemptRoles']) {
    if (tv[key] === undefined) continue;
    if (!Array.isArray(tv[key])) problems.push(`tempVoice.${key} must be an array`);
    else if (tv[key].some((id) => !isSnowflakeLike(id))) problems.push(`tempVoice.${key} holds a non-snowflake id`);
  }
  if (tv.types === undefined) return problems;
  if (!Array.isArray(tv.types)) {
    problems.push('tempVoice.types must be an array');
    return problems;
  }
  if (tv.types.length > 5) problems.push('tempVoice.types holds at most five room types');
  for (const [i, type] of tv.types.entries()) {
    const label = `tempVoice.types[${i}]`;
    if (!isObject(type)) {
      problems.push(`${label} must be an object`);
      continue;
    }
    if (!type.key) problems.push(`${label}.key is required`);
    if (type.emojiKey && !emojis[type.emojiKey]) {
      problems.push(`${label}.emojiKey "${type.emojiKey}" is not a configured emoji`);
    }
    if (hasValue(type.creationChannelId) && !isSnowflakeLike(type.creationChannelId)) {
      problems.push(`${label}.creationChannelId: "${type.creationChannelId}" is not a valid snowflake`);
    }
    if (type.defaults === undefined) continue;
    if (!isObject(type.defaults)) {
      problems.push(`${label}.defaults must be an object`);
      continue;
    }
    const d = type.defaults;
    if (d.chat !== undefined && !['open', 'locked', 'none'].includes(String(d.chat))) {
      problems.push(`${label}.defaults.chat must be open, locked or none`);
    }
    for (const key of ['limit', 'timeMinutes']) {
      if (d[key] === undefined) continue;
      if (!Number.isInteger(d[key]) || d[key] < 0 || d[key] > (key === 'limit' ? 99 : 10080)) {
        problems.push(`${label}.defaults.${key} is out of range`);
      }
    }
  }
  return problems;
}

/**
 * Returns a list of problems (empty = valid).
 * @param {unknown} config
 * @returns {string[]}
 */
function validateConfig(config) {
  /** @type {string[]} */
  const problems = [];
  if (!isObject(config)) return ['config must be an object'];

  for (const [label, id] of walkIds(config)) {
    if (!isSnowflakeLike(id)) problems.push(`${label}: "${id}" is not a valid snowflake`);
  }
  if (config.guildId !== '0' && !isSnowflakeLike(config.guildId)) problems.push('guildId must be "0" or a snowflake');
  if (config.superusers !== undefined) {
    if (!Array.isArray(config.superusers)) problems.push('superusers must be an array');
    else {
      config.superusers.forEach((id, i) => {
        if (!isSnowflakeLike(id)) problems.push(`superusers[${i}] must be a snowflake`);
      });
    }
  }
  if (typeof config.prefix !== 'string' || !config.prefix) problems.push('prefix is missing');
  if (config.activity !== undefined && typeof config.activity !== 'string') problems.push('activity must be a string');
  if (config.tempVoicePanelHidden !== undefined && typeof config.tempVoicePanelHidden !== 'boolean') {
    problems.push('tempVoicePanelHidden must be a boolean');
  }
  if (config.tempVoice !== undefined) {
    if (!isObject(config.tempVoice)) problems.push('tempVoice must be an object');
    else problems.push(...validateTempVoice(config));
  }

  /**
   * @param {string} label
   * @param {unknown} value
   * @param {boolean} [required]
   * @returns {boolean}
   */
  const needObject = (label, value, required = false) => {
    if (value === undefined || value === null) {
      if (required) problems.push(`${label} is missing`);
      return false;
    }
    if (!isObject(value)) {
      problems.push(`${label} must be an object`);
      return false;
    }
    return true;
  };
  /**
   * @param {string} label
   * @param {unknown} value
   * @param {boolean} [required]
   * @returns {boolean}
   */
  const needArray = (label, value, required = false) => {
    if (value === undefined || value === null) {
      if (required) problems.push(`${label} is missing`);
      return false;
    }
    if (!Array.isArray(value)) {
      problems.push(`${label} must be an array`);
      return false;
    }
    return true;
  };
  /**
   * @param {string} label
   * @param {unknown} obj
   * @param {readonly string[]} keys
   * @param {{ min?: number, integer?: boolean, max?: number }} [options]
   */
  const checkNumbers = (label, obj, keys, { min = 0, integer = false, max = Infinity } = {}) => {
    if (!isObject(obj)) return;
    for (const key of keys) {
      if (obj[key] === undefined) continue;
      const v = obj[key];
      const ok = integer
        ? isNumber(v) && Number.isInteger(v) && v >= min && v <= max
        : isNumber(v) && v >= min && v <= max;
      if (!ok)
        problems.push(
          `${label}.${key} must be a ${integer ? 'whole number' : 'number'} between ${min} and ${max === Infinity ? 'infinity' : max}`,
        );
    }
  };
  /**
   * @param {string} label
   * @param {unknown} obj
   * @param {readonly string[]} keys
   */
  const checkBooleans = (label, obj, keys) => {
    if (!isObject(obj)) return;
    for (const key of keys) {
      if (obj[key] !== undefined && typeof obj[key] !== 'boolean') problems.push(`${label}.${key} must be a boolean`);
    }
  };
  /**
   * @param {string} label
   * @param {unknown} obj
   * @param {readonly string[]} keys
   * @param {{ nonEmpty?: boolean }} [options]
   */
  const checkStrings = (label, obj, keys, { nonEmpty = false } = {}) => {
    if (!isObject(obj)) return;
    for (const key of keys) {
      if (obj[key] === undefined) continue;
      if (typeof obj[key] !== 'string' || (nonEmpty && !obj[key]))
        problems.push(`${label}.${key} must be a ${nonEmpty ? 'non-empty ' : ''}string`);
    }
  };

  for (const key of ['channels', 'roles', 'emojis', 'sticker']) needObject(key, config[key], true);
  needObject('reactionRoles', config.reactionRoles);
  needObject('permissions', config.permissions);
  needObject('cooldowns', config.cooldowns);
  needObject('shop', config.shop);
  needObject('ticketOptions', config.ticketOptions);
  needObject('tickets', config.tickets);
  needObject('games', config.games);
  needObject('roleImages', config.roleImages);
  needObject('welcome', config.welcome);
  needObject('levelUp', config.levelUp);
  needObject('rankCard', config.rankCard);
  needObject('voice', config.voice);
  needObject('assets', config.assets);
  needObject('forum', config.forum);

  // Array/list fields and simple collections.
  needArray('defaultBadwords', config.defaultBadwords);
  if (Array.isArray(config.defaultBadwords)) {
    config.defaultBadwords.forEach((word, i) => {
      if (typeof word !== 'string' || !word.trim()) problems.push(`defaultBadwords[${i}] must be a non-empty string`);
    });
  }
  for (const key of ['badwordsExemptChannels', 'badwordsExemptUsers', 'imageAllowedChannels']) {
    needArray(key, config[key]);
  }
  for (const key of ['badwordsAllowlist', 'badwordsContextWords']) {
    if (config[key] !== undefined) needArray(key, config[key]);
  }

  // Permissions.
  if (isObject(config.permissions)) {
    if (config.permissions.roleManagerRoles !== undefined && !Array.isArray(config.permissions.roleManagerRoles)) {
      problems.push('permissions.roleManagerRoles must be an array');
    }
  }

  // Security suite: shapes and enumerations only; the feature modules clamp the rest.
  if (config.security !== undefined) {
    if (!isObject(config.security)) {
      problems.push('security must be an object');
    } else {
      const security = config.security;
      if (security.whitelist !== undefined && !isObject(security.whitelist)) {
        problems.push('security.whitelist must be an object');
      }
      const verification = security.verification;
      if (verification !== undefined) {
        if (!isObject(verification)) {
          problems.push('security.verification must be an object');
        } else {
          if (verification.enabled !== undefined && typeof verification.enabled !== 'boolean') {
            problems.push('security.verification.enabled must be a boolean');
          }
          if (verification.mode !== undefined && !['button', 'captcha', 'passcode'].includes(verification.mode)) {
            problems.push('security.verification.mode must be one of button, captcha, passcode');
          }
          if (verification.timeoutAction !== undefined && !['kick', 'leave'].includes(verification.timeoutAction)) {
            problems.push('security.verification.timeoutAction must be kick or leave');
          }
          for (const key of ['allowUsers', 'allowRoles']) {
            if (verification[key] !== undefined && !Array.isArray(verification[key])) {
              problems.push(`security.verification.${key} must be an array`);
            }
          }
        }
      }
      const honeypot = security.honeypot;
      if (honeypot !== undefined) {
        if (!isObject(honeypot)) {
          problems.push('security.honeypot must be an object');
        } else {
          if (honeypot.action !== undefined && !['kick', 'ban'].includes(honeypot.action)) {
            problems.push('security.honeypot.action must be kick or ban');
          }
          if (honeypot.channelIds !== undefined && !Array.isArray(honeypot.channelIds)) {
            problems.push('security.honeypot.channelIds must be an array');
          }
        }
      }
      const antilink = security.antilink;
      if (antilink !== undefined) {
        if (!isObject(antilink)) {
          problems.push('security.antilink must be an object');
        } else {
          if (antilink.action !== undefined && !['delete', 'warn', 'timeout'].includes(antilink.action)) {
            problems.push('security.antilink.action must be one of delete, warn, timeout');
          }
          for (const key of ['extraDomains', 'allowDomains', 'exemptChannelIds', 'exemptRoleIds']) {
            if (antilink[key] !== undefined && !Array.isArray(antilink[key])) {
              problems.push(`security.antilink.${key} must be an array`);
            }
          }
          for (const key of ['allowGifs', 'allowTickets']) {
            if (antilink[key] !== undefined && typeof antilink[key] !== 'boolean') {
              problems.push(`security.antilink.${key} must be a boolean`);
            }
          }
        }
      }
      const beast = security.beast;
      if (beast !== undefined) {
        if (!isObject(beast)) {
          problems.push('security.beast must be an object');
        } else if (beast.action !== undefined && !['ban', 'kick', 'timeout'].includes(beast.action)) {
          problems.push('security.beast.action must be one of ban, kick, timeout');
        }
      }
      const automod = security.automod;
      if (automod !== undefined) {
        if (!isObject(automod)) {
          problems.push('security.automod must be an object');
        } else {
          if (automod.action !== undefined && !['block', 'timeout'].includes(automod.action)) {
            problems.push('security.automod.action must be block or timeout');
          }
          for (const key of ['keyword', 'mentions', 'links', 'profanity']) {
            if (automod[key] !== undefined && !isObject(automod[key])) {
              problems.push(`security.automod.${key} must be an object`);
            }
          }
        }
      }
      const antiraid = security.antiraid;
      if (antiraid !== undefined) {
        if (!isObject(antiraid)) {
          problems.push('security.antiraid must be an object');
        } else {
          if (
            antiraid.punishJoiners !== undefined &&
            !['kick', 'ban', 'timeout', 'none'].includes(antiraid.punishJoiners)
          ) {
            problems.push('security.antiraid.punishJoiners must be one of kick, ban, timeout, none');
          }
          if (antiraid.lockChannelIds !== undefined && !Array.isArray(antiraid.lockChannelIds)) {
            problems.push('security.antiraid.lockChannelIds must be an array');
          }
        }
      }
    }
  }

  // Protection: every switch and threshold has to be a real number/boolean so
  // a typo cannot silently disable the bot's defences.
  if (config.protection !== undefined) {
    if (!isObject(config.protection)) problems.push('protection must be an object');
    else {
      const p = config.protection;
      if (p.whitelist !== undefined) needArray('protection.whitelist', p.whitelist);
      for (const key of ['antiNuke', 'antiRaid', 'antiSpam', 'slashRateLimit']) {
        if (p[key] === undefined) continue;
        if (!isObject(p[key])) {
          problems.push(`protection.${key} must be an object`);
          continue;
        }
        checkBooleans(`protection.${key}`, p[key], ['enabled']);
      }
      const antiNuke = isObject(p.antiNuke) ? p.antiNuke : {};
      checkNumbers('protection.antiNuke', antiNuke, ['windowSeconds', 'punishCooldownSeconds'], {
        integer: true,
        min: 1,
      });
      if (antiNuke.thresholds !== undefined) {
        if (!isObject(antiNuke.thresholds)) problems.push('protection.antiNuke.thresholds must be an object');
        else {
          checkNumbers(
            'protection.antiNuke.thresholds',
            antiNuke.thresholds,
            ['ban', 'kick', 'channelDelete', 'roleDelete', 'webhookCreate', 'permissionChange', 'memberRoleChange'],
            { integer: true, min: 1 },
          );
        }
      }
      if (antiNuke.actions !== undefined) {
        if (!isObject(antiNuke.actions)) problems.push('protection.antiNuke.actions must be an object');
        else {
          checkBooleans('protection.antiNuke.actions', antiNuke.actions, [
            'unban',
            'restoreChannels',
            'restoreRoles',
            'deleteWebhooks',
            'revertPermissions',
            'stripRoles',
          ]);
        }
      }
      for (const key of ['whitelist', 'whitelistRoles']) {
        if (antiNuke[key] !== undefined) needArray(`protection.antiNuke.${key}`, antiNuke[key]);
      }
      const antiRaid = isObject(p.antiRaid) ? p.antiRaid : {};
      checkNumbers('protection.antiRaid', antiRaid, ['joins', 'windowSeconds', 'raidSeconds'], {
        integer: true,
        min: 1,
      });
      checkBooleans('protection.antiRaid', antiRaid, ['kickDuringRaid']);
      if (antiRaid.whitelist !== undefined) needArray('protection.antiRaid.whitelist', antiRaid.whitelist);
      const antiSpamBlock = isObject(p.antiSpam) ? p.antiSpam : {};
      checkNumbers(
        'protection.antiSpam',
        antiSpamBlock,
        ['limit', 'windowSeconds', 'burst', 'burstWindowSeconds', 'mentionLimit'],
        { integer: true, min: 1 },
      );
      checkNumbers('protection.antiSpam', antiSpamBlock, ['similarity'], { min: 0, max: 1 });
      const slashLimit = isObject(p.slashRateLimit) ? p.slashRateLimit : {};
      checkNumbers(
        'protection.slashRateLimit',
        slashLimit,
        ['limit', 'windowSeconds', 'commandLimit', 'commandWindowSeconds'],
        { integer: true, min: 1 },
      );
    }
  }

  // Cooldowns: every configured cooldown must be a finite non-negative number.
  if (isObject(config.cooldowns)) {
    for (const [key, value] of Object.entries(config.cooldowns)) {
      if (!isNumber(value) || value < 0) problems.push(`cooldowns.${key} must be a non-negative number`);
    }
  }

  // Ticket option cards.
  if (isObject(config.ticketOptions)) {
    for (const [key, option] of Object.entries(config.ticketOptions)) {
      if (!isObject(option)) {
        problems.push(`ticketOptions.${key} must be an object`);
        continue;
      }
      if (option.label !== undefined && typeof option.label !== 'string')
        problems.push(`ticketOptions.${key}.label must be a string`);
      if (option.emoji !== undefined && typeof option.emoji !== 'string')
        problems.push(`ticketOptions.${key}.emoji must be a string`);
      if (option.roleId !== undefined && !isSnowflakeLike(option.roleId))
        problems.push(`ticketOptions.${key}.roleId must be a snowflake`);
      if (option.mentionRoleId !== undefined && !isSnowflakeLike(option.mentionRoleId))
        problems.push(`ticketOptions.${key}.mentionRoleId must be a snowflake`);
      if (option.roleIds !== undefined) {
        if (!Array.isArray(option.roleIds)) problems.push(`ticketOptions.${key}.roleIds must be an array`);
        else {
          for (const [i, id] of option.roleIds.entries()) {
            if (!isSnowflakeLike(id)) problems.push(`ticketOptions.${key}.roleIds[${i}] must be a snowflake`);
          }
        }
      }
    }
  }
  if (isObject(config.tickets)) {
    checkBooleans('tickets', config.tickets, ['deleteOnClose']);
    checkNumbers('tickets', config.tickets, ['deleteDelaySeconds', 'autoDeleteAfterHours', 'reminderAfterHours']);
  }

  // Periodic cache sweep (memory hygiene on a small host).
  if (config.cacheSweep !== undefined) {
    if (!isObject(config.cacheSweep)) problems.push('cacheSweep must be an object');
    else {
      checkBooleans('cacheSweep', config.cacheSweep, [
        'enabled',
        'forceGc',
        'clearMessages',
        'pruneMembers',
        'clearPresence',
        'dropStaleTimers',
        'clearPerGuildCaches',
      ]);
      checkNumbers('cacheSweep', config.cacheSweep, ['intervalMinutes'], { min: 5, max: 1440, integer: true });
      checkNumbers('cacheSweep', config.cacheSweep, ['memberCacheLimit'], { min: 100, integer: true });
    }
  }

  // Shop prices.
  if (isObject(config.shop) && config.shop.items !== undefined) {
    if (!isObject(config.shop.items)) {
      problems.push('shop.items must be an object');
    } else {
      for (const [roleId, price] of Object.entries(config.shop.items)) {
        if (!isNumber(price) || price < 0) problems.push(`shop.items.${roleId} must be a non-negative number`);
      }
    }
  }

  // Games role/emoji pairs.
  if (isObject(config.games) && config.games.roles !== undefined) {
    if (!Array.isArray(config.games.roles)) {
      problems.push('games.roles must be an array');
    } else {
      config.games.roles.forEach((entry, i) => {
        if (!isObject(entry)) problems.push(`games.roles[${i}] must be an object`);
      });
    }
  }

  // Role images map.
  if (isObject(config.roleImages)) {
    checkStrings('roleImages', config.roleImages, ['defaultImage']);
    for (const field of ['specialUsers', 'roles']) {
      if (config.roleImages[field] === undefined) continue;
      if (!isObject(config.roleImages[field])) {
        problems.push(`roleImages.${field} must be an object`);
        continue;
      }
      for (const [id, file] of Object.entries(config.roleImages[field])) {
        if (typeof file !== 'string' || !file.trim())
          problems.push(`roleImages.${field}.${id} must be a non-empty string`);
      }
    }
  }

  // Level system.
  if (config.levelSystem !== undefined && !isObject(config.levelSystem)) {
    problems.push('levelSystem must be an object');
  }
  // One XP curve: levelSystem.curve.scale drives xp = scale × L × (L + 1).
  const curveValue = isObject(config.levelSystem) ? config.levelSystem.curve : undefined;
  if (!isObject(curveValue) || !isNumber(curveValue.scale) || curveValue.scale <= 0) {
    problems.push('levelSystem.curve.scale must be a positive number');
  }
  if (isObject(config.levelSystem)) {
    const ls = config.levelSystem;
    checkBooleans('levelSystem', ls, ['enabled', 'voiceXpEnabled']);
    checkNumbers('levelSystem', ls, [
      'textXpPerMessage',
      'textCooldownSeconds',
      'voiceXpPerMinute',
      'voiceMinSessionSeconds',
      'voiceXpCooldownSeconds',
      'xpSpeed',
      'maxLevel',
      'permanentRoleLevel',
      'maxRoleLevel',
    ]);
    if (ls.xpRules !== undefined) {
      if (!isObject(ls.xpRules)) problems.push('levelSystem.xpRules must be an object');
      else checkNumbers('levelSystem.xpRules', ls.xpRules, ['minChars', 'dailyMessageCap']);
    }
    if (ls.levelRoles !== undefined) {
      if (!isObject(ls.levelRoles)) problems.push('levelSystem.levelRoles must be an object');
      else {
        for (const level of Object.keys(ls.levelRoles)) {
          if (!/^\d+$/.test(level))
            problems.push(`levelSystem.levelRoles.${level}: level must be a non-negative integer`);
        }
      }
    }
    if (ls.rewardTiers !== undefined) {
      if (!Array.isArray(ls.rewardTiers)) problems.push('levelSystem.rewardTiers must be an array');
      else {
        ls.rewardTiers.forEach((tier, i) => {
          if (!isObject(tier)) {
            problems.push(`levelSystem.rewardTiers[${i}] must be an object`);
            return;
          }
          for (const key of ['min', 'max', 'coins']) {
            if (!isNumber(tier[key]) || tier[key] < 0)
              problems.push(`levelSystem.rewardTiers[${i}].${key} must be a non-negative number`);
          }
        });
      }
    }
    if (ls.statusTiers !== undefined) {
      if (!Array.isArray(ls.statusTiers)) problems.push('levelSystem.statusTiers must be an array');
      else {
        ls.statusTiers.forEach((tier, i) => {
          if (!isObject(tier)) {
            problems.push(`levelSystem.statusTiers[${i}] must be an object`);
            return;
          }
          for (const key of ['min', 'max']) {
            if (!isNumber(tier[key]) || tier[key] < 0)
              problems.push(`levelSystem.statusTiers[${i}].${key} must be a non-negative number`);
          }
          if (typeof tier.name !== 'string' || !tier.name)
            problems.push(`levelSystem.statusTiers[${i}].name must be a non-empty string`);
          const tierColor = tier.color;
          if (tierColor !== undefined) {
            const isNum = isNumber(tierColor) && Number.isInteger(tierColor) && tierColor >= 0 && tierColor <= 0xffffff;
            if (!isNum && !(typeof tierColor === 'string' && HEX_COLOR.test(tierColor))) {
              problems.push(`levelSystem.statusTiers[${i}].color must be a #rrggbb color`);
            }
          }
        });
      }
    }
    if (ls.barBands !== undefined) {
      if (!Array.isArray(ls.barBands)) problems.push('levelSystem.barBands must be an array');
      else {
        ls.barBands.forEach((band, i) => {
          if (!isObject(band)) {
            problems.push(`levelSystem.barBands[${i}] must be an object`);
            return;
          }
          for (const key of ['minPct', 'maxPct']) {
            if (!isNumber(band[key]) || band[key] < 0 || band[key] > 100)
              problems.push(`levelSystem.barBands[${i}].${key} must be a number between 0 and 100`);
          }
          if (typeof band.file !== 'string' || !band.file)
            problems.push(`levelSystem.barBands[${i}].file must be a non-empty string`);
          if (band.fallbackFill !== undefined) {
            const fill = band.fallbackFill;
            const ok =
              Array.isArray(fill) && fill.length === 3 && fill.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
            if (!ok) problems.push(`levelSystem.barBands[${i}].fallbackFill must be [r, g, b] bytes`);
          }
        });
      }
    }
    if (ls.barTrackFallback !== undefined) {
      const track = ls.barTrackFallback;
      const ok =
        Array.isArray(track) && track.length === 3 && track.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
      if (!ok) problems.push('levelSystem.barTrackFallback must be [r, g, b] bytes');
    }
  }

  // Rendering / media config blocks.
  if (isObject(config.welcome)) {
    checkBooleans('welcome', config.welcome, ['enabled']);
    checkStrings('welcome', config.welcome, ['text', 'subtitle']);
    checkNumbers('welcome', config.welcome, [
      'cooldownSeconds',
      'width',
      'height',
      'centerX',
      'centerY',
      'avatarSize',
      'avatarFetchSize',
      'bounceAmplitude',
      'frames',
      'delayMs',
      'quality',
    ]);
  }
  if (isObject(config.levelUp)) {
    checkNumbers('levelUp', config.levelUp, ['frames', 'delayMs', 'quality', 'width', 'height', 'waveAmplitude']);
  }
  if (isObject(config.rankCard)) {
    checkStrings('rankCard', config.rankCard, ['background']);
    checkNumbers('rankCard', config.rankCard, ['width', 'height', 'gifFrames', 'gifDelayMs']);
  }
  if (isObject(config.voice)) {
    checkNumbers('voice', config.voice, ['watchdogMs', 'retryMs', 'joinTimeoutMs']);
  }
  if (isObject(config.assets)) {
    checkStrings('assets', config.assets, [
      'dir',
      'levelUpBackground',
      'shopBanner',
      'ticketPanel',
      'welcomeBackground',
    ]);
    if (config.assets.fonts !== undefined) {
      if (!isObject(config.assets.fonts)) problems.push('assets.fonts must be an object');
      else {
        for (const [name, file] of Object.entries(config.assets.fonts)) {
          if (typeof file !== 'string' || !file) problems.push(`assets.fonts.${name} must be a non-empty string`);
        }
      }
    }
    if (config.assets.bars !== undefined) {
      if (!Array.isArray(config.assets.bars)) problems.push('assets.bars must be an array');
      else
        config.assets.bars.forEach((file, i) => {
          if (typeof file !== 'string' || !file) problems.push(`assets.bars[${i}] must be a non-empty string`);
        });
    }
  }
  if (isObject(config.forum) && config.forum.color !== undefined) {
    const forumColor = config.forum.color;
    if (!isNumber(forumColor) || !Number.isInteger(forumColor) || forumColor < 0 || forumColor > 0xffffff) {
      problems.push('forum.color must be an integer color between 0 and 0xffffff');
    }
  }

  const style = config.embedStyle;
  if (style !== undefined) {
    if (!isObject(style)) {
      problems.push('embedStyle must be an object');
    } else {
      for (const key of ['branding', 'footer']) {
        if (style[key] !== undefined && typeof style[key] !== 'string')
          problems.push(`embedStyle.${key} must be a string`);
      }
      if (style.colors !== undefined) {
        if (!isObject(style.colors)) {
          problems.push('embedStyle.colors must be an object');
        } else {
          for (const [name, value] of Object.entries(style.colors)) {
            const isColorNumber =
              typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffff;
            const isHex = typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
            if (!isColorNumber && !isHex)
              problems.push(`embedStyle.colors.${name}: "${value}" must be a #rrggbb hex color`);
          }
        }
      }
      if (style.emojis !== undefined) {
        if (!isObject(style.emojis)) {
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
