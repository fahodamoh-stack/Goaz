'use strict';

// Licence key format and typo checking.
//
// A key looks like  GOAZ-7K3M-9QX2-4T8B-6YWD  - three groups of four random
// characters plus a four-character checksum of those twelve. The checksum only
// catches typos: the key is valid because the bot's database has a record for
// it, never because the string looks right.

const crypto = require('crypto');

const PREFIX = 'GOAZ';
// Crockford base32: no I, L, O or U, so 1/l and 0/O cannot be confused when
// somebody reads a key off an invoice.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const BODY_LENGTH = 12;
const CHECK_LENGTH = 4;
const SALT = 'goaz-licence-v1';
const BODY_RE = new RegExp(`^[${ALPHABET}]{${BODY_LENGTH}}$`);
const CHECK_RE = new RegExp(`^[${ALPHABET}]{${CHECK_LENGTH}}$`);

/**
 * @param {Buffer} bytes
 * @param {number} length
 * @returns {string}
 */
function encode(bytes, length) {
  let out = '';
  for (let i = 0; i < length; i += 1) out += ALPHABET[bytes[i] % ALPHABET.length];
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
 * @param {string} body
 * @returns {string}
 */
function format(body) {
  return [PREFIX, body.slice(0, 4), body.slice(4, 8), body.slice(8, 12), checksum(body)].join('-');
}

/**
 * Uppercases a key and drops whatever separators the customer pasted with it.
 * @param {unknown} raw
 * @returns {string}
 */
function normalize(raw) {
  const cleaned = String(raw || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '');
  // Strip the prefix before folding the look-alike letters, or the O in GOAZ
  // would become a zero.
  const withoutPrefix = cleaned.startsWith(PREFIX) ? cleaned.slice(PREFIX.length) : cleaned;
  return withoutPrefix.replace(/[IL]/g, '1').replace(/O/g, '0');
}

/**
 * @typedef {{ ok: true, key: string, body: string } | { ok: false, reason: 'format' | 'checksum' }} ParsedKey
 */

/**
 * @param {unknown} raw
 * @returns {ParsedKey}
 */
function parse(raw) {
  const body = normalize(raw);
  if (body.length !== BODY_LENGTH + CHECK_LENGTH) return { ok: false, reason: 'format' };
  const core = body.slice(0, BODY_LENGTH);
  const check = body.slice(BODY_LENGTH);
  if (!BODY_RE.test(core) || !CHECK_RE.test(check)) return { ok: false, reason: 'format' };
  if (checksum(core) !== check) return { ok: false, reason: 'checksum' };
  return { ok: true, key: format(core), body: core };
}

/**
 * @returns {{ key: string, body: string }}
 */
function generate() {
  const body = encode(crypto.randomBytes(BODY_LENGTH), BODY_LENGTH);
  return { key: format(body), body };
}

module.exports = { PREFIX, ALPHABET, BODY_LENGTH, CHECK_LENGTH, normalize, checksum, format, parse, generate };
