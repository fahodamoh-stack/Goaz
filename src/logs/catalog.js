'use strict';

// The single registry of everything the bot logs.
//
// One category -> one room -> one toggle per event. Nothing here sends or
// renders: dispatch.js reads this to decide, card.js renders it, events.js
// feeds it. Adding an event means adding one entry here and one handler in
// events.js - never a second logging path.
//
// `route` is the legacy log key the event used before the rebuild; it is kept
// so an existing server keeps landing in the rooms it already has until the
// owner points a category somewhere else.

const CATEGORIES = [
  {
    key: 'members',
    label: 'Members',
    labelAr: 'الأعضاء',
    route: 'memberLogs',
    room: 'logs-members',
    events: [
      { id: 'memberJoin', label: 'Member joined', labelAr: 'عضو دخل', emoji: 'memberJoin', color: 'success' },
      { id: 'memberLeave', label: 'Member left', labelAr: 'عضو خرج', emoji: 'memberLeave', color: 'error' },
      { id: 'botAdded', label: 'Bot added', labelAr: 'بوت دخل', emoji: 'memberJoin', color: 'success' },
      { id: 'botRemoved', label: 'Bot removed', labelAr: 'بوت خرج', emoji: 'memberLeave', color: 'error' },
      { id: 'nicknameUpdate', label: 'Nickname updated', labelAr: 'اسم مستعار اتغير', emoji: 'nickname' },
      { id: 'roleGiven', label: 'Role given', labelAr: 'رتبة اتاخدت', emoji: 'check', color: 'success' },
      { id: 'roleTaken', label: 'Role taken', labelAr: 'رتبة اتشالت', emoji: 'error', color: 'warning' },
      {
        id: 'membersPruned',
        label: 'Members pruned',
        labelAr: 'أعضاء اتمسحوا',
        emoji: 'memberLeave',
        color: 'warning',
      },
      { id: 'serverAvatar', label: 'Server avatar changed', labelAr: 'صورة العضو اتغيرت', emoji: 'avatar' },
    ],
  },
  {
    key: 'messages',
    label: 'Messages',
    labelAr: 'الرسايل',
    route: 'deletedMessages',
    room: 'logs-messages',
    events: [
      {
        id: 'messageDelete',
        label: 'Message deleted',
        labelAr: 'رسالة اتمسحت',
        emoji: 'messageDelete',
        color: 'error',
      },
      { id: 'messageEdit', label: 'Message edited', labelAr: 'رسالة اتعدلت', emoji: 'messageUpdate', color: 'warning' },
      {
        id: 'messageBulkDelete',
        label: 'Messages bulk deleted',
        labelAr: 'رسايل اتمسحت بالجملة',
        emoji: 'bulkDelete',
        color: 'error',
      },
      {
        id: 'attachmentDelete',
        label: 'Attachment deleted',
        labelAr: 'مرفق اتمسح',
        emoji: 'messageDelete',
        color: 'warning',
      },
      { id: 'pollDeleted', label: 'Poll deleted', labelAr: 'تصويت اتمسح', emoji: 'messageDelete' },
      {
        id: 'threadMessageDelete',
        label: 'Thread message deleted',
        labelAr: 'رسالة في ثريد اتمسحت',
        emoji: 'messageDelete',
      },
      {
        id: 'threadMessageEdit',
        label: 'Thread message edited',
        labelAr: 'رسالة في ثريد اتعدلت',
        emoji: 'messageUpdate',
      },
      { id: 'threadCreate', label: 'Thread created', labelAr: 'ثريد اتفتح', emoji: 'channel', color: 'success' },
      { id: 'threadDelete', label: 'Thread deleted', labelAr: 'ثريد اتمسح', emoji: 'channel', color: 'error' },
      { id: 'threadUpdate', label: 'Thread updated', labelAr: 'ثريد اتعدل', emoji: 'channel' },
      { id: 'threadClosed', label: 'Thread closed', labelAr: 'ثريد اتقفل', emoji: 'channel', color: 'warning' },
      {
        id: 'threadReopened',
        label: 'Thread reopened',
        labelAr: 'ثريد اتفضل تاني',
        emoji: 'channel',
        color: 'success',
      },
      { id: 'threadLocked', label: 'Thread locked', labelAr: 'ثريد اتقفل نهائي', emoji: 'channel', color: 'warning' },
      { id: 'threadUnlocked', label: 'Thread unlocked', labelAr: 'ثريد اتفتح', emoji: 'channel', color: 'success' },
      { id: 'threadMemberJoin', label: 'Thread member joined', labelAr: 'عضو دخل ثريد', emoji: 'memberJoin' },
      { id: 'threadMemberLeave', label: 'Thread member left', labelAr: 'عضو خرج من ثريد', emoji: 'memberLeave' },
      { id: 'messagePinned', label: 'Message pinned', labelAr: 'رسالة اتثبتت', emoji: 'check', color: 'success' },
      { id: 'messageUnpinned', label: 'Message unpinned', labelAr: 'رسالة اتشالت من التثبيت', emoji: 'info' },
      { id: 'reactionRemoved', label: 'Reaction removed', labelAr: 'رياكشن اتشال', emoji: 'info' },
      { id: 'reactionsCleared', label: 'Reactions cleared', labelAr: 'كل الرياكشنز اتشالت', emoji: 'info' },
      {
        id: 'automodBlocked',
        label: 'AutoMod blocked a message',
        labelAr: 'أوتو مود منع رسالة',
        emoji: 'protection',
        color: 'error',
      },
    ],
  },
  {
    key: 'voice',
    label: 'Voice',
    labelAr: 'الصوت',
    route: 'voiceLogs',
    room: 'logs-voice',
    events: [
      { id: 'voiceJoin', label: 'Voice joined', labelAr: 'دخل روم صوتي', emoji: 'voice', color: 'success' },
      { id: 'voiceLeave', label: 'Voice left', labelAr: 'خرج من الروم الصوتي', emoji: 'voice', color: 'error' },
      { id: 'voiceMove', label: 'Voice moved', labelAr: 'اتنقل بين الرومات', emoji: 'voice' },
      {
        id: 'voiceDisconnect',
        label: 'Disconnected from voice',
        labelAr: 'اتطرد من الروم الصوتي',
        emoji: 'voice',
        color: 'error',
      },
      { id: 'serverMute', label: 'Server muted', labelAr: 'اتكتم', emoji: 'voice', color: 'warning' },
      { id: 'serverUnmute', label: 'Server unmuted', labelAr: 'اتفك الكتم', emoji: 'voice', color: 'success' },
      { id: 'serverDeafen', label: 'Server deafened', labelAr: 'اتديفن', emoji: 'voice', color: 'warning' },
      { id: 'serverUndeafen', label: 'Server undeafened', labelAr: 'اتفك الديفن', emoji: 'voice', color: 'success' },
      { id: 'streamStart', label: 'Stream started', labelAr: 'بدأ بث', emoji: 'voice', color: 'success' },
      { id: 'streamStop', label: 'Stream ended', labelAr: 'خلص البث', emoji: 'voice' },
      { id: 'videoStart', label: 'Video started', labelAr: 'فتح الكاميرا', emoji: 'voice', color: 'success' },
      { id: 'videoStop', label: 'Video ended', labelAr: 'قفل الكاميرا', emoji: 'voice' },
      { id: 'stageStarted', label: 'Stage started', labelAr: 'ستيج بدأ', emoji: 'voice', color: 'success' },
      { id: 'stageEnded', label: 'Stage ended', labelAr: 'ستيج خلص', emoji: 'voice' },
      { id: 'stageUpdated', label: 'Stage updated', labelAr: 'ستيج اتعدل', emoji: 'voice' },
      { id: 'stageSpeakerInvited', label: 'Speaker invited', labelAr: 'متحدث اتدعي', emoji: 'voice', color: 'success' },
    ],
  },
  {
    key: 'actions',
    label: 'Actions',
    labelAr: 'الأكشنات',
    route: 'serverLogs',
    room: 'logs-actions',
    events: [
      { id: 'inviteCreate', label: 'Invite created', labelAr: 'دعوة اتعملت', emoji: 'invite', color: 'success' },
      { id: 'inviteDelete', label: 'Invite deleted', labelAr: 'دعوة اتمسحت', emoji: 'invite', color: 'error' },
      { id: 'emojiCreate', label: 'Emoji created', labelAr: 'ايموجي اتعمل', emoji: 'server', color: 'success' },
      { id: 'emojiDelete', label: 'Emoji deleted', labelAr: 'ايموجي اتمسح', emoji: 'server', color: 'error' },
      { id: 'emojiUpdate', label: 'Emoji updated', labelAr: 'ايموجي اتعدل', emoji: 'server' },
      { id: 'eventCreated', label: 'Event created', labelAr: 'فعالية اتعملت', emoji: 'channel', color: 'success' },
      { id: 'eventDeleted', label: 'Event deleted', labelAr: 'فعالية اتمسحت', emoji: 'channel', color: 'error' },
      { id: 'eventUpdated', label: 'Event updated', labelAr: 'فعالية اتعدلت', emoji: 'channel' },
      { id: 'stickerCreate', label: 'Sticker created', labelAr: 'ستيكر اتعمل', emoji: 'server', color: 'success' },
      { id: 'stickerDelete', label: 'Sticker deleted', labelAr: 'ستيكر اتمسح', emoji: 'server', color: 'error' },
      { id: 'stickerUpdate', label: 'Sticker updated', labelAr: 'ستيكر اتعدل', emoji: 'server' },
      {
        id: 'soundboardAdd',
        label: 'Soundboard sound added',
        labelAr: 'صوت ساوند بورد اتضاف',
        emoji: 'voice',
        color: 'success',
      },
      {
        id: 'soundboardDelete',
        label: 'Soundboard sound removed',
        labelAr: 'صوت ساوند بورد اتمسح',
        emoji: 'voice',
        color: 'error',
      },
      { id: 'soundboardUpdate', label: 'Soundboard sound updated', labelAr: 'صوت ساوند بورد اتعدل', emoji: 'voice' },
      {
        id: 'automodRuleCreate',
        label: 'AutoMod rule created',
        labelAr: 'قاعدة أوتو مود اتعملت',
        emoji: 'protection',
        color: 'success',
      },
      {
        id: 'automodRuleDelete',
        label: 'AutoMod rule deleted',
        labelAr: 'قاعدة أوتو مود اتمسحت',
        emoji: 'protection',
        color: 'error',
      },
      { id: 'automodRuleUpdate', label: 'AutoMod rule updated', labelAr: 'قاعدة أوتو مود اتعدلت', emoji: 'protection' },
    ],
  },
  {
    key: 'channels',
    label: 'Channels',
    labelAr: 'الرومات',
    route: 'channelLogs',
    room: 'logs-channels',
    events: [
      { id: 'channelCreate', label: 'Channel created', labelAr: 'روم اتعمل', emoji: 'channel', color: 'success' },
      { id: 'channelDelete', label: 'Channel deleted', labelAr: 'روم اتمسح', emoji: 'channel', color: 'error' },
      { id: 'channelUpdate', label: 'Channel updated', labelAr: 'روم اتعدل', emoji: 'channel' },
      { id: 'channelsReordered', label: 'Channels reordered', labelAr: 'ترتيب الرومات اتغير', emoji: 'channel' },
      {
        id: 'channelPermissions',
        label: 'Channel permissions changed',
        labelAr: 'صلاحيات روم اتغيرت',
        emoji: 'protection',
      },
      { id: 'webhookCreate', label: 'Webhook created', labelAr: 'ويب هوك اتعمل', emoji: 'channel', color: 'success' },
      { id: 'webhookDelete', label: 'Webhook deleted', labelAr: 'ويب هوك اتمسح', emoji: 'channel', color: 'error' },
      { id: 'webhookUpdate', label: 'Webhook updated', labelAr: 'ويب هوك اتعدل', emoji: 'channel' },
      { id: 'channelFollowed', label: 'Channel followed', labelAr: 'روم اتعمله متابعة', emoji: 'channel' },
    ],
  },
  {
    key: 'server',
    label: 'Server',
    labelAr: 'السيرفر',
    route: 'serverLogs',
    room: 'logs-server',
    events: [
      { id: 'serverUpdate', label: 'Server updated', labelAr: 'السيرفر اتعدل', emoji: 'server' },
      { id: 'serverIcon', label: 'Server icon changed', labelAr: 'أيقونة السيرفر اتغيرت', emoji: 'server' },
      { id: 'serverBanner', label: 'Server banner changed', labelAr: 'بانر السيرفر اتغير', emoji: 'server' },
      { id: 'serverBoost', label: 'Server boosted', labelAr: 'السيرفر اتعمله بوست', emoji: 'boost', color: 'success' },
      {
        id: 'serverBoostRemoved',
        label: 'Server boost removed',
        labelAr: 'بوست السيرفر اتشال',
        emoji: 'boost',
        color: 'warning',
      },
    ],
  },
  {
    key: 'roles',
    label: 'Roles',
    labelAr: 'الرتب',
    route: 'roleLogs',
    room: 'logs-roles',
    events: [
      { id: 'roleCreate', label: 'Role created', labelAr: 'رتبة اتعملت', emoji: 'server', color: 'success' },
      { id: 'roleDelete', label: 'Role deleted', labelAr: 'رتبة اتمسحت', emoji: 'server', color: 'error' },
      { id: 'roleUpdate', label: 'Role updated', labelAr: 'رتبة اتعدلت', emoji: 'server' },
      { id: 'rolePermissions', label: 'Role permissions changed', labelAr: 'صلاحيات رتبة اتغيرت', emoji: 'protection' },
      { id: 'roleIcon', label: 'Role icon changed', labelAr: 'أيقونة رتبة اتغيرت', emoji: 'server' },
    ],
  },
  {
    key: 'mod',
    label: 'Mod actions',
    labelAr: 'أكشنات الإدارة',
    route: 'moderationLogs',
    room: 'logs-mod',
    events: [
      { id: 'ban', label: 'Member banned', labelAr: 'عضو اتبند', emoji: 'ban', color: 'error' },
      { id: 'unban', label: 'Member unbanned', labelAr: 'الباند اتفك', emoji: 'unban', color: 'success' },
      { id: 'kick', label: 'Member kicked', labelAr: 'عضو اتطرد', emoji: 'kick', color: 'error' },
      { id: 'timeout', label: 'Member timed out', labelAr: 'عضو اتاخد تايم أوت', emoji: 'timeout', color: 'warning' },
      { id: 'timeoutRemoved', label: 'Timeout removed', labelAr: 'التايم أوت اتفك', emoji: 'check', color: 'success' },
      { id: 'warn', label: 'Member warned', labelAr: 'عضو اتاخد تحذير', emoji: 'timeout', color: 'warning' },
      { id: 'warnRemoved', label: 'Warning removed', labelAr: 'التحذير اتشال', emoji: 'check', color: 'success' },
    ],
  },
];

const EVENT_INDEX = new Map();
for (const category of CATEGORIES) {
  for (const event of category.events) {
    EVENT_INDEX.set(event.id, { ...event, category: category.key });
  }
}

const CATEGORY_INDEX = new Map(CATEGORIES.map((c) => [c.key, c]));

/** Every event id, in catalog order. */
const EVENT_IDS = [...EVENT_INDEX.keys()];

function category(key) {
  return CATEGORY_INDEX.get(String(key || '').toLowerCase()) || null;
}

function event(id) {
  return EVENT_INDEX.get(String(id || '')) || null;
}

/** Category key -> its events, or null. */
function eventsOf(key) {
  const c = category(key);
  return c ? c.events.map((e) => ({ ...e, category: c.key })) : null;
}

module.exports = { CATEGORIES, CATEGORY_INDEX, EVENT_INDEX, EVENT_IDS, category, event, eventsOf };
