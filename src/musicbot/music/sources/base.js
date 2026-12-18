'use strict';

/**
 * Audio source plugin contract.
 *
 * Every source must implement:
 *   name                       unique string id (stored on tracks)
 *   canHandle(query)           -> boolean, true if this source should resolve the query as a URL
 *   search(query, limit)       -> Promise<Track[]> (may return [])
 *   resolve(url)               -> Promise<{ tracks: Track[], playlistTitle?: string }>
 *   createStream(track)        -> Promise<{ stream, stop(), onError(cb), onEnd(cb) }>
 *   healthCheck()              -> Promise<{ ok: boolean, detail: string }>
 *
 * createStream must return a Node Readable of raw PCM (s16le, 48kHz, stereo)
 * and a stop() that kills every child process it started. The engine calls
 * stop() when playback ends, is skipped, or errors.
 */
class AudioSource {
  get name() {
    throw new Error('AudioSource.name must be implemented');
  }

  canHandle() {
    return false;
  }

  async search() {
    return [];
  }

  async resolve() {
    return { tracks: [] };
  }

  async createStream() {
    throw new Error('AudioSource.createStream must be implemented');
  }

  async healthCheck() {
    return { ok: true, detail: 'not checked' };
  }
}

module.exports = { AudioSource };
