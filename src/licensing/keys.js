'use strict';

// Licence keys: 64 characters mixing upper case, lower case, digits and
// symbols, with the last four characters as a checksum of the first sixty.
//
// The bot never stores the key itself. It stores a SHA-256 hash (peppered when
// licensing.pepper is set), so a copy of the database does not hand anybody a
// working key. A key is valid because a record matches its hash - never because
// the string looks right.

const crypto = require('crypto');

// No I, l, O or 0: those are the characters people misread. The symbols are all
// safe to paste into Discord, a URL and a form (no quotes, no backtick, no
// backslash, no space, no dash).
// No dash: it is the display separator, so a key can never contain one.
const CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!*_.~+=@';
const BODY_LENGTH = 60;
const CHECK_LENGTH = 4;
const KEY_LENGTH = BODY_LENGTH + CHECK_LENGTH; // 64
const GROUP = 8;
const SALT = 'goaz-licence-v2';

const KEY_RE = new RegExp(`^[${CHARSET.replace(/[\\\]^-]/g, '\\$&')}]{${KEY_LENGTH}}$`);

/**
 * @param {Buffer} bytes
 * @param {number} length
 * @returns {string}
 */
function encode(bytes, length) {
  let out = '';
  for (let i = 0; i < length; i += 1) out += CHARSET[bytes[i] % CHARSET.length];
  return out;
}

/**
 * @param {string} body
 * @returns {string}
 */
function checksum(body) {
  const digest = crypto.createHash('sha256').update(`${SALT}:${body}`).digest();
  return encode(digest, CHECK_LENGTH);
}

/**
 * Groups the key for reading: 8 characters, a dash, 8 characters, and so on.
 * The dashes are display only and are stripped before a key is checked.
 * @param {string} key
 * @returns {string}
 */
function format(key) {
  const clean = String(key || '');
  const parts = [];
  for (let i = 0; i < clean.length; i += GROUP) parts.push(clean.slice(i, i + GROUP));
  return parts.join('-');
}

/**
 * @param {unknown} raw
 * @returns {string} the key without spaces or dashes
 */
function normalize(raw) {
  return String(raw || '')
    .replace(/\s+/g, '')
    .replace(/-/g, '');
}

/**
 * @typedef {{ ok: true, key: string, body: string } | { ok: false, reason: 'format' | 'checksum' }} ParsedKey
 */

/**
 * @param {unknown} raw
 * @returns {ParsedKey}
 */
function parse(raw) {
  const key = normalize(raw);
  if (key.length !== KEY_LENGTH || !KEY_RE.test(key)) return { ok: false, reason: 'format' };
  const body = key.slice(0, BODY_LENGTH);
  const check = key.slice(BODY_LENGTH);
  if (checksum(body) !== check) return { ok: false, reason: 'checksum' };
  return { ok: true, key, body };
}

/**
 * The stored form of a key. Never store the key itself.
 * @param {string} key a normalised key
 * @param {string} [pepper] licensing.pepper, so a stolen database alone is not enough
 * @returns {string} hex digest
 */
function hashKey(key, pepper = '') {
  const value = String(key || '');
  const secret = String(pepper || '');
  return secret
    ? crypto.createHmac('sha256', secret).update(value).digest('hex')
    : crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * A short public handle for a key: enough to recognise it in a list, not enough
 * to use it.
 * @param {string} key
 * @returns {string}
 */
function keyPrefix(key) {
  return String(key || '').slice(0, 6);
}

/**
 * @returns {{ key: string, body: string, prefix: string }}
 */
function generate() {
  const body = encode(crypto.randomBytes(BODY_LENGTH), BODY_LENGTH);
  const key = body + checksum(body);
  return { key, body, prefix: keyPrefix(key) };
}

module.exports = {
  CHARSET,
  BODY_LENGTH,
  CHECK_LENGTH,
  KEY_LENGTH,
  normalize,
  checksum,
  format,
  parse,
  generate,
  hashKey,
  keyPrefix,
};
