'use strict';

// Per-member rate limit for slash commands, the same idea as the component
// limiter for buttons and menus: one window per member and one window per
// member + command. A blocked command gets a plain "wait Ns" answer, never a
// silent drop.
//
// The owner is exempt (a busy admin fixing the server must not be locked out
// of their own bot). Everything else - including staff - is limited, because
// a stolen staff account is exactly what this is for.

const { SlidingWindow } = require('./componentRateLimiter');

const DEFAULTS = {
  limit: 10,
  windowSeconds: 10,
  commandLimit: 5,
  commandWindowSeconds: 10,
};

function positiveInt(value, fallback, max = 100000) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.floor(n));
}

// config.json `protection.slashRateLimit` first, then GLORY_SLASH_* env
// overrides, then the built-in defaults.
function optionsFrom(config = {}, env = process.env) {
  const c = config && typeof config === 'object' ? config : {};
  return {
    limit: positiveInt(env.GLORY_SLASH_RATE_LIMIT, positiveInt(c.limit, DEFAULTS.limit), 1000),
    windowMs: positiveInt(
      env.GLORY_SLASH_RATE_WINDOW_MS,
      positiveInt(c.windowSeconds, DEFAULTS.windowSeconds) * 1000,
      600000,
    ),
    commandLimit: positiveInt(env.GLORY_SLASH_COMMAND_LIMIT, positiveInt(c.commandLimit, DEFAULTS.commandLimit), 1000),
    commandWindowMs: positiveInt(
      env.GLORY_SLASH_COMMAND_WINDOW_MS,
      positiveInt(c.commandWindowSeconds, DEFAULTS.commandWindowSeconds) * 1000,
      600000,
    ),
  };
}

class SlashRateLimiter {
  constructor(options = {}) {
    const o = { ...DEFAULTS, ...(options || {}) };
    const windowMs = positiveInt(o.windowMs, DEFAULTS.windowSeconds * 1000);
    const commandWindowMs = positiveInt(o.commandWindowMs, DEFAULTS.commandWindowSeconds * 1000);
    this.user = new SlidingWindow(positiveInt(o.limit, DEFAULTS.limit), windowMs);
    this.command = new SlidingWindow(positiveInt(o.commandLimit, DEFAULTS.commandLimit), commandWindowMs);
  }

  static optionsFrom(config, env) {
    return optionsFrom(config, env);
  }

  // {allowed: true} or {allowed: false, retryAfterMs, scope: 'member'|'command'}.
  check(interaction, { exempt = false, now = Date.now() } = {}) {
    if (exempt) return { allowed: true, retryAfterMs: 0 };
    const userId = interaction && interaction.user && interaction.user.id ? String(interaction.user.id) : '';
    if (!userId) return { allowed: true, retryAfterMs: 0 };
    const member = this.user.hit(userId, now);
    if (!member.allowed) return { ...member, scope: 'member' };
    const name = String((interaction && interaction.commandName) || 'unknown');
    const command = this.command.hit(`${userId}:${name}`, now);
    if (!command.allowed) return { ...command, scope: 'command' };
    return { allowed: true, retryAfterMs: 0 };
  }

  clear() {
    this.user.clear();
    this.command.clear();
  }
}

module.exports = { SlashRateLimiter, optionsFrom, DEFAULTS };
