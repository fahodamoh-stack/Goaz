'use strict';

const fs = require('node:fs');
const { AudioSource } = require('./base');
const { startProcess } = require('../../utils/process');
const { UserError } = require('../../utils/errors');

// Same PCM contract as the streaming source: s16le, 48 kHz, stereo on stdout.
const PCM_ARGS = [
  '-hide_banner',
  '-loglevel',
  'error',
  '-nostdin',
  '-vn',
  '-f',
  's16le',
  '-ar',
  '48000',
  '-ac',
  '2',
  'pipe:1',
];

/**
 * Uploaded files, played straight from disk.
 *
 * No yt-dlp here: ffmpeg reads the file, converts whatever container/codec it
 * really is (mp3, m4a/aac, flac, ogg, opus, webm, wav, wma, amr, ...) to PCM,
 * and seeking is a fast input seek because the whole file is local.
 */
class LocalFileSource extends AudioSource {
  constructor({ config, logger }) {
    super();
    this.config = config;
    this.logger = logger;
    this.ffmpeg = config.ffmpegPath || 'ffmpeg';
  }

  get name() {
    return 'file';
  }

  canHandle() {
    return false;
  }

  async search() {
    return [];
  }

  async resolve() {
    throw new UserError('Send the audio file itself, not a link.', { code: 'UPLOAD_NEEDS_FILE' });
  }

  async createStream(track, { seekMs = 0, timeoutMs = this.config.streamTimeoutMs } = {}) {
    const file = track && track.localPath;
    if (!file) throw new UserError('That upload is no longer on disk. Send it again.', { code: 'UPLOAD_MISSING' });
    if (!fs.existsSync(file)) {
      throw new UserError('That upload was cleaned up. Send the file again.', { code: 'UPLOAD_MISSING' });
    }

    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
    if (seekMs > 0) args.push('-ss', (Number(seekMs) / 1000).toFixed(3));
    args.push('-i', file, ...PCM_ARGS);

    const encoder = startProcess(this.ffmpeg, args, { logger: this.logger, label: 'ffmpeg (upload)' });
    const errorHandlers = [];
    const endHandlers = [];
    let stopped = false;

    const stop = () => {
      if (stopped) return;
      stopped = true;
      encoder.kill();
    };

    const emitError = (error) => {
      if (stopped) return;
      for (const handler of errorHandlers) handler(error);
    };

    encoder.onError((error) => emitError(error));
    // stdout can end a moment before the exit code is known, so the "finished"
    // signal waits for the exit: a broken file must surface as an error, not as
    // a track that ended cleanly.
    let sawEnd = false;
    encoder.stdout.on('end', () => {
      sawEnd = true;
    });
    encoder.onExit((code) => {
      if (stopped) return;
      if (code === 0 || code === null) {
        if (sawEnd) for (const handler of endHandlers) handler();
        return;
      }
      emitError(
        new UserError('I could not decode that file. It may be broken or not really audio.', {
          code: 'UPLOAD_UNDECODABLE',
        }),
      );
    });

    // Nothing coming out means the decoder choked; fail loudly instead of hanging.
    const startupTimer = setTimeout(() => {
      if (!stopped && encoder.stdout.readableLength === 0) {
        emitError(new UserError('That file produced no audio.', { code: 'UPLOAD_SILENT' }));
        stop();
      }
    }, timeoutMs);
    encoder.stdout.once('data', () => clearTimeout(startupTimer));
    encoder.stdout.once('end', () => clearTimeout(startupTimer));

    return {
      stream: encoder.stdout,
      stop,
      onError: (handler) => errorHandlers.push(handler),
      onEnd: (handler) => endHandlers.push(handler),
      pids: [encoder.pid],
    };
  }

  async healthCheck() {
    try {
      const { runCommand } = require('../../utils/process');
      const { stdout } = await runCommand(this.ffmpeg, ['-version'], { timeoutMs: 8000, label: 'ffmpeg version' });
      return { ok: true, detail: stdout.split('\n')[0].slice(0, 120) };
    } catch (error) {
      return { ok: false, detail: `ffmpeg not usable: ${error.message}` };
    }
  }
}

module.exports = { LocalFileSource, PCM_ARGS };
