'use strict';

/** An error whose message is safe and useful to show to a Discord user. */
class UserError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'UserError';
    this.expected = true;
    this.code = options.code || 'USER_ERROR';
  }
}

class TimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TimeoutError';
    this.code = 'ETIMEDOUT';
  }
}

function isUserError(error) {
  return Boolean(error && error.expected === true);
}

/** Convert anything thrown into a short, log-friendly description. */
function describeError(error) {
  if (!error) return 'unknown error';
  if (error instanceof Error) {
    const code = error.code ? ` (${error.code})` : '';
    return `${error.name}: ${error.message}${code}`;
  }
  return String(error);
}

module.exports = { UserError, TimeoutError, isUserError, describeError };
