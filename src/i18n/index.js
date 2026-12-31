'use strict';

// The one place a string is turned into the language of a server.
//
// t('gate.lockedTitle', { feature: 'Games' }, { language: 'ar' })
// -> 'Games مقفولة'
//
// A missing key falls back to English and then to the key itself, so a gap in a
// translation never shows an empty message.

const en = require('./en');
const ar = require('./ar');

const CATALOGUES = Object.freeze({ en, ar });

const LANGUAGES = Object.freeze([
  Object.freeze({ id: 'en', label: 'English', dir: 'ltr' }),
  Object.freeze({ id: 'ar', label: 'العربية', dir: 'rtl' }),
]);

/** @returns {string[]} */
function languageIds() {
  return LANGUAGES.map((l) => l.id);
}

/**
 * @param {unknown} id
 * @returns {boolean}
 */
function isLanguage(id) {
  return Object.prototype.hasOwnProperty.call(CATALOGUES, String(id || ''));
}

/**
 * @param {string} id
 * @returns {{ id: string, label: string, dir: string }}
 */
function language(id) {
  const key = String(id || '');
  return LANGUAGES.find((l) => l.id === key) || LANGUAGES[0];
}

/**
 * @param {string} key
 * @param {Record<string, any>} [vars]
 * @param {{ language?: string }} [options]
 * @returns {string}
 */
function t(key, vars = {}, options = {}) {
  const wanted = String(options.language || 'en');
  const catalogue = CATALOGUES[wanted] || CATALOGUES.en;
  const template = Object.prototype.hasOwnProperty.call(catalogue, key)
    ? catalogue[key]
    : Object.prototype.hasOwnProperty.call(CATALOGUES.en, key)
      ? CATALOGUES.en[key]
      : key;
  return String(template).replace(/\{(\w+)\}/g, (whole, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole,
  );
}

/**
 * @param {string} languageId
 * @returns {string[]} keys the language is missing
 */
function missingKeys(languageId) {
  const catalogue = CATALOGUES[String(languageId || '')] || {};
  return Object.keys(CATALOGUES.en).filter((key) => !Object.prototype.hasOwnProperty.call(catalogue, key));
}

module.exports = { t, isLanguage, language, languageIds, LANGUAGES, CATALOGUES, missingKeys };
