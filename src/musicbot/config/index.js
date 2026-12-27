'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { resolveFfmpeg } = require('../ffmpeg');

const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG_DIR = path.join(ROOT, 'config');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const EXAMPLE_FILE = path.join(CONFIG_DIR, 'config.example.json');

const DEFAULTS = {
  defaultVolume: 70,
  maxVolume: 200,
  emptyChannelTimeout: 60,
  queueLimit: 1000,
  searchResultsLimit: 5,
  maxPlaylists: 25,
  maxPlaylistTracks: 500,
  autoLeave: true,
  autoLeaveDelay: 30,
  autoResume: true,
  defaultLoopMode: 'off',
  prefix: '',
  embedColor: '#5865F2',
  cooldownMs: 2000,
  searchTimeoutMs: 20000,
  streamTimeoutMs: 30000,
  panel: {
    title: 'Music Panel',
    showThumbnail: true,
    showProgressBar: true,
    footer: 'Music Bot',
    credit: 'Made by Ø§Ø³Ø¯ Ø§Ù„Ø³Ø¬ÙˆÙ†',
  },
};

const LOOP_MODES = ['off', 'track', 'queue'];

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`Cannot read ${path.basename(file)}: ${error.message}`, { cause: error });
  }
}

function ensureUserConfig() {
  if (fs.existsSync(CONFIG_FILE)) return;
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    if (fs.existsSync(EXAMPLE_FILE)) {
      fs.copyFileSync(EXAMPLE_FILE, CONFIG_FILE);
    } else {
      fs.writeFileSync(CONFIG_FILE, `${JSON.stringify(DEFAULTS, null, 2)}\n`, 'utf8');
    }
  } catch {
    // A read-only config directory is not fatal: defaults still apply.
  }
}

function toInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toBool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function isHexColor(value) {
  return typeof value === 'string' && /^#?[0-9a-fA-F]{6}$/.test(value.trim());
}

function buildConfig(env = process.env, fileConfig = {}) {
  const panel = { ...DEFAULTS.panel, ...(fileConfig.panel || {}) };

  const merged = {
    ...DEFAULTS,
    ...fileConfig,
    defaultVolume: toInt(env.DEFAULT_VOLUME, toInt(fileConfig.defaultVolume, DEFAULTS.defaultVolume)),
    maxVolume: toInt(env.MAX_VOLUME, toInt(fileConfig.maxVolume, DEFAULTS.maxVolume)),
    emptyChannelTimeout: toInt(
      env.EMPTY_CHANNEL_TIMEOUT,
      toInt(fileConfig.emptyChannelTimeout, DEFAULTS.emptyChannelTimeout),
    ),
    queueLimit: toInt(env.QUEUE_LIMIT, toInt(fileConfig.queueLimit, DEFAULTS.queueLimit)),
    searchResultsLimit: toInt(
      env.SEARCH_RESULTS_LIMIT,
      toInt(fileConfig.searchResultsLimit, DEFAULTS.searchResultsLimit),
    ),
    maxPlaylists: toInt(env.PLAYLIST_MAX_PER_USER, toInt(fileConfig.maxPlaylists, DEFAULTS.maxPlaylists)),
    maxPlaylistTracks: toInt(env.PLAYLIST_MAX_TRACKS, toInt(fileConfig.maxPlaylistTracks, DEFAULTS.maxPlaylistTracks)),
    autoLeave: toBool(env.AUTO_LEAVE, toBool(fileConfig.autoLeave, DEFAULTS.autoLeave)),
    autoLeaveDelay: toInt(fileConfig.autoLeaveDelay, DEFAULTS.autoLeaveDelay),
    autoResume: toBool(env.AUTO_RESUME, toBool(fileConfig.autoResume, DEFAULTS.autoResume)),
    defaultLoopMode: LOOP_MODES.includes(env.DEFAULT_LOOP_MODE)
      ? env.DEFAULT_LOOP_MODE
      : LOOP_MODES.includes(fileConfig.defaultLoopMode)
        ? fileConfig.defaultLoopMode
        : DEFAULTS.defaultLoopMode,
    prefix: env.PREFIX !== undefined ? env.PREFIX : (fileConfig.prefix ?? DEFAULTS.prefix),
    embedColor: isHexColor(env.EMBED_COLOR)
      ? env.EMBED_COLOR
      : isHexColor(fileConfig.embedColor)
        ? fileConfig.embedColor
        : DEFAULTS.embedColor,
    cooldownMs: toInt(fileConfig.cooldownMs, DEFAULTS.cooldownMs),
    searchTimeoutMs: toInt(fileConfig.searchTimeoutMs, DEFAULTS.searchTimeoutMs),
    streamTimeoutMs: toInt(fileConfig.streamTimeoutMs, DEFAULTS.streamTimeoutMs),
    panel: {
      title: typeof panel.title === 'string' ? panel.title : DEFAULTS.panel.title,
      showThumbnail: toBool(panel.showThumbnail, DEFAULTS.panel.showThumbnail),
      showProgressBar: toBool(panel.showProgressBar, DEFAULTS.panel.showProgressBar),
      footer: typeof panel.footer === 'string' ? panel.footer : DEFAULTS.panel.footer,
      credit: typeof panel.credit === 'string' ? panel.credit : DEFAULTS.panel.credit,
    },
  };

  // Validation keeps a bad config from crashing the bot at runtime.
  merged.maxVolume = clamp(merged.maxVolume, 1, 200);
  merged.defaultVolume = clamp(merged.defaultVolume, 0, merged.maxVolume);
  merged.queueLimit = clamp(merged.queueLimit, 1, 5000);
  merged.searchResultsLimit = clamp(merged.searchResultsLimit, 1, 10);
  merged.maxPlaylists = clamp(merged.maxPlaylists, 1, 100);
  merged.maxPlaylistTracks = clamp(merged.maxPlaylistTracks, 1, 5000);
  merged.emptyChannelTimeout = clamp(merged.emptyChannelTimeout, 0, 3600);
  merged.autoLeaveDelay = clamp(merged.autoLeaveDelay, 0, 600);
  merged.cooldownMs = clamp(merged.cooldownMs, 0, 60000);
  merged.searchTimeoutMs = clamp(merged.searchTimeoutMs, 3000, 120000);
  merged.streamTimeoutMs = clamp(merged.streamTimeoutMs, 5000, 120000);

  merged.token = env.DISCORD_TOKEN || '';
  merged.clientId = env.CLIENT_ID || '';
  merged.guildId = env.GUILD_ID || '';
  merged.fixedVoiceChannelId =
    env.MUSIC_VOICE_CHANNEL_ID || env.FIXED_VOICE_CHANNEL_ID || merged.fixedVoiceChannelId || '';
  merged.spotifyClientId = env.SPOTIFY_CLIENT_ID || merged.spotifyClientId || '';
  merged.spotifyClientSecret = env.SPOTIFY_CLIENT_SECRET || merged.spotifyClientSecret || '';
  merged.ytdlpPath = env.YTDLP_PATH || 'yt-dlp';
  merged.ytdlpCookiesFile = env.YTDLP_COOKIES_FILE || '';
  merged.ytdlpExtractorArgs = env.YTDLP_EXTRACTOR_ARGS || '';
  merged.ffmpegPath = resolveFfmpeg(env.FFMPEG_PATH);
  merged.logLevel = (env.LOG_LEVEL || 'info').toLowerCase();
  merged.root = ROOT;
  merged.logsDir = path.join(ROOT, 'logs');
  merged.databaseDir = path.join(ROOT, 'database');
  merged.databaseFile = path.join(ROOT, 'database', 'settings.sqlite');

  return merged;
}

ensureUserConfig();

const fileConfig = readJsonFile(CONFIG_FILE) || {};
const config = buildConfig(process.env, fileConfig);

module.exports = {
  config,
  buildConfig,
  DEFAULTS,
  LOOP_MODES,
  CONFIG_FILE,
  CONFIG_DIR,
  ROOT,
};
