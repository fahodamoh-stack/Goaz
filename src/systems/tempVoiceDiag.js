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
  manageMessages: { key: 'ManageMessages', name: 'Manage Messages' },
  moveMembers: { key: 'MoveMembers', name: 'Move Members' },
  muteMembers: { key: 'MuteMembers', name: 'Mute Members' },
  viewChannel: { key: 'ViewChannel', name: 'View Channel' },
};

// What each action is called when it has to say it failed, and which permission
// Discord names when it refuses that action.
const ACTIONS = {
  create: { label: 'أفتح الروم', perm: 'manageChannels' },
  rename: { label: 'أغير اسم الروم', perm: 'manageChannels' },
  edit: { label: 'أعدّل الروم', perm: 'manageChannels' },
  limit: { label: 'أغير حد الأعضاء', perm: 'manageChannels' },
  bitrate: { label: 'أغير جودة الصوت', perm: 'manageChannels' },
  privacy: { label: 'أقفل الروم', perm: 'manageChannels' },
  hide: { label: 'أخفي الروم', perm: 'manageChannels' },
  close: { label: 'أقفل الروم على الأعضاء', perm: 'manageChannels' },
  delete: { label: 'أحذف الروم', perm: 'manageChannels' },
  region: { label: 'أغير المنطقة', perm: 'manageChannels' },
  waiting: { label: 'أعمل غرفة الانتظار', perm: 'manageChannels' },
  chat: { label: 'أغير حالة الشات', perm: 'manageChannels' },
  clearchat: { label: 'أمسح الشات', perm: 'manageMessages' },
  kick: { label: 'أطرد العضو', perm: 'moveMembers' },
  muteall: { label: 'أكتم الجميع', perm: 'muteMembers' },
  speakers: { label: 'أحدد المتحدثين', perm: 'muteMembers' },
  transfer: { label: 'أنقل الملكية', perm: 'manageChannels' },
  trusted: { label: 'أوثّق العضو', perm: 'manageChannels' },
  untrust: { label: 'ألغي التوثيق', perm: 'manageChannels' },
  block: { label: 'أحظر العضو', perm: 'manageChannels' },
  unblock: { label: 'أفك الحظر', perm: 'manageChannels' },
  invite: { label: 'أجيب رابط الروم', perm: null },
  pull: { label: 'أسحب العضو من غرفة الانتظار', perm: 'moveMembers' },
  move: { label: 'أنقلك على رومك', perm: 'moveMembers' },
};

function labelOf(action) {
  return (ACTIONS[action] || {}).label || 'أعمل ده';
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

// Checked before a room is created: the bot's own permissions in the guild and
// in the target category, then the position of its top role against the roles
// it has to write into the new room.
function preflightCreate(guild, categoryId, { roleIds = [] } = {}) {
  const me = guild?.members?.me;
  if (!me) {
    return {
      ok: false,
      reason: 'no-bot-member',
      line: 'مش لاقي عضوية البوت في السيرفر — ضيفه تاني أو راجع إنه لسه موجود.',
    };
  }
  const guildPerms = permissionsIn(me, null);
  if (guildPerms && !guildPerms.has(PERMISSIONS.manageChannels.key)) {
    return {
      ok: false,
      reason: 'no-manage-channels',
      line: 'معنديش صلاحية **Manage Channels** في السيرفر — ضيفها لرول البوت.',
    };
  }
  const category = categoryId ? guild.channels?.cache?.get?.(String(categoryId)) : null;
  if (category) {
    const perms = permissionsIn(me, category);
    if (perms && !perms.has(PERMISSIONS.viewChannel.key)) {
      return {
        ok: false,
        reason: 'no-view-category',
        line: `معنديش صلاحية **View Channel** في كاتيجوري «${category.name}» — البوت مش شايفه.`,
      };
    }
    if (perms && !perms.has(PERMISSIONS.manageChannels.key)) {
      return {
        ok: false,
        reason: 'no-manage-category',
        line: `معنديش صلاحية **Manage Channels** في كاتيجوري «${category.name}» — الكاتيجوري واخد الصلاحية deny.`,
      };
    }
  }
  // The role position is checked here but never used to block: Discord applies
  // its hierarchy rule at write time, and refusing a create that would have
  // worked is worse than the message it saves. The name goes back with the
  // result so a real 50013 can say exactly which role is in the way.
  const blocked = roleAboveBot(guild, roleIds);
  return { ok: true, reason: null, line: '', roleAbove: blocked ? blocked.name : null };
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
      line: `مقدرتش ${labelOf(action)}: معنديش صلاحية **${PERMISSIONS[key].name}** في الروم ده.`,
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
      return `مقدرتش ${label} — رول البوت تحت رول «${blocked.name}» اللي لازم أديله صلاحية، ارفع رول البوت فوقه.`;
    }
    const perm = permNameOf(action);
    return perm
      ? `مقدرتش ${label} — البوت ناقصه صلاحية **${perm}** في الروم أو الكاتيجوري.`
      : `مقدرتش ${label} — صلاحية ناقصة (50013).`;
  }
  if (code === 50001) return `مقدرتش ${label} — البوت مش شايف الروم أو الكاتيجوري (Missing Access).`;
  if (code === 10003) return `مقدرتش ${label} — الروم مش موجود، شكله اتحذف.`;
  if (code === 10008) return `مقدرتش ${label} — الرسالة مش موجودة.`;
  if (code === 50035) return `مقدرتش ${label} — القيمة مرفوضة من ديسكورد.`;
  if (code === 429 || (err && err.status === 429))
    return `مقدرتش ${label} — ديسكورد بيهدّي الطلبات دلوقتي، جرّب بعد شوية.`;
  if (code) return `مقدرتش ${label} — ديسكورد رجّع كود ${code}: ${(err && err.message) || 'خطأ غير معروف'}`;
  return `مقدرتش ${label} — ${(err && err.message) || 'خطأ غير معروف'}`;
}

module.exports = {
  ACTIONS,
  PERMISSIONS,
  describe,
  labelOf,
  permNameOf,
  preflightChannel,
  preflightCreate,
  roleAboveBot,
};
