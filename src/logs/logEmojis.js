'use strict';

// Central map: log event -> one of the bot's own application emojis.
//
// Every id below is a real application emoji (the full list lives in
// docs/application-emojis.json, scraped from the Developer Portal). Nothing is
// invented here: an event with no matching emoji simply gets no emoji.
// The map only stores the id - utils/emoji.resolveEmojiText turns it into the
// right <:name:id> / <a:name:id> text at runtime (it knows which are animated).

const LOG_EMOJI_IDS = {
  // members
  memberJoin: '1581576408088453261', // logJoin
  memberLeave: '1581576410890248292', // logLeave
  memberUpdate: '1581576405043388486', // logEdit
  invite: '1581576408088453261', // logJoin
  nickname: '1581576486085853254', // tvName
  username: '1580575015898980373', // user_group
  avatar: '1581576457774309428', // pictureIcon
  timeout: '1579914731689345105', // 687088kawaiicaution
  boost: '1581576396050792660', // logBoost
  // messages
  messageDelete: '1581576401952186438', // logDelete
  messageUpdate: '1581576405043388486', // logEdit
  bulkDelete: '1581576401952186438', // logDelete
  // voice / channels / server
  voice: '1581576416024076339', // logVoice
  channel: '1581576398919704697', // logChannel
  server: '1581576460349472818', // settingsGear
  // moderation
  ban: '1583517588200366132', // ban
  unban: '1583389551148277770', // remove
  kick: '1581576483598766090', // tvKick
  protection: '1581576463113785354', // shieldProtect
  ticket: '1581576413318750218', // logTicket
  // generic
  check: '1570678793545322609', // 85322greencheck
  error: '1582727744457023498', // error
  info: '1582727775868162189', // info
};

const { resolveEmojiText } = require('../utils/emoji');

/** "<:name:id> " for the event, or '' when it has no emoji / cannot be resolved. */
async function logEmoji(client, guild, key) {
  const id = LOG_EMOJI_IDS[key];
  if (!id) return '';
  const text = await resolveEmojiText(client, id, guild);
  return text ? `${text} ` : '';
}

module.exports = { LOG_EMOJI_IDS, logEmoji };
