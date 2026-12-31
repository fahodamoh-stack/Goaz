'use strict';

const { YouTubeSource } = require('./youtube');
const { LocalFileSource } = require('./local');

/**
 * Source registry. To add a source later, implement the AudioSource contract
 * (see base.js) and push an instance here, or call registry.register().
 */
class SourceRegistry {
  constructor(sources = []) {
    this.sources = [...sources];
  }

  register(source) {
    if (!source || typeof source.name !== 'string') throw new Error('A source needs a name');
    this.sources = this.sources.filter((existing) => existing.name !== source.name);
    this.sources.push(source);
    return this;
  }

  get(name) {
    return this.sources.find((source) => source.name === name) || null;
  }

  /** First source that claims the input as its own URL. */
  forUrl(query) {
    return this.sources.find((source) => source.canHandle(query)) || null;
  }

  get names() {
    return this.sources.map((source) => source.name);
  }
}

function createRegistry({ config, logger }) {
  const registry = new SourceRegistry();
  registry.register(new YouTubeSource({ config, logger: logger.child('youtube') }));
  // Uploaded files: played from disk, no network, no yt-dlp.
  registry.register(new LocalFileSource({ config, logger: logger.child('local') }));
  return registry;
}

module.exports = { SourceRegistry, createRegistry };
