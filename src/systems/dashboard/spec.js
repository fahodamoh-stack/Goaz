'use strict';

const { LOG_KEYS } = require('../../utils/settings');
const { getAt, setAt } = require('./overrides');
const { setAvatar, setUsername, setNickname, storedNickname, USERNAME_RE } = require('../botIdentity');

// Every setting the dashboard can change, grouped into the cards the owner
// asked for. An entry is data: how to read it, how to write it and what counts
// as valid. Config entries write through Overrides (persisted on top of
// config.json); store entries write straight to the database (log channels,
// the bad-word master switch, music settings).
const SNOWFLAKE = /^\d{15,25}$/;

const SECTIONS = [
  { id: 'welcome', title: 'Welcome', blurb: 'Join cards, welcome rooms, greeting text and timings.' },
  { id: 'logs', title: 'Logs', blurb: 'Where each log category goes and whether it is on.' },
  { id: 'protection', title: 'Protection', blurb: 'Superusers, staff roles, the bad-word filter and warns.' },
  { id: 'economy', title: 'Economy', blurb: 'Coin rewards per level band and the coin manager role.' },
  { id: 'levels', title: 'Levels', blurb: 'XP rates, level roles, the rank room and level-up cards.' },
  { id: 'shop', title: 'Shop', blurb: 'Shop roles and their prices.' },
  { id: 'music', title: 'Music', blurb: 'Music rooms, volume, DJ role and the voice keep-alive.' },
  { id: 'tickets', title: 'Tickets', blurb: 'Ticket rooms, options, auto-delete and reminders.' },
  { id: 'autoroles', title: 'Autoroles', blurb: 'Join roles, self-service colour roles and game roles.' },
  { id: 'general', title: 'General', blurb: 'Prefix, presence, cooldowns and the embed branding.' },
  { id: 'bot', title: 'Bot', blurb: 'Username, avatar and the nickname in this server.' },
];

function guildOf(app) {
  const guilds = app?.client?.guilds?.cache;
  if (!guilds) return null;
  return guilds.get?.(app.guildId) || (typeof guilds.first === 'function' ? guilds.first() : null) || null;
}

const SECTION_BY_CHANNEL = {
  firstWelcome: 'welcome',
  gifWelcome: 'welcome',
  chat: 'welcome',
  logCategory: 'logs',
  badwordLogs: 'logs',
  ticketPanel: 'tickets',
  ticketCategory: 'tickets',
  voice247: 'music',
  tempVoiceCreator: 'music',
  tempVoicePanel: 'music',
  rankRoom: 'levels',
  levelUpGif: 'levels',
  levelUpEmbed: 'levels',
};

const LOG_ROUTE_SET = new Set(LOG_KEYS);

const WORDS = {
  id: 'ID',
  ids: 'IDs',
  xp: 'XP',
  gif: 'GIF',
  vc: 'voice',
  dj: 'DJ',
  tv: 'temp voice',
};

/** "firstWelcome" -> "First welcome", "levelUpGif" -> "Level up GIF". */
function humanize(key) {
  const words = String(key || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_.]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const out = words.map((w) => WORDS[w.toLowerCase()] || w);
  const first = out[0] || '';
  out[0] = first.charAt(0).toUpperCase() + first.slice(1);
  return out.join(' ');
}

function isSnowflake(value) {
  return typeof value === 'string' && SNOWFLAKE.test(value);
}

function channelEntry(name, section) {
  const path = `channels.${name}`;
  return {
    key: path,
    section,
    label: humanize(name),
    kind: 'channel',
    path,
    hint: 'Pick a room',
    read: (app) => getAt(app.config, path),
    write: (app, value) => setAt(app.config, path, value),
    validate: (value) => isSnowflake(value),
    invalidReason: 'Pick a room from the list.',
  };
}

function roleEntry(path, section, label) {
  return {
    key: path,
    section,
    label: label || humanize(path.split('.').pop()),
    kind: 'role',
    path,
    hint: 'Pick a role',
    read: (app) => getAt(app.config, path),
    write: (app, value) => setAt(app.config, path, value),
    validate: (value) => isSnowflake(value),
    invalidReason: 'Pick a role from the list.',
  };
}

function boolEntry(path, section, label) {
  return {
    key: path,
    section,
    label: label || humanize(path.split('.').pop()),
    kind: 'bool',
    path,
    read: (app) => getAt(app.config, path) !== false,
    write: (app, value) => setAt(app.config, path, value),
    validate: (value) => typeof value === 'boolean',
    invalidReason: 'That switch is on or off.',
  };
}

function numberEntry(path, section, { label, min = 0, max = 1000000, integer = true } = {}) {
  return {
    key: path,
    section,
    label: label || humanize(path.split('.').pop()),
    kind: 'number',
    path,
    min,
    max,
    integer,
    hint: `${min}–${max}`,
    read: (app) => getAt(app.config, path),
    write: (app, value) => setAt(app.config, path, value),
    validate: (value) => {
      const n = Number(value);
      if (!Number.isFinite(n) || n < min || n > max) return false;
      return integer ? Number.isInteger(n) : true;
    },
    invalidReason: `Use a ${integer ? 'whole number' : 'number'} between ${min} and ${max}.`,
  };
}

function textEntry(path, section, { label, maxLen = 200 } = {}) {
  return {
    key: path,
    section,
    label: label || humanize(path.split('.').pop()),
    kind: 'text',
    path,
    maxLen,
    hint: `up to ${maxLen} characters`,
    read: (app) => getAt(app.config, path),
    write: (app, value) => setAt(app.config, path, value),
    validate: (value) => typeof value === 'string' && value.length > 0 && value.length <= maxLen,
    invalidReason: `Write 1 to ${maxLen} characters.`,
  };
}

function listEntry({ key, section, label, path, kind, validateItem, invalidReason, maxItems = 50 }) {
  return {
    key,
    section,
    label,
    kind,
    path,
    maxItems,
    read: (app) => {
      const value = getAt(app.config, path);
      return Array.isArray(value) ? value : [];
    },
    write: (app, value) => setAt(app.config, path, value),
    validate: (value) => {
      if (!Array.isArray(value) || value.length > maxItems) return false;
      return value.every((item) => validateItem(item));
    },
    invalidReason,
  };
}

function storeBool({ key, section, label, store, fallback = true }) {
  return {
    key,
    section,
    label,
    kind: 'bool',
    store,
    read: (app) => {
      const value = app.store.getPath(store);
      return typeof value === 'boolean' ? value : fallback;
    },
    validate: (value) => typeof value === 'boolean',
    invalidReason: 'That switch is on or off.',
  };
}

function logToggle(route) {
  return {
    key: `logEnabled.${route}`,
    section: 'logs',
    label: `${humanize(route)} log`,
    kind: 'bool',
    read: (app) => app.settings.logEnabled(route),
    write: (app, value) => {
      if (value === true) app.store.deletePath(`settings.logEnabled.${route}`);
      else app.store.setPath(`settings.logEnabled.${route}`, false);
      return true;
    },
    clear: (app) => app.store.deletePath(`settings.logEnabled.${route}`),
    validate: (value) => typeof value === 'boolean',
    invalidReason: 'That switch is on or off.',
  };
}

function musicSettings(app) {
  return app?.music?.services?.settings || null;
}

function musicEntry({ label, kind, field, section = 'music', min = 0, max = 200 }) {
  return {
    key: `music.${field}`,
    section,
    label,
    kind,
    min,
    max,
    hint: kind === 'number' ? `${min}–${max}` : '',
    read: (a) => {
      const settings = musicSettings(a);
      if (!settings) return undefined;
      return settings.get(a.guildId)?.[field];
    },
    write: (a, value) => {
      const settings = musicSettings(a);
      if (!settings) return false;
      settings.save(a.guildId, { [field]: value });
      return true;
    },
    clear: (a) => {
      const settings = musicSettings(a);
      if (settings) settings.save(a.guildId, { [field]: null });
    },
    validate: (value) => {
      if (kind === 'role' || kind === 'channel') return value === null || isSnowflake(value);
      if (kind === 'bool') return typeof value === 'boolean';
      const n = Number(value);
      return Number.isFinite(n) && n >= min && n <= max;
    },
    invalidReason: kind === 'number' ? `Use a number between ${min} and ${max}.` : 'That value is not allowed.',
  };
}

/**
 * Build the full entry list for one app instance.
 * @param {any} app
 * @returns {any[]}
 */
function buildEntries(app) {
  const config = app.config || {};
  const entries = [];
  const seen = new Set();
  const add = (entry) => {
    if (!entry || seen.has(entry.key)) return;
    seen.add(entry.key);
    entries.push(entry);
  };

  // ----- channels: every room in config.json, filed under its section -----
  for (const name of Object.keys(config.channels || {})) {
    const section = LOG_ROUTE_SET.has(name) ? 'logs' : SECTION_BY_CHANNEL[name] || 'general';
    add(channelEntry(name, section));
  }

  // ----- log routing: one switch per category on top of the rooms -----
  for (const route of LOG_KEYS) add(logToggle(route));

  // ----- protection -----
  add(
    listEntry({
      key: 'superusers',
      section: 'protection',
      label: 'Superusers',
      kind: 'userList',
      path: 'superusers',
      validateItem: isSnowflake,
      invalidReason: 'Pick members from the list.',
      maxItems: 20,
    }),
  );
  add(
    listEntry({
      key: 'badwordsExemptChannels',
      section: 'protection',
      label: 'Bad-word exempt rooms',
      kind: 'channelList',
      path: 'badwordsExemptChannels',
      validateItem: isSnowflake,
      invalidReason: 'Pick rooms from the list.',
    }),
  );
  add(
    listEntry({
      key: 'badwordsExemptUsers',
      section: 'protection',
      label: 'Bad-word exempt members',
      kind: 'userList',
      path: 'badwordsExemptUsers',
      validateItem: isSnowflake,
      invalidReason: 'Pick members from the list.',
    }),
  );
  add(
    listEntry({
      key: 'badwordsAllowlist',
      section: 'protection',
      label: 'Allowed words',
      kind: 'textList',
      path: 'badwordsAllowlist',
      validateItem: (v) => typeof v === 'string' && v.length > 0 && v.length <= 60,
      invalidReason: 'One word per line, up to 60 characters each.',
    }),
  );
  add(
    listEntry({
      key: 'badwordsContextWords',
      section: 'protection',
      label: 'Context words',
      kind: 'textList',
      path: 'badwordsContextWords',
      validateItem: (v) => typeof v === 'string' && v.length > 0 && v.length <= 60,
      invalidReason: 'One word per line, up to 60 characters each.',
    }),
  );
  add(
    storeBool({
      key: 'badwordsEnabled',
      section: 'protection',
      label: 'Bad-word filter',
      store: 'settings.badwordsEnabled',
    }),
  );
  add(storeBool({ key: 'warnsEnabled', section: 'protection', label: 'Warnings', store: 'settings.warnsEnabled' }));
  add(roleEntry('roles.admin', 'protection', 'Admin role'));
  add(roleEntry('roles.support', 'protection', 'Support role'));
  add(roleEntry('roles.escalation', 'protection', 'Escalation role'));
  add(roleEntry('roles.levelManager', 'protection', 'Level manager role'));
  add(roleEntry('permissions.coinsManagerRole', 'protection', 'Coins manager role'));
  add(roleEntry('permissions.staffManagerRole', 'protection', 'Staff manager role'));
  add(roleEntry('permissions.shopManagerRole', 'protection', 'Shop manager role'));
  add(roleEntry('buyBotId', 'protection', 'Bot-control role'));
  for (const [index] of (config.permissions?.roleManagerRoles || []).entries()) {
    add(roleEntry(`permissions.roleManagerRoles[${index}]`, 'protection', `Role manager role ${index + 1}`));
  }

  // ----- welcome -----
  add(boolEntry('welcome.enabled', 'welcome', 'Welcome cards'));
  add(textEntry('welcome.text', 'welcome', { label: 'Welcome title', maxLen: 120 }));
  add(textEntry('welcome.subtitle', 'welcome', { label: 'Welcome subtitle', maxLen: 120 }));
  add(numberEntry('welcome.cooldownSeconds', 'welcome', { label: 'Welcome cooldown (s)', min: 0, max: 3600 }));

  // ----- economy -----
  for (const [index, tier] of (config.levelSystem?.rewardTiers || []).entries()) {
    add(
      numberEntry(`levelSystem.rewardTiers[${index}].coins`, 'economy', {
        label: `Coins for levels ${tier.min}–${tier.max}`,
        min: 0,
        max: 1000000,
      }),
    );
  }

  // ----- levels -----
  add(boolEntry('levelSystem.enabled', 'levels', 'Level system'));
  add(numberEntry('levelSystem.textXpPerMessage', 'levels', { label: 'XP per message', min: 0, max: 100 }));
  add(numberEntry('levelSystem.textCooldownSeconds', 'levels', { label: 'XP cooldown (s)', min: 0, max: 600 }));
  add(boolEntry('levelSystem.voiceXpEnabled', 'levels', 'Voice XP'));
  add(numberEntry('levelSystem.voiceXpPerMinute', 'levels', { label: 'Voice XP per minute', min: 0, max: 100 }));
  add(numberEntry('levelSystem.maxLevel', 'levels', { label: 'Max level', min: 1, max: 1000 }));
  add(numberEntry('levelSystem.xpRules.minChars', 'levels', { label: 'Min characters for XP', min: 0, max: 500 }));
  add(numberEntry('levelSystem.xpRules.dailyMessageCap', 'levels', { label: 'Daily XP messages', min: 0, max: 10000 }));
  add(roleEntry('roles.levelPermanent', 'levels', 'Permanent level role'));
  add(roleEntry('roles.max', 'levels', 'Max level role'));
  add(roleEntry('roles.status100DisplayOnly', 'levels', 'Level 100 display role'));
  for (const level of Object.keys(config.levelSystem?.levelRoles || {})) {
    add(roleEntry(`levelSystem.levelRoles.${level}`, 'levels', `Level ${level} role`));
  }
  for (const [index, tier] of (config.levelSystem?.statusTiers || []).entries()) {
    if (tier?.roleId) add(roleEntry(`levelSystem.statusTiers[${index}].roleId`, 'levels', `Status role: ${tier.name}`));
  }

  // ----- shop: live catalogue (stored in the database, not config) -----
  for (const item of app.shop?.items?.() || []) {
    const role = app.client?.guilds?.cache?.get(app.guildId)?.roles?.cache?.get(item.roleId);
    entries.push({
      key: `shop.price.${item.roleId}`,
      section: 'shop',
      label: role?.name || item.name || `Role ${item.roleId}`,
      kind: 'number',
      min: 0,
      max: 100000000,
      hint: '0–100000000',
      read: (a) => a.shop?.find?.(item.roleId)?.price,
      write: (a, value) => {
        const result = a.shop?.setPrice?.(item.roleId, Number(value));
        return Boolean(result);
      },
      clear: (a) => {
        const fallback = getAt(app.config, `shop.items.${item.roleId}`);
        if (Number.isFinite(fallback)) a.shop?.setPrice?.(item.roleId, fallback);
      },
      validate: (value) => Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 100000000,
      invalidReason: 'Use a whole number between 0 and 100000000.',
    });
  }

  // ----- music -----
  add(musicEntry({ label: 'Default volume', kind: 'number', field: 'volume', min: 0, max: 200 }));
  add(musicEntry({ label: 'Leave when empty', kind: 'bool', field: 'autoLeave' }));
  add(musicEntry({ label: 'DJ role', kind: 'role', field: 'djRoleId' }));
  add(musicEntry({ label: 'Panel room', kind: 'channel', field: 'panelChannelId' }));
  add(numberEntry('voice.watchdogMs', 'music', { label: 'Voice watchdog (ms)', min: 5000, max: 600000 }));
  add(numberEntry('voice.retryMs', 'music', { label: 'Voice retry (ms)', min: 1000, max: 600000 }));
  add(numberEntry('voice.joinTimeoutMs', 'music', { label: 'Voice join timeout (ms)', min: 1000, max: 600000 }));
  add(boolEntry('tempVoicePanelHidden', 'music', 'Hide the temp-voice panel'));

  // ----- tickets -----
  add(boolEntry('tickets.deleteOnClose', 'tickets', 'Delete room on close'));
  add(numberEntry('tickets.deleteDelaySeconds', 'tickets', { label: 'Delete delay (s)', min: 0, max: 3600 }));
  add(
    numberEntry('tickets.autoDeleteAfterHours', 'tickets', {
      label: 'Auto-delete after (h, 0 = never)',
      min: 0,
      max: 8760,
    }),
  );
  add(numberEntry('tickets.reminderAfterHours', 'tickets', { label: 'Reminder after (h)', min: 0, max: 8760 }));
  add(
    storeBool({
      key: 'staffApplicationsOpen',
      section: 'tickets',
      label: 'Staff applications',
      store: 'settings.staffApplicationsOpen',
      fallback: false,
    }),
  );
  for (const [name, option] of Object.entries(config.ticketOptions || {})) {
    if (!option || typeof option !== 'object') continue;
    const label = option.label || humanize(name);
    add(textEntry(`ticketOptions.${name}.label`, 'tickets', { label: `${label} card title`, maxLen: 80 }));
    add(roleEntry(`ticketOptions.${name}.roleId`, 'tickets', `${label} staff role`));
    add(roleEntry(`ticketOptions.${name}.mentionRoleId`, 'tickets', `${label} ping role`));
  }

  // ----- autoroles -----
  add(roleEntry('autoroleId', 'autoroles', 'Join role'));
  add(roleEntry('botAutoroleId', 'autoroles', 'Bot join role'));
  add(roleEntry('allRoleId', 'autoroles', 'All-members role'));
  add(roleEntry('pictureRoleId', 'autoroles', 'Picture role'));
  add(roleEntry('forum.boosterRoleId', 'autoroles', 'Booster role'));
  for (const roleId of Object.keys(config.reactionRoles || {})) {
    add({
      key: `reactionRoles.${roleId}`,
      section: 'autoroles',
      label: `Colour role ${roleId}`,
      kind: 'text',
      maxLen: 64,
      hint: 'emoji or emoji ID',
      read: (a) => a.config.reactionRoles?.[roleId],
      write: (a, value) => {
        if (!a.config.reactionRoles) a.config.reactionRoles = {};
        a.config.reactionRoles[roleId] = value;
        return true;
      },
      clear: (a) => {
        const fallback = getAt(a.config, `reactionRoles.${roleId}`);
        if (fallback !== undefined) a.config.reactionRoles[roleId] = fallback;
      },
      validate: (value) => typeof value === 'string' && value.length > 0 && value.length <= 64,
      invalidReason: 'Send one emoji or emoji ID.',
    });
  }
  for (const [index, entry] of (config.games?.roles || []).entries()) {
    if (!entry || typeof entry !== 'object') continue;
    add(roleEntry(`games.roles[${index}].roleId`, 'autoroles', `Game role ${index + 1}`));
    add({
      key: `games.roles[${index}].emojiId`,
      section: 'autoroles',
      label: `Game emoji ${index + 1}`,
      kind: 'text',
      maxLen: 32,
      hint: 'emoji ID',
      read: (a) => a.config.games?.roles?.[index]?.emojiId,
      write: (a, value) => {
        if (a.config.games?.roles?.[index]) a.config.games.roles[index].emojiId = value;
        return true;
      },
      validate: (value) => typeof value === 'string' && /^\d{15,25}$/.test(value),
      invalidReason: 'Send an emoji ID (numbers only).',
    });
  }

  // ----- general -----
  add({
    key: 'prefix',
    section: 'general',
    label: 'Prefix',
    kind: 'text',
    maxLen: 5,
    hint: 'one to five characters',
    read: (a) => a.settings.prefix,
    write: (a, value) => {
      a.store.setPath('settings.prefix', value);
      return true;
    },
    clear: (a) => a.store.deletePath('settings.prefix'),
    validate: (value) => typeof value === 'string' && value.length > 0 && value.length <= 5,
    invalidReason: 'Use one to five characters.',
  });
  add(textEntry('activity', 'general', { label: 'Presence text', maxLen: 128 }));
  for (const key of Object.keys(config.cooldowns || {})) {
    add(numberEntry(`cooldowns.${key}`, 'general', { label: `${humanize(key)} cooldown (s)`, min: 0, max: 3600 }));
  }
  add(textEntry('embedStyle.branding', 'general', { label: 'Embed branding', maxLen: 40 }));
  add(textEntry('embedStyle.footer', 'general', { label: 'Embed footer', maxLen: 120 }));
  add(
    listEntry({
      key: 'imageAllowedChannels',
      section: 'general',
      label: 'Image rooms',
      kind: 'channelList',
      path: 'imageAllowedChannels',
      validateItem: isSnowflake,
      invalidReason: 'Pick rooms from the list.',
    }),
  );

  // ----- the bot's own identity (superusers only) -----
  add({
    key: 'identity.bio',
    section: 'bot',
    label: 'Bot bio (fixed)',
    kind: 'text',
    locked: true,
    read: (a) => a.config?.botBio || 'Dev by فهد اسد السجون',
    validate: () => false,
    invalidReason: 'The bio is fixed in config and cannot be changed here.',
  });
  add({
    key: 'identity.username',
    section: 'bot',
    label: 'Bot username',
    kind: 'text',
    maxLen: 32,
    hint: 'lowercase letters, numbers, . and _',
    read: (a) => a.client?.user?.username || '',
    write: (a, value) => setUsername(a, value),
    validate: (value) =>
      USERNAME_RE.test(
        String(value ?? '')
          .trim()
          .toLowerCase(),
      ),
    invalidReason: 'Usernames are 2 to 32 characters: lowercase letters, numbers, dots and underscores.',
  });
  add({
    key: 'identity.avatar',
    section: 'bot',
    label: 'Bot avatar',
    kind: 'text',
    maxLen: 500,
    hint: 'image link (png, jpg, gif, webp)',
    read: (a) =>
      typeof a.client?.user?.displayAvatarURL === 'function' ? a.client.user.displayAvatarURL({ size: 128 }) : '',
    write: (a, value) => setAvatar(a, { url: String(value ?? '').trim() }),
    validate: (value) => /^https?:\/\//i.test(String(value ?? '').trim()),
    invalidReason: 'Give an http(s) image link.',
  });
  add({
    key: 'identity.nickname',
    section: 'bot',
    label: 'Server nickname',
    kind: 'text',
    maxLen: 32,
    hint: 'empty clears it',
    read: (a) => storedNickname(a, a.guildId) || guildOf(a)?.members?.me?.nickname || '',
    write: (a, value) => setNickname(a, guildOf(a), value),
    validate: (value) => typeof value === 'string' && value.trim().length <= 32,
    invalidReason: 'Nicknames are at most 32 characters (empty clears it).',
  });

  return entries;
}

module.exports = { SECTIONS, buildEntries, humanize, SNOWFLAKE };
