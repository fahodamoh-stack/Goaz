'use strict';

const { createAudioResource, StreamType } = require('@discordjs/voice');
const { createRegistry } = require('./sources');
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

  /** Resolve a URL (single video or playlist) into tracks. */
  async resolve(url, { requester } = {}) {
    const source = this.registry.forUrl(url);
    if (!source) throw new UserError('That link is not supported.', { code: 'UNSUPPORTED_URL' });
    try {
      return await source.resolve(url, requester);
    } catch (error) {
      if (error instanceof UserError) throw error;
      this.logger.error('resolve failed', { url, error: describeError(error) });
      throw new UserError('I could not load that link. Check it and try again.', { code: 'RESOLVE_FAILED' });
    }
  }

  /** Build the AudioResource for a track, with inline volume for live changes. */
  async createResource(track) {
    const source = this.registry.get(track.source) || this.registry.get('youtube');
    if (!source) throw new UserError('This track has no playable source.', { code: 'NO_SOURCE' });

    const handle = await source.createStream(track);
    const resource = createAudioResource(handle.stream, {
      inputType: StreamType.Raw,
      inlineVolume: true,
      metadata: { track },
    });

    const wrapped = {
      resource,
      stop: () => {
        this.activeHandles.delete(wrapped);
        try {
          handle.stop();
        } catch (error) {
          this.logger.debug('stream stop failed', { error: describeError(error) });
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

    return wrapped;
  }

  stopAll() {
    for (const handle of [...this.activeHandles]) handle.stop();
    this.activeHandles.clear();
  }
}

module.exports = { AudioEngine };
