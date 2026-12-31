'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { moderationStats, clampDays, percent } = require('./stats');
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

const FILTERS = [
  { key: 'all', label: 'All', labelAr: 'الكل', event: null },
  { key: 'warn', label: 'Warns', labelAr: 'تحذيرات', event: 'warn' },
  { key: 'ban', label: 'Bans', labelAr: 'باند', event: 'ban' },
  { key: 'kick', label: 'Kicks', labelAr: 'طرد', event: 'kick' },
  { key: 'timeout', label: 'Timeouts', labelAr: 'تايم أوت', event: 'timeout' },
  { key: 'unban', label: 'Unbans', labelAr: 'فك باند', event: 'unban' },
  { key: 'timeoutRemoved', label: 'Timeouts removed', labelAr: 'فك تايم أوت', event: 'timeoutRemoved' },
  { key: 'warnRemoved', label: 'Warns removed', labelAr: 'شيل تحذير', event: 'warnRemoved' },
  { key: 'needsReason', label: 'Needs a reason', labelAr: 'محتاج سبب', event: null, needsReason: true },
];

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

function bodyLines(app, { def, stats, days }) {
  const lines = [
    `**الفترة** ${days} يوم · **الأكشنات** ${stats.total} · **بدون سبب** ${stats.noReason.count} (${percent(
      stats.noReason.share,
    )})`,
  ];
  if (def.needsReason) {
    lines.push('', `**${def.labelAr}** ${stats.total}`);
    if (!stats.withoutReason.length) lines.push('مفيش أكشنات بدون سبب في الفترة دي.');
    for (const row of stats.withoutReason.slice(0, 12)) {
      lines.push(
        `<@${row.moderatorId}> · ${row.action} · ${row.targetId ? `<@${row.targetId}>` : '—'} · <t:${Math.floor(
          row.at / 1000,
        )}:R>`,
      );
    }
    return lines;
  }
  if (!stats.total) {
    lines.push('', `مفيش ${def.labelAr} في الفترة دي.`);
    return lines;
  }
  for (const mod of stats.moderators.slice(0, 15)) {
    const kinds = Object.entries(mod.actions)
      .map(([kind, count]) => `${kind} ${count}`)
      .join(' · ');
    lines.push(`<@${mod.id}> · **${mod.count}** · بدون سبب ${mod.noReason} (${percent(mod.noReasonShare)}) · ${kinds}`);
  }
  if (stats.withoutReason.length) {
    lines.push('', '**آخر أكشنات بدون سبب**');
    for (const row of stats.withoutReason.slice(0, 6)) {
      lines.push(
        `<@${row.moderatorId}> · ${row.action} · ${row.targetId ? `<@${row.targetId}>` : '—'} · <t:${Math.floor(
          row.at / 1000,
        )}:R>`,
      );
    }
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
    if (isActive) button.setDisabled(false);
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
};
