'use strict';

const { formatDuration, truncate, statusLabel } = require('./format');

// Eight tracks a page: long enough to be useful, short enough that the message
// fits on a phone without scrolling forever.
const PAGE_SIZE = 8;

function requesterLabel(track) {
  if (!track) return 'Unknown';
  if (track.requesterId) return `<@${track.requesterId}>`;
  return truncate(track.requesterName || 'Unknown', 20);
}

function nowPlayingLine(snapshot) {
  const track = snapshot.current;
  if (!track) return '**Now playing**\n-# Nothing playing';
  const total = track.isLive ? 'LIVE' : track.durationMs > 0 ? formatDuration(track.durationMs) : '?:??';
  const elapsed = track.isLive ? 'LIVE' : formatDuration(snapshot.elapsedMs || 0);
  return [
    '**Now playing**',
    `▶ **${truncate(track.title, 60)}**`,
    `-# \`${elapsed} / ${total}\` • ${requesterLabel(track)} • ${statusLabel(snapshot.status)}`,
  ].join('\n');
}

/**
 * The queue as text: numbered, the current track marked, requester and length
 * on every line, and pages for long queues.
 */
function buildQueueView(snapshot, { page = 1, pageSize = PAGE_SIZE } = {}) {
  const upcoming = Array.isArray(snapshot.queue) ? snapshot.queue : [];
  const pages = Math.max(1, Math.ceil(upcoming.length / pageSize));
  const currentPage = Math.min(Math.max(1, Number(page) || 1), pages);
  const start = (currentPage - 1) * pageSize;
  const slice = upcoming.slice(start, start + pageSize);
  const totalMs = upcoming.reduce((sum, track) => sum + (Number.isFinite(track.durationMs) ? track.durationMs : 0), 0);

  const lines = [nowPlayingLine(snapshot), ''];
  if (slice.length === 0) {
    lines.push('**Up next**', '-# The queue is empty');
  } else {
    lines.push(
      `**Up next** • ${upcoming.length} track${upcoming.length === 1 ? '' : 's'} • ${formatDuration(totalMs)}`,
    );
    for (const [index, track] of slice.entries()) {
      const number = start + index + 1;
      const length = track.isLive ? 'LIVE' : track.durationMs > 0 ? formatDuration(track.durationMs) : '?:??';
      lines.push(`**${number}.** ${truncate(track.title, 48)}`);
      lines.push(`-# \`${length}\` • ${requesterLabel(track)}`);
    }
  }

  return {
    description: lines.join('\n'),
    footer: `Glory • Page ${currentPage}/${pages} • ${upcoming.length} upcoming • ${formatDuration(totalMs)} total`,
    page: currentPage,
    pages,
    start,
    slice,
    pageSize,
    totalMs,
  };
}

module.exports = { buildQueueView, nowPlayingLine, requesterLabel, PAGE_SIZE };
