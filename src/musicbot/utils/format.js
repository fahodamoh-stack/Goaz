'use strict';

const LOOP_LABELS = {
  off: 'Off',
  track: 'Track',
  queue: 'Queue',
};

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function formatSeconds(seconds) {
  return formatDuration((Number(seconds) || 0) * 1000);
}

function truncate(text, max = 60) {
  const value = String(text ?? '');
  if (!Number.isFinite(max) || max <= 0) return '';
  if (value.length <= max) return value;
  return max === 1 ? '…' : `${value.slice(0, max - 1)}…`;
}

function progressBar(currentMs, totalMs, size = 14) {
  if (!Number.isFinite(totalMs) || totalMs <= 0) {
    return `${'━'.repeat(size)} ●`;
  }
  const ratio = Math.min(1, Math.max(0, (Number(currentMs) || 0) / totalMs));
  const position = Math.min(size - 1, Math.round(ratio * (size - 1)));
  return Array.from({ length: size }, (_, index) => (index === position ? '●' : '━')).join('');
}

function statusLabel(status) {
  const s = String(status || 'idle').toLowerCase();
  if (s === 'playing') return 'Playing';
  if (s === 'paused') return 'Paused';
  return 'Idle';
}

function loopLabel(mode) {
  return LOOP_LABELS[mode] || LOOP_LABELS.off;
}

function humanizeMs(ms) {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

module.exports = {
  formatDuration,
  formatSeconds,
  truncate,
  progressBar,
  statusLabel,
  loopLabel,
  humanizeMs,
  LOOP_LABELS,
};
