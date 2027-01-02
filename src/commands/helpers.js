'use strict';

const { quick, adminReply, success, resultEmbed } = require('../utils/reply');
const { resolveTarget } = require('../utils/resolveTarget');
const { canModerate, botMember, isSuperuserId } = require('../utils/permissions');
const { logModeration } = require('../moderation/moderation');
const { describeError, warn } = require('../utils/errors');

const TARGET_HELP = 'Mention a member, reply to their message, or give an ID / name.';
const PROTECTED_OWNER_REPLY = 'That account is protected; the bot does nothing to it.';

function isProtectedOwner(app, id) {
  return isSuperuserId(app, id);
}

async function needTarget({ app, message, args }, { requireMember = false } = {}) {
  const t = await resolveTarget(app, message, args);
  if (!t) {
    await quick(message, TARGET_HELP);
    return null;
  }
  if (isProtectedOwner(app, t.id)) {
    await quick(message, PROTECTED_OWNER_REPLY);
    return null;
  }
  if (requireMember && !t.member) {
    await quick(message, 'That user is not in this server.');
    return null;
  }
  return t;
}

// Hierarchy guard. Returns true when allowed; otherwise replies with the reason.
async function guardHierarchy({ app, message }, target) {
  if (target && isProtectedOwner(app, target.id || target.user?.id)) {
    await quick(message, PROTECTED_OWNER_REPLY);
    return false;
  }
  if (!target.member) return true;
  const check = canModerate(message.member, target.member, botMember(message.guild), app);
  if (!check.ok) {
    await quick(message, check.reason);
    return false;
  }
  return true;
}

async function fail(message, err, what) {
  warn('commands', `${what} failed`, err);
  await quick(message, `${what} failed: ${describeError(err)}`);
}

// Success path: the result goes out as the big "mission completed" embed (kept
// 5 min, or 5 s when quickReply), then the moderation log and success reaction.
async function finish(ctx, { text, payload = null, target, command, reason, log = true, extra, quickReply = false }) {
  const { app, message } = ctx;
  if (payload) {
    // A caller that built its own card (the warn record) sends that instead of
    // the generic result embed; the log and the success reaction are the same.
    quickReply ? await quick(message, payload) : await adminReply(message, payload);
  } else if (text) {
    const embed = { embeds: [resultEmbed(message, text, command)] };
    quickReply ? await quick(message, embed) : await adminReply(message, embed);
  }
  if (log) {
    await logModeration(app, {
      guild: message.guild,
      moderator: message.author,
      target: target?.user || target,
      command,
      reason,
      channel: message.channel,
      extra,
    });
  }
  await success(app, message);
}

module.exports = { needTarget, guardHierarchy, fail, finish, TARGET_HELP, isProtectedOwner };
