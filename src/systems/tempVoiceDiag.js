'use strict';

// Why a TempVoice action failed, said in Arabic and in words that name the
// real cause.
//
// Three things make a voice action fail and this module keeps them apart:
//   - a permission the bot does not hold in the category or the channel,
//   - a role sitting at or above the bot's own top role (Discord answers
//     50013 even when the permission box is ticked),
//   - an error Discord itself returned, which we translate by its code.
// A preflight only fails on something it can prove: when the data needed to
// judge is missing it stays quiet and the real error path answers instead.

// `key` is the permission name Discord accepts in a has() call; `name` is how
// it reads in a sentence.
const PERMISSIONS = {
  manageChannels: { key: 'ManageChannels', name: 'Manage Channels' },
  manageRoles: { key: 'ManageRoles', name: 'Manage Roles' },
  manageMessages: { key: 'ManageMessages', name: 'Manage Messages' },
  moveMembers: { key: 'MoveMembers', name: 'Move Members' },
  muteMembers: { key: 'MuteMembers', name: 'Mute Members' },
  viewChannel: { key: 'ViewChannel', name: 'View Channel' },
  connect: { key: 'Connect', name: 'Connect' },
};

// What each action is called when it has to say it failed, and which permission
// Discord names when it refuses that action.
const ACTIONS = {
  create: { label: 'create the room', perm: 'manageChannels' },
  rename: { label: 'rename the room', perm: 'manageChannels' },
  edit: { label: 'edit the room', perm: 'manageChannels' },
  limit: { label: 'change the member limit', perm: 'manageChannels' },
  bitrate: { label: 'change the bitrate', perm: 'manageChannels' },
  privacy: { label: 'lock the room', perm: 'manageChannels' },
  hide: { label: 'hide the room', perm: 'manageChannels' },
  close: { label: 'close the room to members', perm: 'manageChannels' },
  delete: { label: 'delete the room', perm: 'manageChannels' },
  region: { label: 'change the region', perm: 'manageChannels' },
  waiting: { label: 'create the waiting room', perm: 'manageChannels' },
  chat: { label: 'change the chat mode', perm: 'manageChannels' },
  clearchat: { label: 'clear the chat', perm: 'manageMessages' },
  kick: { label: 'kick that member', perm: 'moveMembers' },
  muteall: { label: 'mute everyone', perm: 'muteMembers' },
  speakers: { label: 'set the speakers', perm: 'muteMembers' },
  transfer: { label: 'transfer ownership', perm: 'manageChannels' },
  trusted: { label: 'trust that member', perm: 'manageChannels' },
  untrust: { label: 'remove the trust', perm: 'manageChannels' },
  block: { label: 'block that member', perm: 'manageChannels' },
  unblock: { label: 'unblock that member', perm: 'manageChannels' },
  invite: { label: 'get the room link', perm: null },
  pull: { label: 'pull the member out of the waiting room', perm: 'moveMembers' },
  move: { label: 'move you into your room', perm: 'moveMembers' },
};

function labelOf(action) {
  return (ACTIONS[action] || {}).label || 'do that';
}

function permNameOf(action) {
  const key = (ACTIONS[action] || {}).perm;
  return key && PERMISSIONS[key] ? PERMISSIONS[key].name : null;
}

// The bot's permissions in a channel, or in the guild when no channel is given.
// Null when the data is not readable, so a preflight never blocks on a guess.
function permissionsIn(member, channel) {
  try {
    const perms =
      channel && typeof member.permissionsIn === 'function' ? member.permissionsIn(channel) : member?.permissions;
    return perms && typeof perms.has === 'function' ? perms : null;
  } catch (_) {
    return null;
  }
}

function botTopRole(member) {
  const position = Number(member?.roles?.highest?.position);
  return Number.isFinite(position) && position > 0 ? position : 0;
}

// A role the bot has to write a permission overwrite for that sits at or above
// the bot's own top role. Discord refuses that with 50013 even when the bot
// holds Manage Channels, which is the case the old message never explained.
function roleAboveBot(guild, roleIds) {
  const me = guild?.members?.me;
  const top = botTopRole(me);
  if (!top || !Array.isArray(roleIds)) return null;
  for (const id of roleIds) {
    if (!id || String(id) === String(guild.id)) continue;
    const role = guild.roles?.cache?.get?.(String(id));
    const position = Number(role?.position);
    if (Number.isFinite(position) && position >= top) return role;
  }
  return null;
}

// Checked before a room is created: everything the call needs, and where it is
// missing. The category is checked on its own because a category that denies a
// permission takes it away even when the role holds it across the whole server —
// the most common cause of a create that "should" work.
function preflightCreate(guild, categoryId, { roleIds = [] } = {}) {
  const problems = [];
  const add = (reason, line) => problems.push({ reason, line });
  const me = guild?.members?.me;
  if (!me) {
    return {
      ok: false,
      reason: 'no-bot-member',
      line: 'I cannot find my own member in this server — add me again or check that I am still in it.',
      problems: [{ reason: 'no-bot-member', line: 'I cannot find my own member in this server.' }],
      roleAbove: null,
    };
  }

  // 1. the guild
  const guildPerms = permissionsIn(me, null);
  if (guildPerms && !guildPerms.has(PERMISSIONS.manageChannels.key)) {
    add('no-manage-channels-guild', 'I am missing **Manage Channels** in the server — add it to my role.');
  }
  if (guildPerms && !guildPerms.has(PERMISSIONS.manageRoles.key)) {
    add(
      'no-manage-roles-guild',
      'I am missing **Manage Roles** in the server — I need it to write the room permissions.',
    );
  }

  // 2. the category the room will be created in
  const category = categoryId ? guild.channels?.cache?.get?.(String(categoryId)) : null;
  const where = category ? `category "${category.name}" (${category.id})` : 'the category';
  if (category) {
    const perms = permissionsIn(me, category);
    if (perms && !perms.has(PERMISSIONS.viewChannel.key)) {
      add('no-view-category', `I am missing **View Channel** in ${where} — I cannot see the category.`);
    }
    if (perms && !perms.has(PERMISSIONS.connect.key)) {
      add('no-connect-category', `I am missing **Connect** in ${where} — I could not join the room I create.`);
    }
    if (perms && !perms.has(PERMISSIONS.manageChannels.key)) {
      add(
        'no-manage-category',
        `I am missing **Manage Channels** in ${where} — the category denies it, even though my role has it in the server.`,
      );
    }
    if (perms && !perms.has(PERMISSIONS.manageRoles.key)) {
      add(
        'no-manage-roles-category',
        `I am missing **Manage Roles** in ${where} — the category blocks it, and I need it to write the room permissions.`,
      );
    }
  }

  // 3. the role hierarchy, reported with the failure rather than blocking: a
  //    create that would have worked must never be refused on a guess.
  const blocked = roleAboveBot(guild, roleIds);
  const roleAbove = blocked ? blocked.name : null;
  return {
    ok: problems.length === 0,
    reason: problems.length ? problems[0].reason : null,
    line: problems.map((p) => p.line).join('\n'),
    problems,
    roleAbove,
  };
}

// Checked before an action on a room that already exists.
function preflightChannel(guild, channel, action) {
  const me = guild?.members?.me;
  const key = (ACTIONS[action] || {}).perm;
  if (!me || !channel || !key) return { ok: true, reason: null, line: '' };
  const perms = permissionsIn(me, channel);
  if (perms && !perms.has(PERMISSIONS[key].key)) {
    return {
      ok: false,
      reason: 'no-channel-perm',
      line: `I could not ${labelOf(action)}: I am missing **${PERMISSIONS[key].name}** in this room.`,
    };
  }
  return { ok: true, reason: null, line: '' };
}

// The one line a failed action answers with. Discord's own code decides the
// wording, so the reason is the real one and not a guess.
function describe(err, action, context = {}) {
  const label = labelOf(action);
  const code = err && typeof err.code === 'number' ? err.code : null;
  if (code === 50013) {
    const blocked = context.guild ? roleAboveBot(context.guild, context.roleIds || []) : null;
    if (blocked) {
      return `I could not ${label} — my role sits below "${blocked.name}", which I have to give permissions to. Move my role above it.`;
    }
    const perm = permNameOf(action);
    return perm
      ? `I could not ${label} — I am missing **${perm}** in the room or the category.`
      : `I could not ${label} — missing permissions (50013).`;
  }
  if (code === 50001) return `I could not ${label} — I cannot see the room or the category (Missing Access).`;
  if (code === 10003) return `I could not ${label} — the room is gone.`;
  if (code === 10008) return `I could not ${label} — that message no longer exists.`;
  if (code === 50035) return `I could not ${label} — Discord rejected the value.`;
  if (code === 429 || (err && err.status === 429))
    return `I could not ${label} — Discord is throttling requests, try again in a moment.`;
  if (code) return `I could not ${label} — Discord answered code ${code}: ${(err && err.message) || 'unknown error'}`;
  return `I could not ${label} — ${(err && err.message) || 'unknown error'}`;
}

// Everything Discord actually said, on one quiet line under the answer: the
// code, the HTTP status, the raw message and the target the call was made
// against. Nothing is guessed and nothing is dropped.
function detail(err, context = {}) {
  if (!err) return '';
  const parts = [];
  const code = err.code === undefined || err.code === null ? null : err.code;
  const status = err.httpStatus ?? err.status ?? null;
  if (code !== null) parts.push(`code ${code}`);
  if (status !== null) parts.push(`HTTP ${status}`);
  const raw = err.rawError?.message || err.message || null;
  if (raw) parts.push(String(raw));
  if (context.target) parts.push(`Target: ${context.target}`);
  if (context.action) parts.push(`Action: ${labelOf(context.action)}`);
  return parts.length ? `-# ${parts.join(' · ')}` : '';
}

module.exports = {
  detail,
  ACTIONS,
  PERMISSIONS,
  describe,
  labelOf,
  permNameOf,
  preflightChannel,
  preflightCreate,
  roleAboveBot,
};
