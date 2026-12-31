'use strict';

// One presentation for every piece of system feedback.
//
// Errors explain what happened and what to do next in one or two short
// sentences, never with an internal stack trace, token or API payload.
// Success confirms the action. Warnings state the condition and its
// consequence. All three go through the same card variants and the same copy
// rules, so a failure looks like a failure everywhere in the bot.

const { MessageFlags } = require('discord.js');
const { COPY, LIMITS, clamp, normalizeBody } = require('./tokens');
const card = require('./card');
const { isIgnorableDiscordError, describeError, warn } = require('../utils/errors');

const EPH = MessageFlags.Ephemeral;

// Keeps a user-facing reason short, single-paragraph and free of internals.
function cleanReason(reason, fallback = COPY.unknown) {
  if (reason == null || reason === '') return fallback;
  let text = normalizeBody(typeof reason === 'string' ? reason : String(reason?.message || reason));
  // Never leak a stack trace, a token or a raw API payload to a member.
  text = text
    .replace(/\s+at\s+\S+\s+\([^)]*\)/g, '')
    .replace(/\b[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}\b/g, '[redacted]')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!text) return fallback;
  return clamp(text, 400);
}

function withNext(reason, next) {
  const head = cleanReason(reason);
  const tail = next ? normalizeBody(next) : '';
  return tail ? `${head}\n${tail}` : head;
}

function errorSpec(reason, next) {
  return { title: 'Error', intro: withNext(reason, next) };
}

function successSpec(reason, next) {
  return { title: 'Done', intro: withNext(reason, next) };
}

function warningSpec(reason, next) {
  return { title: 'Warning', intro: withNext(reason, next) };
}

/** Embeds for a failure, ready to attach to a message or interaction reply. */
function errorEmbeds(reason, next) {
  return card.error(errorSpec(reason, next));
}

function successEmbeds(reason, next) {
  return card.success(successSpec(reason, next));
}

function warningEmbeds(reason, next) {
  return card.warning(warningSpec(reason, next));
}

// ----- message-context helpers ---------------------------------------------

/** Reply to a message with a short error card (no stack traces). */
async function replyError(message, reason, next) {
  try {
    return await message.reply({ embeds: errorEmbeds(reason, next), allowedMentions: { parse: [] } });
  } catch (err) {
    warn('feedback', 'could not send error reply', err);
    return null;
  }
}

/** Reply to a message with a short success card. */
async function replySuccess(message, reason, next) {
  try {
    return await message.reply({ embeds: successEmbeds(reason, next), allowedMentions: { parse: [] } });
  } catch (err) {
    warn('feedback', 'could not send success reply', err);
    return null;
  }
}

/** Reply to a message with a short warning card. */
async function replyWarning(message, reason, next) {
  try {
    return await message.reply({ embeds: warningEmbeds(reason, next), allowedMentions: { parse: [] } });
  } catch (err) {
    warn('feedback', 'could not send warning reply', err);
    return null;
  }
}

// ----- interaction-context helpers -----------------------------------------

function expiredInteraction(err) {
  return Boolean(err && (err.code === 10062 || err.code === 40060));
}

/**
 * Reply to (or update) an interaction with a failure card. Handles the two
 * cases that break naive handlers: an already-acknowledged interaction and an
 * expired one. Never throws.
 */
async function interactionError(interaction, reason, next) {
  const payload = { embeds: errorEmbeds(reason, next), flags: EPH, allowedMentions: { parse: [] } };
  try {
    if (interaction.deferred || interaction.replied) return await interaction.followUp(payload);
    return await interaction.reply(payload);
  } catch (err) {
    if (expiredInteraction(err) || isIgnorableDiscordError(err)) return null;
    warn('feedback', `could not send interaction error (${describeError(err)})`);
    return null;
  }
}

/** Same contract as interactionError, for a successful interaction. */
async function interactionSuccess(interaction, reason, next) {
  const payload = { embeds: successEmbeds(reason, next), flags: EPH, allowedMentions: { parse: [] } };
  try {
    if (interaction.deferred || interaction.replied) return await interaction.followUp(payload);
    return await interaction.reply(payload);
  } catch (err) {
    if (expiredInteraction(err) || isIgnorableDiscordError(err)) return null;
    warn('feedback', `could not send interaction success (${describeError(err)})`);
    return null;
  }
}

/** A one-line ephemeral notice (no embed) for tiny acknowledgements. */
async function interactionNotice(interaction, text) {
  const payload = { content: clamp(normalizeBody(text) || COPY.unknown, LIMITS.content), flags: EPH };
  try {
    if (interaction.deferred || interaction.replied) return await interaction.followUp(payload);
    return await interaction.reply(payload);
  } catch (err) {
    if (expiredInteraction(err) || isIgnorableDiscordError(err)) return null;
    warn('feedback', `could not send interaction notice (${describeError(err)})`);
    return null;
  }
}

module.exports = {
  EPH,
  cleanReason,
  withNext,
  errorSpec,
  successSpec,
  warningSpec,
  errorEmbeds,
  successEmbeds,
  warningEmbeds,
  replyError,
  replySuccess,
  replyWarning,
  interactionError,
  interactionSuccess,
  interactionNotice,
  expiredInteraction,
};
