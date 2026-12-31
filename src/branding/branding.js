'use strict';

// White-label: one record per server, and the one place a system asks what that
// server's bot should look like, speak, and which modules are on.
//
//   branding.get(guildId)        the stored record (only what the customer set)
//   branding.effective(guildId)  the record with defaults filled in
//   branding.themeFor(guildId)   colours + footer for the embed builder
//   branding.t(guildId, key)     a string in the server's language
//   branding.moduleState(guildId, key)  on/off, and whether the plan allows it
//
// Everything is keyed by guild id and read at the moment it is used, so a change
// applies to the next message and never needs a restart. Two servers in one
// process never see each other's settings.

const fs = require('fs');
const path = require('path');
const presets = require('./presets');
const modules = require('./modules');
const i18n = require('../i18n');

const COLLECTION = 'branding';
const SECTIONS = Object.freeze(['theme', 'language', 'modules', 'emoji', 'artwork', 'nickname']);
const DEFAULT_PRESET = 'midnight';

/**
 * @param {any} value
 * @returns {number | null}
 */
function parseColour(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.min(0xffffff, Math.trunc(value)));
  const text = String(value || '').trim();
  const match = /^#?([0-9a-f]{6})$/i.exec(text);
  if (!match) return null;
  return parseInt(match[1], 16);
}

/**
 * @param {number} colour
 * @returns {string}
 */
function colourHex(colour) {
  return `#${Number(colour || 0)
    .toString(16)
    .padStart(6, '0')}`;
}

class Branding {
  /**
   * @param {any} app
   * @param {{ now?: () => number, rootDir?: string }} [options]
   */
  constructor(app, options = {}) {
    this.app = app || {};
    this.store = this.app.store;
    this.config = this.app.config || {};
    this.clock = typeof options.now === 'function' ? options.now : () => Date.now();
    this.rootDir = options.rootDir || this.app.rootDir || path.join(__dirname, '..', '..');
  }

  now() {
    return this.clock();
  }

  records() {
    return this.store.collection(COLLECTION);
  }

  /** @returns {any} */
  defaults() {
    const preset = presets.presetOf(DEFAULT_PRESET);
    return {
      name: null,
      theme: {
        colors: { ...preset.theme.colors },
        footer: preset.theme.footer,
      },
      language: preset.language,
      emoji: {},
      modules: Object.fromEntries(modules.moduleList().map((m) => [m.key, m.default])),
      artwork: {},
      nicknamePattern: '',
      preset: DEFAULT_PRESET,
    };
  }

  /**
   * @param {unknown} guildId
   * @returns {any}
   */
  get(guildId) {
    const id = String(guildId || '');
    if (!id) return null;
    return this.records().get(id) || null;
  }

  /**
   * @param {unknown} guildId
   * @returns {any}
   */
  effective(guildId) {
    const base = this.defaults();
    const stored = this.get(guildId) || {};
    const theme = { ...base.theme, ...(stored.theme || {}) };
    theme.colors = { ...base.theme.colors, ...((stored.theme && stored.theme.colors) || {}) };
    const language = i18n.isLanguage(stored.language) ? String(stored.language) : base.language;
    return {
      guildId: String(guildId || ''),
      name: typeof stored.name === 'string' && stored.name.trim() ? stored.name.trim() : null,
      theme,
      language,
      dir: i18n.language(language).dir,
      emoji: { ...base.emoji, ...(stored.emoji || {}) },
      modules: { ...base.modules, ...(stored.modules || {}) },
      artwork: { ...base.artwork, ...(stored.artwork || {}) },
      nicknamePattern: typeof stored.nicknamePattern === 'string' ? stored.nicknamePattern : '',
      preset: stored.preset || base.preset,
      updatedAt: Number(stored.updatedAt) || null,
    };
  }

  /**
   * The brand name shown in footers and titles.
   * @param {unknown} guildId
   * @returns {string}
   */
  brandName(guildId) {
    const effective = this.effective(guildId);
    if (effective.name) return effective.name;
    const configured = this.config.embedStyle && this.config.embedStyle.branding;
    return String(configured || 'Glory');
  }

  /**
   * The theme the embed builder should use for this server.
   * @param {unknown} guildId
   * @returns {any}
   */
  themeFor(guildId) {
    const effective = this.effective(guildId);
    const brand = this.brandName(guildId);
    const footer = String(effective.theme.footer || '{brand}').replace(/\{brand\}/g, brand);
    return {
      branding: brand,
      footer,
      colors: {
        info: effective.theme.colors.info,
        success: effective.theme.colors.success,
        error: effective.theme.colors.error,
        warning: effective.theme.colors.warning,
        moderation: effective.theme.colors.error,
        log: effective.theme.colors.info,
        ticket: effective.theme.colors.info,
        profile: effective.theme.colors.info,
        paginated: effective.theme.colors.info,
      },
    };
  }

  /**
   * @param {unknown} guildId
   * @param {string} key
   * @param {Record<string, any>} [vars]
   * @returns {string}
   */
  t(guildId, key, vars = {}) {
    return i18n.t(key, vars, { language: this.effective(guildId).language });
  }

  /**
   * @param {unknown} guildId
   * @param {any} patch
   * @param {{ actorId?: string }} [options]
   * @returns {any}
   */
  set(guildId, patch = {}, options = {}) {
    const id = String(guildId || '');
    if (!id) return { ok: false, reason: 'no-guild' };
    const current = this.get(id) || {};
    const next = {
      ...current,
      ...patch,
      theme: { ...(current.theme || {}), ...(patch.theme || {}) },
      emoji: { ...(current.emoji || {}), ...(patch.emoji || {}) },
      modules: { ...(current.modules || {}), ...(patch.modules || {}) },
      artwork: { ...(current.artwork || {}), ...(patch.artwork || {}) },
      updatedAt: this.now(),
      updatedBy: String(options.actorId || ''),
    };
    if (patch.theme && patch.theme.colors) {
      next.theme.colors = { ...((current.theme && current.theme.colors) || {}), ...patch.theme.colors };
    }
    this.records().set(id, next);
    return { ok: true, record: next, effective: this.effective(id) };
  }

  /**
   * @param {unknown} guildId
   * @param {string} section theme | language | modules | emoji | artwork | nickname | all
   * @param {{ actorId?: string }} [options]
   * @returns {any}
   */
  reset(guildId, section, options = {}) {
    const id = String(guildId || '');
    const key = String(section || 'all');
    if (key !== 'all' && !SECTIONS.includes(key)) return { ok: false, reason: 'bad-section' };
    const record = this.get(id);
    if (!record) return { ok: true, reset: 0 };
    if (key === 'all') {
      this.records().delete(id);
      return { ok: true, reset: 1 };
    }
    const next = { ...record, updatedAt: this.now(), updatedBy: String(options.actorId || '') };
    if (key === 'theme') delete next.theme;
    else if (key === 'language') delete next.language;
    else if (key === 'modules') delete next.modules;
    else if (key === 'emoji') delete next.emoji;
    else if (key === 'artwork') delete next.artwork;
    else if (key === 'nickname') delete next.nicknamePattern;
    this.records().set(id, next);
    return { ok: true, reset: 1 };
  }

  /**
   * @param {unknown} guildId
   * @param {string} presetId
   * @param {{ actorId?: string }} [options]
   * @returns {any}
   */
  applyPreset(guildId, presetId, options = {}) {
    const preset = presets.presetOf(presetId);
    if (!preset) return { ok: false, reason: 'bad-preset' };
    const result = this.set(
      guildId,
      {
        preset: preset.id,
        theme: { colors: { ...preset.theme.colors }, footer: preset.theme.footer },
        language: preset.language,
        emoji: { ...preset.emoji },
      },
      options,
    );
    return { ...result, preset };
  }

  /**
   * @param {unknown} guildId
   * @param {string} key
   * @param {boolean} on
   * @param {{ actorId?: string }} [options]
   * @returns {any}
   */
  setModule(guildId, key, on, options = {}) {
    const module = modules.moduleOf(key);
    if (!module) return { ok: false, reason: 'bad-module' };
    const state = this.moduleState(guildId, module.key);
    if (on && !state.allowed) {
      return { ok: false, reason: 'plan', module, requiredPlan: state.requiredPlan, currentPlan: state.currentPlan };
    }
    this.set(guildId, { modules: { [module.key]: Boolean(on) } }, options);
    return { ok: true, module, on: Boolean(on) };
  }

  /**
   * @param {unknown} guildId
   * @param {string} key
   * @returns {any}
   */
  moduleState(guildId, key, options = {}) {
    const module = modules.moduleOf(key);
    if (!module) return { module: null, on: false, allowed: false };
    const effective = this.effective(guildId);
    const wanted = effective.modules[module.key] !== false;

    const licensing = this.app.licensing;
    let allowed = true;
    let requiredPlan = null;
    let currentPlan = null;
    if (licensing && typeof licensing.check === 'function') {
      const decision = licensing.check(String(guildId || ''), module.feature, { guild: options.guild || null });
      allowed = Boolean(decision.allowed);
      requiredPlan = decision.requiredPlan || null;
      currentPlan = licensing.planInfo(decision.effectivePlan || decision.state?.plan);
    }
    return { module, on: wanted && allowed, toggled: wanted, allowed, requiredPlan, currentPlan };
  }

  /**
   * @param {unknown} guildId
   * @returns {any[]}
   */
  moduleStates(guildId, options = {}) {
    return modules.moduleList().map((module) => this.moduleState(guildId, module.key, options));
  }

  /**
   * Is the module a command belongs to usable here?
   * @param {unknown} guildId
   * @param {unknown} commandName
   * @returns {{ module: string | null, enabled: boolean }}
   */
  commandState(guildId, commandName, options = {}) {
    const key = modules.moduleForCommand(commandName);
    if (!key) return { module: null, moduleKey: null, enabled: true };
    const state = this.moduleState(guildId, key, options);
    return { module: state.module, moduleKey: key, enabled: state.on };
  }

  /**
   * @param {unknown} guildId
   * @param {string} name
   * @returns {string | null}
   */
  emoji(guildId, name) {
    const value = this.effective(guildId).emoji[String(name || '')];
    return typeof value === 'string' && value ? value : null;
  }

  /**
   * The nickname for the bot in this server, from the pattern.
   * @param {unknown} guildId
   * @param {{ serverName?: string }} [context]
   * @returns {string | null}
   */
  nicknameFor(guildId, context = {}) {
    const pattern = this.effective(guildId).nicknamePattern;
    if (!pattern) return null;
    return String(pattern)
      .replace(/\{server\}/g, String(context.serverName || ''))
      .replace(/\{brand\}/g, this.brandName(guildId))
      .slice(0, 32);
  }

  /**
   * Saves an uploaded image for a server and returns its path.
   * @param {unknown} guildId
   * @param {string} kind welcome | rules
   * @param {Buffer} buffer
   * @param {string} [extension]
   * @returns {{ ok: boolean, path?: string, reason?: string }}
   */
  saveArtwork(guildId, kind, buffer, extension = 'png') {
    const id = String(guildId || '');
    const slot = String(kind || '');
    if (!id) return { ok: false, reason: 'no-guild' };
    if (!['welcome', 'rules'].includes(slot)) return { ok: false, reason: 'bad-kind' };
    if (!buffer || !buffer.length) return { ok: false, reason: 'empty' };
    if (buffer.length > 8 * 1024 * 1024) return { ok: false, reason: 'too-large' };
    const ext = /^(png|jpg|jpeg|gif|webp)$/i.test(String(extension)) ? String(extension).toLowerCase() : 'png';
    const dir = path.join(this.rootDir, 'assets', 'branding', id);
    const file = path.join(dir, `${slot}.${ext}`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, buffer);
    } catch (_err) {
      return { ok: false, reason: 'write-failed' };
    }
    this.set(id, { artwork: { [slot]: file } });
    return { ok: true, path: file };
  }

  /**
   * @param {unknown} guildId
   * @param {string} kind
   * @returns {string | null}
   */
  artworkPath(guildId, kind) {
    const value = this.effective(guildId).artwork[String(kind || '')];
    if (!value) return null;
    return fs.existsSync(value) ? value : null;
  }

  /** @returns {any[]} */
  presets() {
    return presets.presetList();
  }
}

module.exports = { Branding, COLLECTION, SECTIONS, parseColour, colourHex, DEFAULT_PRESET };
