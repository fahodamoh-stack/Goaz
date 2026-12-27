'use strict';

// Discord API error codes that are expected in normal operation (deleted message, expired interaction ...).
const IGNORABLE_CODES = new Set([
  10003, // Unknown Channel
  10008, // Unknown Message
  10062, // Unknown interaction
  40060, // Interaction already acknowledged
  10015, // Unknown Webhook
]);

/**
 * @typedef {{ code?: number, status?: number, message?: string }} DiscordLikeError
 */

/**
 * @param {DiscordLikeError | null | undefined} err
 * @returns {boolean}
 */
function isIgnorableDiscordError(err) {
  return Boolean(err && typeof err.code === 'number' && IGNORABLE_CODES.has(err.code));
}

/**
 * @param {DiscordLikeError | null | undefined} err
 * @returns {string}
 */
function describeError(err) {
  if (!err) return 'unknown error';
  const code = err.code ? ` (code ${err.code})` : '';
  if (err.code === 50013) return `missing permissions / role hierarchy${code}`;
  if (err.code === 50001) return `missing access${code}`;
  if (err.status === 429) return 'rate limited by Discord';
  return `${err.message || String(err)}${code}`;
}

/**
 * @param {string} scope
 * @param {string} message
 * @param {DiscordLikeError | null | undefined} [err]
 */
function warn(scope, message, err) {
  console.warn(`[${scope}] ${message}${err ? `: ${describeError(err)}` : ''}`);
}

module.exports = { isIgnorableDiscordError, describeError, warn, IGNORABLE_CODES };
