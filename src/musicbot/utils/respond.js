'use strict';

const { MessageFlags } = require('discord.js');
const { isUserError, describeError } = require('./errors');
const { errorEmbed } = require('./embeds');

function isEphemeralAllowed(interaction) {
  return Boolean(interaction && typeof interaction.reply === 'function');
}

/** Reply to an interaction whatever state it is in (new, deferred, replied). */
async function respond(interaction, payload, { ephemeral = false } = {}) {
  // User-derived text (playlist names, track titles, search queries) is echoed
  // in these embeds; never let it trigger @everyone/@here/role/user pings.
  const body = {
    ...payload,
    allowedMentions: payload.allowedMentions || { parse: [] },
    ...(ephemeral ? { flags: MessageFlags.Ephemeral } : {}),
  };
  if (interaction.deferred || interaction.replied) return interaction.editReply(body);
  return interaction.reply(body);
}

async function respondError(interaction, error, { logger = null, ephemeral = true } = {}) {
  const message = isUserError(error)
    ? error.message
    : 'Something went wrong. The error was logged.';
  if (logger && !isUserError(error)) {
    logger.error('interaction error', {
      command: interaction.commandName || (interaction.customId || 'component'),
      error: describeError(error),
    });
  }
  const payload = { embeds: [errorEmbed(message)] };
  try {
    return await respond(interaction, payload, { ephemeral });
  } catch (replyError) {
    if (logger) logger.debug('could not deliver error reply', { error: describeError(replyError) });
    return null;
  }
}

module.exports = { respond, respondError, isEphemeralAllowed };
