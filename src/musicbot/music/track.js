'use strict';

const { randomUUID } = require('node:crypto');

/** A single playable entry in a queue. */
class Track {
  constructor({
    id,
    title,
    artist = null,
    duration = 0,
    thumbnail = null,
    url,
    source = 'youtube',
    requesterId = null,
    requesterName = null,
    isLive = false,
    localPath = null,
    upload = null,
  }) {
    this.uid = randomUUID();
    this.id = id || url;
    this.title = title || 'Unknown title';
    this.artist = artist || null;
    this.duration = Number.isFinite(duration) ? duration : 0;
    this.thumbnail = thumbnail || null;
    this.url = url;
    this.source = source;
    this.requesterId = requesterId;
    this.requesterName = requesterName;
    this.isLive = Boolean(isLive);
    // Uploaded files live on disk; `upload` keeps what ffmpeg told us about them.
    this.localPath = localPath || null;
    this.upload = upload || null;
  }

  get durationMs() {
    return Math.max(0, Math.round(this.duration * 1000));
  }

  /** Stable identity for duplicate detection: same source video, same song. */
  get key() {
    return `${this.source}:${this.id}`;
  }

  toJSON() {
    return {
      id: this.id,
      title: this.title,
      artist: this.artist,
      duration: this.duration,
      thumbnail: this.thumbnail,
      url: this.url,
      source: this.source,
      isLive: this.isLive,
      localPath: this.localPath,
      upload: this.upload,
    };
  }

  static fromJSON(data) {
    if (!data || typeof data !== 'object') return null;
    if (!data.url) return null;
    return new Track(data);
  }
}

module.exports = { Track };
