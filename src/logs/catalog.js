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
    label: 'Members', labelAr: 'Members',
    route: 'memberLogs',
    room: 'logs-members',
    events: [
      { id: 'memberJoin', label: 'Member joined', labelAr: 'Member joined', emoji: 'memberJoin', color: 'success' },
      { id: 'memberLeave', label: 'Member left', labelAr: 'Member left', emoji: 'memberLeave', color: 'error' },
      { id: 'botAdded', label: 'Bot added', labelAr: 'Bot added', emoji: 'memberJoin', color: 'success' },
      { id: 'botRemoved', label: 'Bot removed', labelAr: 'Bot removed', emoji: 'memberLeave', color: 'error' },
      { id: 'nicknameUpdate', label: 'Nickname updated', labelAr: 'Nickname updated', emoji: 'nickname' },
      { id: 'roleGiven', label: 'Role given', labelAr: 'Role given', emoji: 'check', color: 'success' },
      { id: 'roleTaken', label: 'Role taken', labelAr: 'Role taken', emoji: 'error', color: 'warning' },
      {
        id: 'membersPruned',
        label: 'Members pruned', labelAr: 'Members pruned',
        emoji: 'memberLeave',
        color: 'warning',
      },
      { id: 'serverAvatar', label: 'Server avatar changed', labelAr: 'Server avatar changed', emoji: 'avatar' },
    ],
  },
  {
    key: 'messages',
    label: 'Messages', labelAr: 'Messages',
    route: 'deletedMessages',
    room: 'logs-messages',
    events: [
      {
        id: 'messageDelete',
        label: 'Message deleted', labelAr: 'Message deleted',
        emoji: 'messageDelete',
        color: 'error',
      },
      { id: 'messageEdit', label: 'Message edited', labelAr: 'Message edited', emoji: 'messageUpdate', color: 'warning' },
      {
        id: 'messageBulkDelete',
        label: 'Messages bulk deleted', labelAr: 'Messages bulk deleted',
        emoji: 'bulkDelete',
        color: 'error',
      },
      {
        id: 'attachmentDelete',
        label: 'Attachment deleted', labelAr: 'Attachment deleted',
        emoji: 'messageDelete',
        color: 'warning',
      },
      { id: 'pollDeleted', label: 'Poll deleted', labelAr: 'Poll deleted', emoji: 'messageDelete' },
      {
        id: 'threadMessageDelete',
        label: 'Thread message deleted', labelAr: 'Thread message deleted',
        emoji: 'messageDelete',
      },
      {
        id: 'threadMessageEdit',
        label: 'Thread message edited', labelAr: 'Thread message edited',
        emoji: 'messageUpdate',
      },
      { id: 'threadCreate', label: 'Thread created', labelAr: 'Thread created', emoji: 'channel', color: 'success' },
      { id: 'threadDelete', label: 'Thread deleted', labelAr: 'Thread deleted', emoji: 'channel', color: 'error' },
      { id: 'threadUpdate', label: 'Thread updated', labelAr: 'Thread updated', emoji: 'channel' },
      { id: 'threadClosed', label: 'Thread closed', labelAr: 'Thread closed', emoji: 'channel', color: 'warning' },
      {
        id: 'threadReopened',
        label: 'Thread reopened', labelAr: 'Thread reopened',
        emoji: 'channel',
        color: 'success',
      },
      { id: 'threadLocked', label: 'Thread locked', labelAr: 'Thread locked', emoji: 'channel', color: 'warning' },
      { id: 'threadUnlocked', label: 'Thread unlocked', labelAr: 'Thread unlocked', emoji: 'channel', color: 'success' },
      { id: 'threadMemberJoin', label: 'Thread member joined', labelAr: 'Thread member joined', emoji: 'memberJoin' },
      { id: 'threadMemberLeave', label: 'Thread member left', labelAr: 'Thread member left', emoji: 'memberLeave' },
      { id: 'messagePinned', label: 'Message pinned', labelAr: 'Message pinned', emoji: 'check', color: 'success' },
      { id: 'messageUnpinned', label: 'Message unpinned', labelAr: 'Message unpinned', emoji: 'info' },
      { id: 'reactionRemoved', label: 'Reaction removed', labelAr: 'Reaction removed', emoji: 'info' },
      { id: 'reactionsCleared', label: 'Reactions cleared', labelAr: 'Reactions cleared', emoji: 'info' },
      {
        id: 'automodBlocked',
        label: 'AutoMod blocked a message', labelAr: 'AutoMod blocked a message',
        emoji: 'protection',
        color: 'error',
      },
    ],
  },
  {
    key: 'voice',
    label: 'Voice', labelAr: 'Voice',
    route: 'voiceLogs',
    room: 'logs-voice',
    events: [
      { id: 'voiceJoin', label: 'Voice joined', labelAr: 'Voice joined', emoji: 'voice', color: 'success' },
      { id: 'voiceLeave', label: 'Voice left', labelAr: 'Voice left', emoji: 'voice', color: 'error' },
      { id: 'voiceMove', label: 'Voice moved', labelAr: 'Voice moved', emoji: 'voice' },
      {
        id: 'voiceDisconnect',
        label: 'Disconnected from voice', labelAr: 'Disconnected from voice',
        emoji: 'voice',
        color: 'error',
      },
      { id: 'serverMute', label: 'Server muted', labelAr: 'Server muted', emoji: 'voice', color: 'warning' },
      { id: 'serverUnmute', label: 'Server unmuted', labelAr: 'Server unmuted', emoji: 'voice', color: 'success' },
      { id: 'serverDeafen', label: 'Server deafened', labelAr: 'Server deafened', emoji: 'voice', color: 'warning' },
      { id: 'serverUndeafen', label: 'Server undeafened', labelAr: 'Server undeafened', emoji: 'voice', color: 'success' },
      { id: 'streamStart', label: 'Stream started', labelAr: 'Stream started', emoji: 'voice', color: 'success' },
      { id: 'streamStop', label: 'Stream ended', labelAr: 'Stream ended', emoji: 'voice' },
      { id: 'videoStart', label: 'Video started', labelAr: 'Video started', emoji: 'voice', color: 'success' },
      { id: 'videoStop', label: 'Video ended', labelAr: 'Video ended', emoji: 'voice' },
      { id: 'stageStarted', label: 'Stage started', labelAr: 'Stage started', emoji: 'voice', color: 'success' },
      { id: 'stageEnded', label: 'Stage ended', labelAr: 'Stage ended', emoji: 'voice' },
      { id: 'stageUpdated', label: 'Stage updated', labelAr: 'Stage updated', emoji: 'voice' },
      { id: 'stageSpeakerInvited', label: 'Speaker invited', labelAr: 'Speaker invited', emoji: 'voice', color: 'success' },
    ],
  },
  {
    key: 'actions',
    label: 'Actions', labelAr: 'Actions',
    route: 'serverLogs',
    room: 'logs-actions',
    events: [
      { id: 'inviteCreate', label: 'Invite created', labelAr: 'Invite created', emoji: 'invite', color: 'success' },
      { id: 'inviteDelete', label: 'Invite deleted', labelAr: 'Invite deleted', emoji: 'invite', color: 'error' },
      { id: 'emojiCreate', label: 'Emoji created', labelAr: 'Emoji created', emoji: 'server', color: 'success' },
      { id: 'emojiDelete', label: 'Emoji deleted', labelAr: 'Emoji deleted', emoji: 'server', color: 'error' },
      { id: 'emojiUpdate', label: 'Emoji updated', labelAr: 'Emoji updated', emoji: 'server' },
      { id: 'eventCreated', label: 'Event created', labelAr: 'Event created', emoji: 'channel', color: 'success' },
      { id: 'eventDeleted', label: 'Event deleted', labelAr: 'Event deleted', emoji: 'channel', color: 'error' },
      { id: 'eventUpdated', label: 'Event updated', labelAr: 'Event updated', emoji: 'channel' },
      { id: 'stickerCreate', label: 'Sticker created', labelAr: 'Sticker created', emoji: 'server', color: 'success' },
      { id: 'stickerDelete', label: 'Sticker deleted', labelAr: 'Sticker deleted', emoji: 'server', color: 'error' },
      { id: 'stickerUpdate', label: 'Sticker updated', labelAr: 'Sticker updated', emoji: 'server' },
      {
        id: 'soundboardAdd',
        label: 'Soundboard sound added', labelAr: 'Soundboard sound added',
        emoji: 'voice',
        color: 'success',
      },
      {
        id: 'soundboardDelete',
        label: 'Soundboard sound removed', labelAr: 'Soundboard sound removed',
        emoji: 'voice',
        color: 'error',
      },
      { id: 'soundboardUpdate', label: 'Soundboard sound updated', labelAr: 'Soundboard sound updated', emoji: 'voice' },
      {
        id: 'automodRuleCreate',
        label: 'AutoMod rule created', labelAr: 'AutoMod rule created',
        emoji: 'protection',
        color: 'success',
      },
      {
        id: 'automodRuleDelete',
        label: 'AutoMod rule deleted', labelAr: 'AutoMod rule deleted',
        emoji: 'protection',
        color: 'error',
      },
      { id: 'automodRuleUpdate', label: 'AutoMod rule updated', labelAr: 'AutoMod rule updated', emoji: 'protection' },
    ],
  },
  {
    key: 'channels',
    label: 'Channels', labelAr: 'Channels',
    route: 'channelLogs',
    room: 'logs-channels',
    events: [
      { id: 'channelCreate', label: 'Channel created', labelAr: 'Channel created', emoji: 'channel', color: 'success' },
      { id: 'channelDelete', label: 'Channel deleted', labelAr: 'Channel deleted', emoji: 'channel', color: 'error' },
      { id: 'channelUpdate', label: 'Channel updated', labelAr: 'Channel updated', emoji: 'channel' },
      { id: 'channelsReordered', label: 'Channels reordered', labelAr: 'Channels reordered', emoji: 'channel' },
      {
        id: 'channelPermissions',
        label: 'Channel permissions changed', labelAr: 'Channel permissions changed',
        emoji: 'protection',
      },
      { id: 'webhookCreate', label: 'Webhook created', labelAr: 'Webhook created', emoji: 'channel', color: 'success' },
      { id: 'webhookDelete', label: 'Webhook deleted', labelAr: 'Webhook deleted', emoji: 'channel', color: 'error' },
      { id: 'webhookUpdate', label: 'Webhook updated', labelAr: 'Webhook updated', emoji: 'channel' },
      { id: 'channelFollowed', label: 'Channel followed', labelAr: 'Channel followed', emoji: 'channel' },
    ],
  },
  {
    key: 'server',
    label: 'Server', labelAr: 'Server',
    route: 'serverLogs',
    room: 'logs-server',
    events: [
      { id: 'serverUpdate', label: 'Server updated', labelAr: 'Server updated', emoji: 'server' },
      { id: 'serverIcon', label: 'Server icon changed', labelAr: 'Server icon changed', emoji: 'server' },
      { id: 'serverBanner', label: 'Server banner changed', labelAr: 'Server banner changed', emoji: 'server' },
      { id: 'serverBoost', label: 'Server boosted', labelAr: 'Server boosted', emoji: 'boost', color: 'success' },
      {
        id: 'serverBoostRemoved',
        label: 'Server boost removed', labelAr: 'Server boost removed',
        emoji: 'boost',
        color: 'warning',
      },
    ],
  },
  {
    key: 'roles',
    label: 'Roles', labelAr: 'Roles',
    route: 'roleLogs',
    room: 'logs-roles',
    events: [
      { id: 'roleCreate', label: 'Role created', labelAr: 'Role created', emoji: 'server', color: 'success' },
      { id: 'roleDelete', label: 'Role deleted', labelAr: 'Role deleted', emoji: 'server', color: 'error' },
      { id: 'roleUpdate', label: 'Role updated', labelAr: 'Role updated', emoji: 'server' },
      { id: 'rolePermissions', label: 'Role permissions changed', labelAr: 'Role permissions changed', emoji: 'protection' },
      { id: 'roleIcon', label: 'Role icon changed', labelAr: 'Role icon changed', emoji: 'server' },
    ],
  },
  {
    key: 'mod',
    label: 'Mod actions', labelAr: 'Mod actions',
    route: 'moderationLogs',
    room: 'logs-mod',
    events: [
      { id: 'ban', label: 'Member banned', labelAr: 'Member banned', emoji: 'ban', color: 'error' },
      { id: 'unban', label: 'Member unbanned', labelAr: 'Member unbanned', emoji: 'unban', color: 'success' },
      { id: 'kick', label: 'Member kicked', labelAr: 'Member kicked', emoji: 'kick', color: 'error' },
      { id: 'timeout', label: 'Member timed out', labelAr: 'Member timed out', emoji: 'timeout', color: 'warning' },
      { id: 'timeoutRemoved', label: 'Timeout removed', labelAr: 'Timeout removed', emoji: 'check', color: 'success' },
      { id: 'warn', label: 'Member warned', labelAr: 'Member warned', emoji: 'timeout', color: 'warning' },
      { id: 'warnRemoved', label: 'Warning removed', labelAr: 'Warning removed', emoji: 'check', color: 'success' },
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
