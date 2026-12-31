'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { LOG_EMOJI_IDS } = require('./logEmojis');
const { moderationStats, clampDays } = require('./stats');
const { quoteLines } = require('../utils/embedStyle');

// The moderation-stats card the owner asked for: a row of filters across the
// top (All, Warns, Bans, Kicks, Timeouts, Unbans, Timeouts removed, Warns
// removed) plus a "Needs a reason" filter carrying its own count, and the stats
// body underneath. Pressing a filter re-renders the same card for that action
// type over the same window, and the active filter is drawn as a primary
// button while the rest stay secondary.
//
// The card itself stays in the house style: lowercase title, one quoted body,
// no footer.

// Every filter carries an emoji the bot already ships - the log emoji map and
// config.emojis, the same ids the rules card uses. Nothing invented here: a
// filter whose id cannot be resolved is drawn as plain text.
const FILTERS = [
  { key: 'all', label: 'All', labelAr: 'الكل', event: null, emoji: 'userGroup', from: 'config' },
  { key: 'warn', label: 'Warns', labelAr: 'تحذير', event: 'warn', emoji: 'caution', from: 'config' },
  { key: 'ban', label: 'Bans', labelAr: 'باند', event: 'ban', emoji: 'ban' },
  { key: 'kick', label: 'Kicks', labelAr: 'طرد', event: 'kick', emoji: 'kick' },
  { key: 'timeout', label: 'Timeouts', labelAr: 'تايم أوت', event: 'timeout', emoji: 'tvTime', from: 'config' },
  { key: 'unban', label: 'Unbans', labelAr: 'فك باند', event: 'unban', emoji: 'unban' },
  { key: 'timeoutRemoved', label: 'Timeouts removed', labelAr: 'فك تايم أوت', event: 'timeoutRemoved', emoji: 'check' },
  {
    key: 'warnRemoved',
    label: 'Warns removed',
    labelAr: 'شيل تحذير',
    event: 'warnRemoved',
    emoji: 'check',
    from: 'config',
  },
  {
    key: 'needsReason',
    label: 'Needs a reason',
    labelAr: 'محتاج سبب',
    event: null,
    needsReason: true,
    emoji: 'error',
  },
];

// Short Arabic words for the action pairs, so the body stops repeating the raw
// event names.
const ACTION_WORDS = {
  ban: 'باند',
  unban: 'فك باند',
  kick: 'طرد',
  timeout: 'تايم أوت',
  timeoutRemoved: 'فك تايم أوت',
  warn: 'تحذير',
  warnRemoved: 'شيل تحذير',
};

/** The id for a filter's emoji, from the bot's own maps, or null. */
function emojiIdFor(app, def) {
  if (!def?.emoji) return null;
  const fromConfig = def.from === 'config' ? app?.config?.emojis?.[def.emoji] : null;
  return fromConfig || LOG_EMOJI_IDS[def.emoji] || null;
}

const FILTER_INDEX = new Map(FILTERS.map((f) => [f.key, f]));

// The words the owner will actually type in the text command.
const FILTER_ALIASES = new Map([
  ['all', 'all'],
  ['warn', 'warn'],
  ['warns', 'warn'],
  ['تحذيرات', 'warn'],
  ['ban', 'ban'],
  ['bans', 'ban'],
  ['باند', 'ban'],
  ['kick', 'kick'],
  ['kicks', 'kick'],
  ['طرد', 'kick'],
  ['timeout', 'timeout'],
  ['timeouts', 'timeout'],
  ['تايم', 'timeout'],
  ['unban', 'unban'],
  ['unbans', 'unban'],
  ['timeouts-removed', 'timeoutRemoved'],
  ['timeouts_removed', 'timeoutRemoved'],
  ['timeoutremoved', 'timeoutRemoved'],
  ['warns-removed', 'warnRemoved'],
  ['warns_removed', 'warnRemoved'],
  ['warnremoved', 'warnRemoved'],
  ['needs-a-reason', 'needsReason'],
  ['needsreason', 'needsReason'],
  ['noreason', 'needsReason'],
  ['محتاج-سبب', 'needsReason'],
]);
const BUTTONS_PER_ROW = 5;

function filterFor(key) {
  const raw = String(key || 'all')
    .trim()
    .toLowerCase();
  return FILTER_INDEX.get(raw) || FILTER_INDEX.get(FILTER_ALIASES.get(raw) || 'all') || FILTER_INDEX.get('all');
}

function statsFor(app, { days, filter, now }) {
  const def = filterFor(filter);
  const stats = moderationStats(app, {
    days,
    now,
    event: def.event || null,
    needsReason: Boolean(def.needsReason),
  });
  return { def, stats };
}

/** The count shown on the "Needs a reason" filter: every reasonless action in the window. */
function needsReasonCount(app, { days, now } = {}) {
  const { stats } = statsFor(app, { days, filter: 'needsReason', now });
  return stats.total;
}

function actionPairs(actions, limit = 3) {
  const entries = Object.entries(actions).sort((a, b) => b[1] - a[1]);
  const shown = entries.slice(0, limit).map(([kind, count]) => `${ACTION_WORDS[kind] || kind} ${count}`);
  if (entries.length > limit) shown.push(`+${entries.length - limit}`);
  return shown.join(' · ');
}

function reasonlessLine(row) {
  const who = row.moderatorId && row.moderatorId !== 'unknown' ? `<@${row.moderatorId}>` : '—';
  const target = row.targetId ? ` → <@${row.targetId}>` : '';
  return `${who} · ${ACTION_WORDS[row.action] || row.action}${target} · <t:${Math.floor(row.at / 1000)}:R>`;
}

function share(value) {
  // Arabic percent sign keeps the number on the right side of an RTL line.
  return `${Math.round((Number(value) || 0) * 100)}٪`;
}

function bodyLines(app, { def, stats, days }) {
  // Two short lines: the window and the totals, then the reason side. Keeps the
  // line short enough not to wrap on a phone.
  const lines = [
    `**آخر ${days} يوم** · ${stats.total} أكشن`,
    `${stats.noReason.count} بدون سبب · ${share(stats.noReason.share)}`,
  ];

  if (def.needsReason) {
    if (!stats.withoutReason.length) {
      lines.push('', 'مفيش أكشنات بدون سبب في الفترة دي.');
      return lines;
    }
    lines.push('');
    for (const row of stats.withoutReason.slice(0, 6)) lines.push(reasonlessLine(row));
    const rest = stats.withoutReason.length - 6;
    if (rest > 0) lines.push(`وفاضل ${rest}`);
    return lines;
  }

  if (!stats.total) {
    lines.push('', `مفيش ${def.labelAr} في الفترة دي.`);
    return lines;
  }

  lines.push('');
  for (const mod of stats.moderators.slice(0, 12)) {
    const parts = [`<@${mod.id}>`, `**${mod.count}**`, actionPairs(mod.actions)];
    if (mod.noReason) parts.push(`${mod.noReason} بدون سبب`);
    lines.push(parts.filter(Boolean).join(' · '));
  }

  if (stats.withoutReason.length) {
    const shown = stats.withoutReason.slice(0, 3);
    lines.push('', `**آخر ${shown.length} بدون سبب**`);
    for (const row of shown) lines.push(reasonlessLine(row));
    const rest = stats.withoutReason.length - shown.length;
    if (rest > 0) lines.push(`وفاضل ${rest}`);
  }
  return lines;
}

function filterButtons(app, { days, active, reasonCount }) {
  const buttons = FILTERS.map((f) => {
    const isActive = f.key === active;
    const button = new ButtonBuilder()
      .setCustomId(`logstats:${f.key}:${days}`)
      .setLabel(f.key === 'needsReason' ? `${f.label} ${reasonCount}` : f.label)
      .setStyle(isActive ? ButtonStyle.Primary : ButtonStyle.Secondary);
    const emojiId = emojiIdFor(app, f);
    // Plain text when the bot has no id for this filter: never a made-up emoji.
    if (emojiId) {
      try {
        button.setEmoji({ id: String(emojiId) });
      } catch (_) {
        /* keep the label-only button */
      }
    }
    return button;
  });
  const rows = [];
  for (let i = 0; i < buttons.length; i += BUTTONS_PER_ROW) {
    rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + BUTTONS_PER_ROW)));
  }
  return rows;
}

/**
 * The whole card: embed + filter rows.
 * Returns { embeds, components, filter, days, stats }.
 */
function buildStatsCard(app, { days = 30, filter = 'all', now = Date.now() } = {}) {
  const window = clampDays(days);
  const def = filterFor(filter);
  const { stats } = statsFor(app, { days: window, filter: def.key, now });
  const reasonCount = needsReasonCount(app, { days: window, now });
  const title = `إحصائيات الإدارة · ${def.labelAr}`;
  const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle(title);
  const quoted = quoteLines(bodyLines(app, { def, stats, days: window }));
  if (quoted) embed.addFields({ name: '\u200b', value: quoted });
  return {
    embeds: [embed],
    components: filterButtons(app, { days: window, active: def.key, reasonCount }),
    filter: def.key,
    days: window,
    stats,
    reasonCount,
  };
}

/** "logstats:<filter>:<days>" -> { filter, days }. */
function parseStatsId(customId) {
  const parts = String(customId || '').split(':');
  if (parts[0] !== 'logstats') return null;
  return { filter: parts[1] || 'all', days: Number(parts[2]) || 30 };
}

module.exports = {
  FILTERS,
  FILTER_INDEX,
  filterFor,
  buildStatsCard,
  needsReasonCount,
  parseStatsId,
  bodyLines,
  emojiIdFor,
  ACTION_WORDS,
};
