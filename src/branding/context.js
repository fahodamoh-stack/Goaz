'use strict';

// Which server's branding the current piece of work belongs to.
//
// The bot serves several servers from one process, and embeds are built deep
// inside systems that never see the interaction. An AsyncLocalStorage carries
// the guild id through the whole async call chain of one event, so a theme is
// resolved per server without threading a guild id through every function and
// without two servers racing over one global theme.

const { AsyncLocalStorage } = require('async_hooks');

const storage = new AsyncLocalStorage();

/**
 * Runs fn with the guild's branding in scope.
 * @template T
 * @param {string} guildId
 * @param {() => T} fn
 * @returns {T}
 */
function runWithGuild(guildId, fn) {
  return storage.run({ guildId: String(guildId || '') }, fn);
}

/** @returns {string | null} */
function currentGuildId() {
  const store = storage.getStore();
  return store && store.guildId ? store.guildId : null;
}

module.exports = { runWithGuild, currentGuildId };
