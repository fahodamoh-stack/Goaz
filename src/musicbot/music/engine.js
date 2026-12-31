'use strict';

const { createAudioResource, StreamType } = require('@discordjs/voice');
const { createRegistry } = require('./sources');
const { createGainStream, createOpusEncoder } = require('./pipeline');
const { qualityTier, normalizeQuality } = require('./quality');
const { UserError, describeError } = require('../utils/errors');

/**
 * Audio engine: turns a query or URL into tracks, and a track into a
 * playable AudioResource. It talks to sources through the plugin registry,
 * so adding another source later does not touch the player.
 */
class AudioEngine {
  constructor({ config, logger, registry }) {
    this.config = config;
    this.logger = logger;
    this.registry = registry || createRegistry({ config, logger });
    this.activeHandles = new Set();
  }

  get sources() {
    return this.registry.names;
  }

  /** Search by name across the default (first) source. */
  async search(query, { limit = this.config.searchResultsLimit, requester } = {}) {
    const source = this.registry.forUrl(query) || this.registry.get('youtube');
    if (!source) throw new UserError('No music source is configured.', { code: 'NO_SOURCE' });

    try {
      const results = await source.search(query, limit, requester);
      return results;
    } catch (error) {
      if (error instanceof UserError) throw error;
      this.logger.error('search failed', { query, error: describeError(error) });
      throw new UserError('Search failed. Try another name or a direct link.', { code: 'SEARCH_FAILED' });
    }
  }

  async _fallbackSearchFromUrl(url, requester) {
    try {
      const r = await fetch(`https://noembed.com/embed?url=${encodeURIComponent(url)}`)
        .then((x) => (x.ok ? x.json() : null))
        .catch(() => null);
      const title = String(r?.title || '').trim();
      const author = String(r?.author_name || '').trim();
      const q = [author, title].filter(Boolean).join(' - ').trim();
      if (!q) return null;
      const results = await this.search(q, { limit: 1, requester });
      if (results.length) return { tracks: [results[0]], playlistTitle: null, fallback: true, query: q };
    } catch {
      /* fall through to "no track found" */
    }
    return null;
  }

  /** Resolve a URL (single video or playlist) into tracks. */
  async resolve(url, { requester } = {}) {
    const source = this.registry.forUrl(url);
    if (!source) throw new UserError('That link is not supported.', { code: 'UNSUPPORTED_URL' });
    try {
      return await source.resolve(url, requester);
    } catch (error) {
      const fallback = await this._fallbackSearchFromUrl(url, requester);
      if (fallback) {
        this.logger.warn('resolve failed, used fallback search', {
          url,
          query: fallback.query,
          error: describeError(error),
        });
        return fallback;
      }
      if (error instanceof UserError) throw error;
      this.logger.error('resolve failed', { url, error: describeError(error) });
      throw new UserError('I could not load that link. Check it and try again.', { code: 'RESOLVE_FAILED' });
    }
  }

  /**
   * Build the AudioResource for a track.
   *
   * The stream is: ffmpeg PCM -> gain (live volume) -> Opus encoder -> Discord.
   * Encoding Opus here (instead of letting the voice library do it) is what
   * makes the quality setting real: the library's encoder runs at its default
   * bitrate, ours is set per tier (64 / 96 / 128 kbps). If no Opus module is
   * available we fall back to raw PCM, which still plays at the default rate.
   */
  async createResource(track, { ffmpegArgs, seekMs = 0, quality } = {}) {
    const source = this.registry.get(track.source) || this.registry.get('youtube');
    if (!source) throw new UserError('This track has no playable source.', { code: 'NO_SOURCE' });

    const tier = qualityTier(quality === undefined || quality === null ? this.config.audioQuality : quality);
    const handle = await source.createStream(track, { ffmpegArgs, seekMs, quality: tier.key });

    const gain = createGainStream(1);
    const opus = createOpusEncoder({ bitrate: tier.bitrate });
    let resource;
    try {
      if (opus) {
        handle.stream.pipe(gain).pipe(opus);
        resource = createAudioResource(opus, {
          inputType: StreamType.Opus,
          inlineVolume: false,
          metadata: { track },
        });
      } else {
        handle.stream.pipe(gain);
        resource = createAudioResource(gain, {
          inputType: StreamType.Raw,
          inlineVolume: false,
          metadata: { track },
        });
      }
    } catch (error) {
      try {
        handle.stop();
      } catch (_) {
        /* already stopped */
      }
      throw error;
    }

    const wrapped = {
      resource,
      quality: tier.key,
      bitrate: opus ? tier.bitrate : null,
      seekMs,
      setVolume: (value) => {
        // 100% = the source as-is; the player caps the value before it gets here.
        gain.setGain(Number(value) / 100);
      },
      stop: () => {
        this.activeHandles.delete(wrapped);
        try {
          handle.stop();
        } catch (error) {
          this.logger.debug('stream stop failed', { error: describeError(error) });
        }
        for (const stream of [gain, opus]) {
          try {
            if (stream && typeof stream.destroy === 'function') stream.destroy();
          } catch (_) {
            /* teardown is best-effort */
          }
        }
      },
    };
    this.activeHandles.add(wrapped);

    handle.onError((error) => {
      this.logger.error('stream error', { track: track.title, error: describeError(error) });
      wrapped.stop();
    });
    handle.onEnd(() => {
      wrapped.stop();
    });

    this.logger.debug('audio pipeline ready', {
      track: track.title,
      quality: tier.key,
      bitrate: wrapped.bitrate,
      opus: Boolean(opus),
      seekMs,
      normalisedQuality: normalizeQuality(tier.key),
    });
    return wrapped;
  }

  stopAll() {
    for (const handle of [...this.activeHandles]) handle.stop();
    this.activeHandles.clear();
  }
}

module.exports = { AudioEngine };
