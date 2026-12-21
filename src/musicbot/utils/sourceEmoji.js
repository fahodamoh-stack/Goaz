'use strict';

// Which platform a track comes from, as one of the bot's own source emojis.
// `track.source` only knows the audio backend (youtube/soundcloud/...), so the
// URL is checked first: a music.youtube.com link is YouTube Music even though
// the stream itself is pulled through the YouTube source.
const em = require('../emojis');

const SOURCE_KEYS = {
  youtube: 'srcYouTube',
  'youtube music': 'srcYouTubeMusic',
  spotify: 'srcSpotify',
  soundcloud: 'srcSoundCloud',
  applemusic: 'srcAppleMusic',
  apple: 'srcAppleMusic',
};

function sourceKey(track) {
  const url = String((track && (track.url || track.uri)) || '').toLowerCase();
  if (url.includes('music.youtube.com')) return 'srcYouTubeMusic';
  if (url.includes('spotify.com')) return 'srcSpotify';
  if (url.includes('soundcloud.com')) return 'srcSoundCloud';
  if (url.includes('music.apple.com') || url.includes('itunes.apple.com')) return 'srcAppleMusic';
  if (url.includes('youtube.com') || url.includes('youtu.be')) return 'srcYouTube';
  return SOURCE_KEYS[String((track && track.source) || '').toLowerCase()] || null;
}

// "<:srcYouTube:id> " or '' when the platform is unknown - callers can prefix
// it unconditionally without leaving a stray space.
function sourceEmoji(track) {
  const key = sourceKey(track);
  if (!key) return '';
  const text = em.e(key);
  return text ? `${text} ` : '';
}

module.exports = { sourceKey, sourceEmoji, SOURCE_KEYS };
