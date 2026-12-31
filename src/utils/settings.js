'use strict';

const LOG_KEYS = [
  'logs',
  'moderationLogs',
  'deletedMessages',
  'editedMessages',
  'serverLogs',
  'ticketLogs',
  'memberLogs',
  'joinLogs',
  'inviteLogs',
  'roleLogs',
  'channelLogs',
  'voiceLogs',
  'protectionLogs',
  'securityLogs',
  'bulkDeleteLogs',
  'leaveLog',
  // logging categories (src/logs/catalog.js): one room per category
  'members',
  'messages',
  'voice',
  'actions',
  'channels',
  'server',
  'roles',
  'mod',
];
const WELCOME_KEYS = ['firstWelcome', 'gifWelcome'];

// Resolves effective settings: DB overrides (settings.*) win over config.json defaults.
class Settings {
  constructor(config, store) {
    this.config = config;
    this.store = store;
  }

  get prefix() {
    // An explicitly stored empty string means "no prefix at all"; only an
    // unset value falls back to the config default.
    const stored = this.store.getPath('settings.prefix');
    if (typeof stored === 'string') return stored;
    return this.config.prefix || '.';
  }

  get guildId() {
    const id = this.config.guildId;
    return id && id !== '0' ? id : null;
  }

  logChannel(key) {
    const stored = this.store.getPath(`settings.logChannels.${key}`);
    if (stored) return stored;
    // A logging category can own its own room without touching the legacy keys.
    const category = this.store.getPath(`settings.logging.categories.${key}.channel`);
    if (category) return category;
    return this.config.channels[key] || null;
  }

  // Per-category log switch (dashboard). Unset means on, so existing setups
  // keep logging exactly as before.
  logEnabled(key) {
    return this.store.getPath(`settings.logEnabled.${key}`) !== false;
  }

  welcomeChannel(key) {
    return this.store.getPath(`settings.welcomeChannels.${key}`) || this.config.channels[key] || null;
  }

  channel(key) {
    if (LOG_KEYS.includes(key)) return this.logChannel(key);
    if (WELCOME_KEYS.includes(key)) return this.welcomeChannel(key);
    return this.store.getPath(`settings.channels.${key}`) || this.config.channels[key] || null;
  }

  role(key) {
    return this.store.getPath(`settings.roles.${key}`) || this.config.roles[key] || null;
  }

  get autoroleId() {
    return this.store.getPath('settings.autoroleId') || this.config.autoroleId || null;
  }

  get welcomeEnabled() {
    const v = this.store.getPath('settings.welcomeEnabled');
    if (typeof v === 'boolean') return v;
    return this.config.welcome?.enabled !== false;
  }

  get voiceChannel() {
    return this.store.getPath('settings.voiceChannel') || null;
  }

  // Bad-word filter master switch (/off badwords, /on badwords).
  get badwordsEnabled() {
    const v = this.store.getPath('settings.badwordsEnabled');
    if (typeof v === 'boolean') return v;
    return this.config.badwords?.enabled !== false;
  }

  // Warn system master switch (/warn on, /warn off).
  get warnsEnabled() {
    const v = this.store.getPath('settings.warnsEnabled');
    if (typeof v === 'boolean') return v;
    return this.config.warns?.enabled !== false;
  }

  // Staff applications toggle (/staff on|off). Default is closed so the Staff
  // ticket option is hidden until an admin opens it.
  get staffApplicationsOpen() {
    const v = this.store.getPath('settings.staffApplicationsOpen');
    if (typeof v === 'boolean') return v;
    return false;
  }

  get roleManagers() {
    return this.store.getPath('settings.roleManagers', []);
  }

  get levelSystem() {
    const stored = { ...(this.store.getPath('settings.levelSystem') || {}) };
    // Legacy databases pinned these four values at startup; they were never
    // user choices, so config.json wins over them (and a stored value that
    // already matches changes nothing).
    const legacySeeds = { enabled: true, textXpPerMessage: 3, textCooldownSeconds: 2, voiceXpEnabled: true };
    for (const [key, value] of Object.entries(legacySeeds)) {
      if (stored[key] === value) delete stored[key];
    }
    return { ...this.config.levelSystem, ...stored };
  }

  get shopSettings() {
    return this.store.getPath('settings.shop', {}) || {};
  }
}

module.exports = { Settings, LOG_KEYS, WELCOME_KEYS };
