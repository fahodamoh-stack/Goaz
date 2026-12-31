'use strict';

const { COLORS } = require('./cards');
const { securityEvent, alertOwner } = require('./log');
const { isTrusted } = require('./trust');
const { warn } = require('../utils/errors');

// Beast mode.
//
// A switch with one meaning: while it is on, the bot stops waiting for a
// per-user threshold and punishes every risky action the moment it is seen.
// Anti-raid flips it on automatically when a raid is detected, and it can be
// turned off by hand at any time (.beast off), which is the way out.
const CFG_KEY = 'security.beast.config';
const STATE_KEY = 'security.beast.state';

const DEFAULTS = Object.freeze({
  enabled: false, // the switch itself
  autoFromRaid: true, // anti-raid turns it on
  durationMinutes: 0, // 0 = stays on until switched off
  action: 'timeout', // 'ban' | 'kick' | 'timeout'
  timeoutMinutes: 60,
  punishAdminAbuse: true, // also punish the executor of an unauthorized admin grant
});

function cfg(app) {
  const fromConfig = app.config?.security?.beast;
  const stored = app.store?.getPath?.(CFG_KEY, null);
  const merged = {
    ...DEFAULTS,
    ...(fromConfig && typeof fromConfig === 'object' ? fromConfig : {}),
    ...(stored && typeof stored === 'object' ? stored : {}),
  };
  if (!['ban', 'kick', 'timeout'].includes(merged.action)) merged.action = 'timeout';
  merged.timeoutMinutes = Math.max(1, Number(merged.timeoutMinutes) || DEFAULTS.timeoutMinutes);
  merged.durationMinutes = Math.max(0, Number(merged.durationMinutes) || 0);
  return merged;
}

function setConfig(app, patch = {}) {
  const current = app.store?.getPath?.(CFG_KEY, null) || {};
  app.store.setPath(CFG_KEY, { ...current, ...patch });
  return cfg(app);
}

function getState(app) {
  const raw = app.store?.getPath?.(STATE_KEY, null);
  return raw && typeof raw === 'object' ? raw : null;
}

function setState(app, state) {
  app.store.setPath(STATE_KEY, state);
  return state;
}

/** On, and not past its expiry. */
function isActive(app, now = Date.now()) {
  const state = getState(app);
  if (!state || !state.active) return false;
  if (Number(state.endsAt || 0) && now >= Number(state.endsAt)) return false;
  return true;
}

async function activate(app, { reason = 'manual', by = null, guild = null } = {}) {
  const config = cfg(app);
  const now = Date.now();
  const state = {
    active: true,
    startedAt: now,
    endsAt: config.durationMinutes ? now + config.durationMinutes * 60 * 1000 : 0,
    reason,
    by: by ? String(by) : null,
  };
  setState(app, state);
  await securityEvent(app, {
    title: 'beast mode on',
    lines: [
      { name: 'السبب', value: reason },
      { name: 'شغّله', value: by ? `<@${by}>` : 'تلقائي' },
      { name: 'العقاب', value: config.action },
      { name: 'يقفل', value: state.endsAt ? `<t:${Math.floor(state.endsAt / 1000)}:R>` : 'بأمر `.beast off`' },
    ],
    color: COLORS.error,
  });
  if (guild) {
    await alertOwner(app, guild, {
      title: 'beast mode',
      lines: ['وحش الحماية اتشغل: أي تصرف خطر بيتعاقب فورًا من غير مهلة.', `السبب: ${reason}`, 'لإيقافه: `.beast off`'],
    });
  }
  return state;
}

async function deactivate(app, { reason = 'manual', by = null } = {}) {
  const wasActive = isActive(app);
  setState(app, { active: false, endedAt: Date.now(), reason, by: by ? String(by) : null });
  await securityEvent(app, {
    title: 'beast mode off',
    lines: [
      { name: 'الحالة', value: wasActive ? 'اتقفل' : 'كان مقفول أصلاً' },
      { name: 'قفله', value: by ? `<@${by}>` : 'تلقائي' },
      { name: 'السبب', value: reason },
    ],
    color: COLORS.success,
  });
  return { active: false, wasActive };
}

/**
 * Punish on sight. Called by every risk detector while the mode is on.
 * @returns {Promise<boolean>} true when a punishment was applied
 */
async function punish(app, member, { kind = 'risky action', reason = '' } = {}) {
  if (!member) return false;
  if (isTrusted(app, member)) return false;
  const config = cfg(app);
  let applied;
  try {
    if (config.action === 'ban') {
      await member.guild.members.ban(member.id, { reason: `Beast mode: ${kind}` });
      applied = 'حظر';
    } else if (config.action === 'kick') {
      await member.kick(`Beast mode: ${kind}`);
      applied = 'طرد';
    } else {
      await member.timeout(config.timeoutMinutes * 60 * 1000, `Beast mode: ${kind}`);
      applied = `تايم أوت ${config.timeoutMinutes} دقيقة`;
    }
  } catch (err) {
    warn('security', `beast mode could not punish ${member.id}`, err);
    await securityEvent(app, {
      title: 'beast mode punish failed',
      lines: [
        { name: 'العضو', value: `<@${member.id}>` },
        { name: 'النوع', value: kind },
        { name: 'الخطأ', value: 'صلاحيات أو ترتيب رتب' },
      ],
      color: COLORS.error,
    });
    return false;
  }
  await securityEvent(app, {
    title: 'beast mode punished',
    lines: [
      { name: 'العضو', value: `<@${member.id}> (${member.id})` },
      { name: 'النوع', value: kind },
      { name: 'السبب', value: reason || '—' },
      { name: 'الإجراء', value: applied },
    ],
    color: COLORS.error,
  });
  return true;
}

/** Anti-raid hook: a detected raid turns the mode on. */
async function onRaid(app, guild, reason) {
  const config = cfg(app);
  if (!config.enabled || !config.autoFromRaid) return false;
  if (isActive(app)) return false;
  await activate(app, { reason: `anti-raid: ${reason}`, by: null, guild });
  return true;
}

/**
 * Anti-nuke hook: an unauthorized Administrator grant while the mode is on
 * punishes the executor instead of only reverting the grant.
 */
async function onAdminGrant(app, guild, executor) {
  const config = cfg(app);
  if (!config.enabled || !config.punishAdminAbuse) return false;
  if (!isActive(app) || !executor || !guild) return false;
  const member = await guild.members?.fetch?.(executor.id).catch(() => null);
  if (!member) return false;
  return punish(app, member, { kind: 'منح Administrator بدون تصريح', reason: 'unauthorized admin grant' });
}

function sweep(app, now = Date.now()) {
  const state = getState(app);
  if (!state?.active) return false;
  if (!Number(state.endsAt || 0)) return false;
  if (now < Number(state.endsAt)) return false;
  setState(app, { ...state, active: false, endedAt: Number(state.endsAt), reason: 'expired' });
  return true;
}

module.exports = {
  CFG_KEY,
  STATE_KEY,
  DEFAULTS,
  cfg,
  setConfig,
  getState,
  isActive,
  activate,
  deactivate,
  punish,
  onRaid,
  onAdminGrant,
  sweep,
};
