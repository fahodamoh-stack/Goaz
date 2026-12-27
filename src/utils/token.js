'use strict';

// Shape check only (3 dot-separated parts, length >= 50). The token itself is never printed.
/**
 * @param {unknown} token
 * @returns {boolean}
 */
function isValidToken(token) {
  if (typeof token !== 'string') return false;
  const t = token.trim();
  const parts = t.split('.');
  return parts.length === 3 && parts.every(Boolean) && t.length >= 50;
}

module.exports = { isValidToken };
