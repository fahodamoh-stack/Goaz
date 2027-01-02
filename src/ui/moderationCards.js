'use strict';

// The moderation record cards: one warning, and the member's warning history.
//
// Same plate as the rank, level-up and wallet cards: the member's avatar alone
// (no banner), their name, the count as the hero number and the escalation rail
// under it, then one row per fact with the label on the left and the value in a
// pill on the right. Nothing chains two facts into a sentence, and the member
// is never shown as a raw id.
const { MessageFlags } = require('discord.js');
const { card, statRow, factRow, detailRow, avatarUrl, buttonRow } = require('./cardMessage');
const { profileHeader } = require('./profileHeader');
const { COLORS, CONTAINER_NEUTRAL, NOCTURNE } = require('./tokens');

const ACCENT = CONTAINER_NEUTRAL;
const ESCALATION_STEPS = 3;

function displayNameOf(user) {
  if (!user) return 'Unknown';
  return (
    user.displayName ||
    user.globalName ||
    user.username ||
    user.user?.globalName ||
    user.user?.username ||
    String(user.id || 'Unknown')
  );
}

function moderatorNameOf(moderator) {
  if (!moderator) return 'Unknown';
  return displayNameOf(moderator);
}

// The next step on the escalation ladder, in the owner's rules: the first warn
// announces the timeout, the second applies it, the third resets the member.
function nextStepText(total, { timeoutApplied = false } = {}) {
  if (total <= 0) return 'No warning recorded';
  if (total === 1) return 'Timeout at warning 2';
  if (total === 2) return timeoutApplied ? 'One minute timeout applied' : 'One minute timeout at warning 3';
  return 'Data and staff roles reset';
}

function caseNumber(total) {
  return `#${String(Math.max(0, Number(total) || 0)).padStart(3, '0')}`;
}

function picture(user, { name, eyebrow, value, caption, accent, progress }) {
  return profileHeader({
    member: user,
    name: name || displayNameOf(user),
    accent: accent || NOCTURNE.accentPrimary,
    eyebrow,
    value,
    caption,
    progress,
    attachmentName: 'card-banner',
  });
}

function payload(container, files = []) {
  const built = {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
  if (files.length) built.files = files;
  return built;
}

function relative(ms) {
  const seconds = Math.max(0, Math.round((Date.now() - Number(ms || 0)) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

/**
 * One warning, as the moderation record it is.
 *
 * @param {object} options
 * @param {object} options.guild      the guild, for a guild emoji on a row
 * @param {object} [options.user]     the warned member (avatar + name)
 * @param {string} [options.name]     the member's display name
 * @param {object} [options.moderator] the staff member who issued it
 * @param {string} options.reason     the moderator's own words, untouched
 * @param {number} options.total      the member's warning count after this one
 * @param {boolean} [options.timeoutApplied]
 */
async function warnCard({
  guild,
  user = null,
  name = '',
  moderator = null,
  reason = '',
  total = 0,
  timeoutApplied = false,
  avatar = null,
  files = [],
}) {
  const count = Math.max(0, Number(total) || 0);
  const rows = [
    factRow('Reason', reason || 'No reason given', { guild, field: 'reason' }),
    statRow('By', moderatorNameOf(moderator), { guild, field: 'moderator' }),
    statRow('Case', caseNumber(count), { guild, field: 'case' }),
    statRow('Warnings', `${count} of ${ESCALATION_STEPS}`, { guild, field: 'warn' }),
    statRow('Next', nextStepText(count, { timeoutApplied }), { guild, field: 'next' }),
  ];

  const art = avatar ? null : await picture(user, {
    name,
    eyebrow: 'Warnings',
    value: String(count),
    caption: 'on record',
    accent: NOCTURNE.accentPrimary,
    progress: Math.min(100, Math.round((count / ESCALATION_STEPS) * 100)),
  });

  const container = card({
    accent: ACCENT,
    avatar: avatar || art?.url || null,
    title: 'Warning',
    parts: rows,
    separators: false,
  });
  const attachments = [...(art?.files || []), ...files];
  return payload(container, attachments);
}

/**
 * The member's warning history: the count, where they are on the ladder, and
 * one block per warning. Buttons are the caller's, so the ids never move.
 */
async function warningsCard({
  guild,
  user = null,
  name = '',
  warnings = [],
  moderatorOf = null,
  avatar = null,
  files = [],
  actionRow = null,
}) {
  const list = Array.isArray(warnings) ? warnings : [];
  const total = list.length;
  const parts = [
    statRow('Warnings', `${total} of ${ESCALATION_STEPS}`, { guild, field: 'warn' }),
    statRow('Next', nextStepText(total), { guild, field: 'next' }),
  ];
  if (!total) parts.push(detailRow('No warnings on record.'));
  for (let i = list.length - 1, shown = 0; i >= 0 && shown < 5; i -= 1, shown += 1) {
    const entry = list[i];
    const by = moderatorOf ? moderatorOf(entry) : null;
    const meta = [by ? `by ${moderatorNameOf(by)}` : null, relative(entry.at)].filter(Boolean).join(' · ');
    // The case number is the record's headline, so a history reads as a list of
    // cases and not as one long paragraph.
    parts.push(detailRow(`**Case ${caseNumber(i + 1)}**`, `${entry.reason || 'No reason given'} · ${meta}`));
  }

  const art = avatar ? null : await picture(user, {
    name,
    eyebrow: 'Warnings',
    value: String(total),
    caption: 'on record',
    accent: NOCTURNE.accentPrimary,
    progress: Math.min(100, Math.round((total / ESCALATION_STEPS) * 100)),
  });

  const container = card({
    accent: ACCENT,
    avatar: avatar || art?.url || null,
    title: 'Warnings',
    parts,
    actionRow,
    separators: false,
  });
  const attachments = [...(art?.files || []), ...files];
  return payload(container, attachments);
}

/** The DM the warned member receives: the same plate, the same rows. */
async function warnDmCard({ guild, user = null, name = '', reason = '', total = 0, moderator = null }) {
  const count = Math.max(0, Number(total) || 0);
  const rows = [
    factRow('Reason', reason || 'No reason given', { guild, field: 'reason' }),
    statRow('Warnings', `${count} of ${ESCALATION_STEPS}`, { guild, field: 'warn' }),
    statRow('Next', nextStepText(count), { guild, field: 'next' }),
    statRow('Server', guild?.name || 'Glory', { guild, field: 'status' }),
  ];
  const art = await picture(user, {
    name,
    eyebrow: 'Warning',
    value: String(count),
    caption: 'on record',
    accent: NOCTURNE.accentPrimary,
    progress: Math.min(100, Math.round((count / ESCALATION_STEPS) * 100)),
  });
  const container = card({
    accent: ACCENT,
    avatar: art?.url || null,
    title: 'Warning',
    parts: rows,
    separators: false,
  });
  return payload(container, art?.files || []);
}

module.exports = {
  ACCENT,
  ESCALATION_STEPS,
  warnCard,
  warningsCard,
  warnDmCard,
  nextStepText,
  caseNumber,
  displayNameOf,
  avatarUrl,
  buttonRow,
  COLORS,
};
