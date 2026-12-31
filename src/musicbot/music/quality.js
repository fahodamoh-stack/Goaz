'use strict';

/**
 * Audio quality tiers.
 *
 * A tier decides two things:
 *   1. what yt-dlp downloads (format selector + sort), and
 *   2. the Opus bitrate the bot encodes to before the stream reaches Discord.
 *
 * Discord's Opus encoder tops out at 128 kbps, so 'hd' is the ceiling. The
 * default ('high', 96 kbps) is a real step up from the 64 kbps the voice
 * library picks when nothing is configured, without costing the host much CPU.
 */
const QUALITY_TIERS = {
  standard: {
    key: 'standard',
    label: 'Standard',
    bitrate: 64000,
    format: 'bestaudio[abr<=96]/bestaudio/best',
    sort: null,
    hint: 'Lightest on the host',
  },
  high: {
    key: 'high',
    label: 'High',
    bitrate: 96000,
    format: 'bestaudio[abr>=96]/bestaudio/best',
    sort: 'abr',
    hint: 'Best balance of sound and CPU',
  },
  hd: {
    key: 'hd',
    label: 'HD',
    bitrate: 128000,
    format: 'bestaudio/best',
    sort: 'abr,asr',
    hint: 'Highest bitrate available',
  },
};

const QUALITY_ORDER = ['standard', 'high', 'hd'];
const DEFAULT_QUALITY = 'high';

// Anything a human or a config file may reasonably write.
const ALIASES = {
  auto: DEFAULT_QUALITY,
  normal: 'standard',
  low: 'standard',
  standard: 'standard',
  medium: 'high',
  med: 'high',
  high: 'high',
  hq: 'hd',
  hd: 'hd',
  best: 'hd',
  max: 'hd',
};

/** Any input -> one of the three tier keys. Unknown input keeps the default. */
function normalizeQuality(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_QUALITY;
  const key = ALIASES[String(value).trim().toLowerCase()];
  return key || DEFAULT_QUALITY;
}

function qualityTier(value) {
  return QUALITY_TIERS[normalizeQuality(value)];
}

function isHd(value) {
  return normalizeQuality(value) === 'hd';
}

function qualityLabel(value) {
  return qualityTier(value).label;
}

function qualityBitrate(value) {
  return qualityTier(value).bitrate;
}

/**
 * The HD button: 'hd' when off, back to the configured quality when on.
 * `base` is the quality the owner configured, so turning HD off never drops
 * below what the server is set to.
 */
function toggleHd(current, base = DEFAULT_QUALITY) {
  const normalBase = normalizeQuality(base) === 'hd' ? DEFAULT_QUALITY : normalizeQuality(base);
  return isHd(current) ? normalBase : 'hd';
}

/** What yt-dlp needs for a tier. */
function formatSelector(value) {
  const tier = qualityTier(value);
  return { format: tier.format, sort: tier.sort, bitrate: tier.bitrate, label: tier.label };
}

function listQualities() {
  return QUALITY_ORDER.map((key) => ({ ...QUALITY_TIERS[key] }));
}

module.exports = {
  QUALITY_TIERS,
  QUALITY_ORDER,
  DEFAULT_QUALITY,
  normalizeQuality,
  qualityTier,
  qualityLabel,
  qualityBitrate,
  isHd,
  toggleHd,
  formatSelector,
  listQualities,
};
