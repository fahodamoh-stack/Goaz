'use strict';

// The systems a server can switch on or off, and the plan each one needs.
//
// One list, read by everything: the module gate in src/branding/branding.js,
// the /brand command, and the dashboard. A module names the licensing feature
// it needs (src/licensing/plans.js decides which plan that feature belongs to),
// so switching a system on and paying for it are the same question.

const MODULES = Object.freeze({
  welcome: Object.freeze({
    key: 'welcome',
    label: 'Welcome',
    feature: 'welcome',
    default: true,
    summary: 'Join cards, goodbyes and the welcome channel.',
    commands: ['welcome'],
  }),
  filters: Object.freeze({
    key: 'filters',
    label: 'Filters',
    feature: 'filters',
    default: true,
    summary: 'Bad words, auto emoji and the automatic replies.',
    commands: ['badwords', 'emoji', 'warn', 'off', 'on'],
  }),
  moderation: Object.freeze({
    key: 'moderation',
    label: 'Moderation',
    feature: 'moderation',
    default: true,
    summary: 'Ban, kick, timeout, warnings and the moderation log.',
    commands: ['all', 'add', 'staff', 'rst'],
  }),
  levels: Object.freeze({
    key: 'levels',
    label: 'Levels',
    feature: 'levels',
    default: true,
    summary: 'XP, level roles and the rank card.',
    commands: ['level', 'xp', 'lvl'],
  }),
  economy: Object.freeze({
    key: 'economy',
    label: 'Economy',
    feature: 'economy',
    default: true,
    summary: 'Coins, daily rewards, work shifts and transfers.',
    commands: ['coins'],
  }),
  shop: Object.freeze({
    key: 'shop',
    label: 'Shop',
    feature: 'shop',
    default: true,
    summary: 'The role shop and its panel.',
    commands: ['shop'],
  }),
  tickets: Object.freeze({
    key: 'tickets',
    label: 'Tickets',
    feature: 'tickets',
    default: true,
    summary: 'The ticket panel, staff applications and transcripts.',
    commands: ['ticket', 'close', 'claim'],
  }),
  music: Object.freeze({
    key: 'music',
    label: 'Music',
    feature: 'music',
    default: true,
    summary: 'The music player, queue and playlists.',
    commands: ['play', 'queue', 'pause', 'resume', 'skip', 'stop', 'playlist', 'nowplaying', 'volume', 'seek', 'jump'],
  }),
  games: Object.freeze({
    key: 'games',
    label: 'Games',
    feature: 'games',
    default: true,
    summary: 'The mini-game suite and its panel.',
    commands: ['games'],
  }),
  logs: Object.freeze({
    key: 'logs',
    label: 'Logs',
    feature: 'logs',
    default: true,
    summary: 'The split log rooms and their per-category switches.',
    commands: ['logs'],
  }),
  protection: Object.freeze({
    key: 'protection',
    label: 'Protection',
    feature: 'protection',
    default: true,
    summary: 'Anti-nuke, anti-raid and the owner protection.',
    commands: ['protection'],
  }),
  tempvoice: Object.freeze({
    key: 'tempvoice',
    label: 'Temp voice',
    feature: 'tempvoice',
    default: true,
    summary: 'Temporary voice channels and their control panel.',
    commands: ['vc', 'tempvoice'],
  }),
});

/** @returns {any[]} */
function moduleList() {
  return Object.values(MODULES);
}

/**
 * @param {unknown} key
 * @returns {any | null}
 */
function moduleOf(key) {
  const id = String(key || '');
  return Object.prototype.hasOwnProperty.call(MODULES, id) ? MODULES[id] : null;
}

/**
 * Which module a command belongs to, if any.
 * @param {unknown} commandName
 * @returns {string | null}
 */
function moduleForCommand(commandName) {
  const name = String(commandName || '').toLowerCase();
  for (const module of Object.values(MODULES)) {
    if (module.commands.includes(name)) return module.key;
  }
  return null;
}

module.exports = { MODULES, moduleList, moduleOf, moduleForCommand };
