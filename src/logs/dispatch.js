'use strict';

const { sendLog } = require('./logger');
const catalog = require('./catalog');
const toggles = require('./toggles');
const { buildCard } = require('./card');
const journal = require('./journal');
const { warn } = require('../utils/errors');

// The one door every log line goes through.
//
// emit() answers three questions in order: does the event exist, is it (and its
// category) switched on, and where does the category write? Then it renders the
// house card and hands the payload to logger.sendLog - the same sender the
// ticket and protection logs already use, so there is exactly one send path.
//
// A repeated emit for the same target+event inside DEDUPE_MS is dropped: the
// audit-log handlers and the command handlers both observe a ban, a kick or a
// timeout, and the room must not get two cards for one action.

const DEDUPE_MS = 5000;
const recent = new Map();

function dedupeKey(ev, ctx) {
  const guild = ctx?.guild?.id || '';
  const target = ctx?.member?.id || ctx?.user?.id || ctx?.target?.id || ctx?.target || '';
  return `${guild}:${ev.id}:${target}`;
}

function isDuplicate(key) {
  const at = recent.get(key);
  const now = Date.now();
  if (at && now - at < DEDUPE_MS) return true;
  recent.set(key, now);
  if (recent.size > 500) {
    for (const [k, t] of recent) if (now - t > DEDUPE_MS) recent.delete(k);
  }
  return false;
}

/**
 * Log one event. Returns the sent message, or null when nothing was sent.
 * ctx is described in card.buildCard; `silentDedupe` skips the dedupe check.
 */
async function emit(app, eventId, ctx = {}) {
  const ev = catalog.event(eventId);
  if (!ev) {
    warn('logs', `unknown log event "${eventId}"`);
    return null;
  }
  if (!toggles.categoryEnabled(app, ev.category)) return null;
  if (!toggles.eventEnabled(app, ev.id)) return null;
  const channelId = toggles.categoryChannel(app, ev.category);
  if (!channelId) {
    warn('logs', `no room configured for category ${ev.category} (event ${ev.id})`);
    return null;
  }
  const key = dedupeKey(ev, ctx);
  if (!ctx.silentDedupe && isDuplicate(key)) return null;
  try {
    const payload = await buildCard(app, ev, ctx);
    const sent = await sendLog(app, ev.category, payload, channelId);
    if (sent && !ctx.journaled) {
      // Keep a bounded record of what was written so stats and CSV exports do
      // not depend on Discord history. A moderation action is recorded by
      // moderation.logModeration instead (ctx.journaled), so it counts even
      // when the mod room is switched off.
      const first = (ctx.changes || []).find((c) => c && (c.value !== undefined || c.after !== undefined));
      journal.record(app, {
        category: ev.category,
        event: ev.id,
        guildId: ctx.guild?.id,
        actorId: ctx.moderator?.id || ctx.member?.id || ctx.user?.id,
        targetId: ctx.target?.id,
        channelId: ctx.channel?.id || ctx.channel || null,
        reason: ctx.reason || null,
        summary: first ? String(first.value ?? first.after ?? '') : null,
      });
    }
    return sent;
  } catch (err) {
    warn('logs', `failed to log ${ev.id}`, err);
    return null;
  }
}

/** True when the event would actually be written (handlers use it to skip work). */
function enabled(app, eventId) {
  return toggles.shouldLog(app, eventId);
}

function _resetDedupe() {
  recent.clear();
}

module.exports = { emit, enabled, _resetDedupe, DEDUPE_MS };
