'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { once } = require('node:events');
const { runCommand } = require('../utils/process');
const { UserError, describeError } = require('../utils/errors');
const { Track } = require('./track');

// What we accept by name or content type. ffmpeg decides in the end; this list
// only keeps obvious non-audio (images, archives, PDFs) out of the pipeline.
const AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.mp2',
  '.mpga',
  '.m4a',
  '.m4b',
  '.aac',
  '.wav',
  '.flac',
  '.ogg',
  '.oga',
  '.opus',
  '.spx',
  '.webm',
  '.weba',
  '.mp4',
  '.m4v',
  '.mkv',
  '.mov',
  '.wma',
  '.amr',
  '.aiff',
  '.aif',
  '.caf',
  '.3gp',
  '.ts',
]);

const AUDIO_MIME = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
  'video/mpeg',
  'application/ogg',
]);

function megabytes(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024 * 1024) return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  return `${(value / (1024 * 1024)).toFixed(value >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

function looksLikeAudio({ name = '', contentType = '' } = {}) {
  const type = String(contentType || '').toLowerCase();
  if (type.startsWith('audio/')) return true;
  if (AUDIO_MIME.has(type)) return true;
  return AUDIO_EXTENSIONS.has(path.extname(String(name || '')).toLowerCase());
}

/** "My Song (1).mp3" -> "My Song (1)" */
function titleFromFilename(name) {
  const base = path.basename(String(name || 'audio'));
  const withoutExt = base.replace(/\.[A-Za-z0-9]{1,5}$/, '');
  const cleaned = withoutExt.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (cleaned || 'Uploaded audio').slice(0, 100);
}

/**
 * Uploaded audio: validate, download to disk, probe, and clean up.
 *
 * Files live in `data/uploads` under a random name, are played straight from
 * disk by ffmpeg (no yt-dlp involved), and are deleted when the track leaves
 * the player or when they age out.
 */
class UploadStore {
  constructor({ config, logger, fetchImpl = null }) {
    this.config = config;
    this.logger = logger;
    this.fetch = fetchImpl || ((...args) => globalThis.fetch(...args));
    this.dir = config.uploadsDir || path.join(config.databaseDir || config.root || process.cwd(), 'uploads');
    this.maxBytes = Math.max(1, Number(config.maxUploadMb) || 50) * 1024 * 1024;
    // One file is capped above; the whole cache needs a ceiling too. Without it
    // a member can post audio files in a loop and fill the host's disk, because
    // a queued upload stays on disk until it is played or ages out.
    this.maxTotalBytes = Math.max(1, Number(config.maxUploadTotalMb) || 500) * 1024 * 1024;
    this.ttlMs = Math.max(1, Number(config.uploadTtlMinutes) || 180) * 60 * 1000;
    this.timeoutMs = Math.max(5000, Number(config.uploadTimeoutMs) || 60000);
    this.ffmpeg = config.ffmpegPath || 'ffmpeg';
  }

  ensureDir() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch (error) {
      this.logger.error('upload dir is not writable', { dir: this.dir, error: describeError(error) });
      throw new UserError('I cannot store uploads on this host right now.', { code: 'UPLOAD_NO_STORAGE' });
    }
  }

  /** Bytes already used by files in the upload directory. */
  usedBytes() {
    let total = 0;
    let entries;
    try {
      entries = fs.readdirSync(this.dir);
    } catch (_) {
      return 0;
    }
    for (const entry of entries) {
      try {
        const stat = fs.statSync(path.join(this.dir, entry));
        if (stat.isFile()) total += stat.size;
      } catch (_) {
        /* a file another process just removed is fine */
      }
    }
    return total;
  }

  /**
   * Free space for one more upload, after dropping expired files. Throws when
   * the cache is full so the member hears it before any bandwidth is spent.
   * @returns {number} bytes still available
   */
  ensureCapacity(expected = 0) {
    this.sweep();
    const room = this.maxTotalBytes - this.usedBytes();
    if (room <= 0 || expected > room) {
      throw new UserError('Upload storage is full right now. Try again in a few minutes, or send a link instead.', {
        code: 'UPLOAD_STORAGE_FULL',
      });
    }
    return room;
  }

  /** Cheap checks before any bandwidth or disk is spent. */
  validate(attachment) {
    if (!attachment || !attachment.url) {
      throw new UserError('That file has no download link.', { code: 'UPLOAD_NO_URL' });
    }
    const name = String(attachment.name || attachment.filename || 'audio');
    const contentType = String(attachment.contentType || attachment.content_type || '');
    if (!looksLikeAudio({ name, contentType })) {
      throw new UserError(`I can only play audio. **${name.slice(0, 60)}** does not look like one.`, {
        code: 'UPLOAD_NOT_AUDIO',
      });
    }
    const size = Number(attachment.size) || 0;
    if (size > this.maxBytes) {
      throw new UserError(
        `That file is ${megabytes(size)}; the limit is ${megabytes(this.maxBytes)}. Send a smaller one.`,
        { code: 'UPLOAD_TOO_LARGE' },
      );
    }
    return { name, contentType, size };
  }

  /**
   * Stream the attachment to disk, enforcing the cap on the bytes actually
   * received (a lying Content-Length or size field cannot get past it).
   */
  async download(attachment, { name }) {
    this.ensureDir();
    // The cap for this download is the smaller of the per-file limit and what
    // the shared cache can still hold.
    const maxBytes = Math.min(this.maxBytes, this.ensureCapacity(Number(attachment.size) || 0));
    const ext = path.extname(name).toLowerCase() || '.bin';
    const file = path.join(this.dir, `${Date.now()}-${randomUUID().slice(0, 8)}${ext}`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let written = 0;

    const cleanup = () => {
      try {
        fs.rmSync(file, { force: true });
      } catch (_) {
        /* best effort */
      }
    };

    try {
      const response = await this.fetch(attachment.url, { signal: controller.signal });
      if (!response || !response.ok) {
        throw new UserError(`I could not download that file (HTTP ${response ? response.status : 'error'}).`, {
          code: 'UPLOAD_DOWNLOAD_FAILED',
        });
      }
      const declared = Number(response.headers && response.headers.get ? response.headers.get('content-length') : 0);
      if (declared > maxBytes) {
        throw new UserError(`That file is ${megabytes(declared)}; the limit is ${megabytes(this.maxBytes)}.`, {
          code: 'UPLOAD_TOO_LARGE',
        });
      }

      const out = fs.createWriteStream(file);
      const tooLarge = () => new UserError('That file is bigger than the upload limit.', { code: 'UPLOAD_TOO_LARGE' });

      if (response.body && typeof response.body.getReader === 'function') {
        // Read the web stream by hand: it lets us stop mid-download the moment
        // the byte counter passes the cap, without fighting stream adapters.
        const reader = response.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            written += value.length;
            if (written > maxBytes) {
              await reader.cancel().catch(() => {});
              throw tooLarge();
            }
            if (!out.write(Buffer.from(value))) await once(out, 'drain');
          }
        } finally {
          reader.releaseLock?.();
        }
        await new Promise((resolve, reject) => {
          out.end(() => resolve());
          out.on('error', reject);
        });
      } else {
        const source = Readable.from(response.body || []);
        await new Promise((resolve, reject) => {
          source.on('data', (chunk) => {
            written += chunk.length;
            if (written > maxBytes) source.destroy(tooLarge());
          });
          source.on('error', reject);
          out.on('error', reject);
          out.on('finish', resolve);
          source.pipe(out);
        });
      }

      if (written === 0) throw new UserError('That file came through empty.', { code: 'UPLOAD_EMPTY' });
      return { file, bytes: written };
    } catch (error) {
      cleanup();
      if (error && error.name === 'AbortError') {
        throw new UserError('That upload took too long to download.', { code: 'UPLOAD_TIMEOUT' });
      }
      if (error instanceof UserError) throw error;
      this.logger.warn('upload download failed', { error: describeError(error) });
      throw new UserError('I could not download that file. Try sending it again.', { code: 'UPLOAD_DOWNLOAD_FAILED' });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Ask ffmpeg what the file actually is. `ffmpeg -i` exits non-zero with the
   * stream info on stderr, which is the probe we get without shipping ffprobe.
   */
  async probe(file) {
    const stderr = await this.probeOutput(file);

    const audio = stderr.match(/Stream #\d+:\d+[^\n]*?: Audio: ([A-Za-z0-9_]+)([^\n]*)/i);
    if (!audio) {
      throw new UserError('That file has no audio I can play.', { code: 'UPLOAD_NO_AUDIO' });
    }
    const codec = audio[1].toLowerCase();
    const sampleRate = Number((audio[2].match(/(\d+)\s*Hz/) || [])[1]) || 0;
    const channels = /stereo/i.test(audio[2]) ? 2 : /mono/i.test(audio[2]) ? 1 : 0;

    const durationMatch = stderr.match(/Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/);
    let durationMs = 0;
    if (durationMatch) {
      durationMs = Math.round(
        (Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])) * 1000,
      );
    }

    return { codec, sampleRate, channels, durationMs, raw: stderr.slice(0, 2000) };
  }

  /**
   * `ffmpeg -i <file>` with no output exits non-zero after printing the stream
   * info to stderr, so the interesting text is on the error path.
   */
  async probeOutput(file) {
    try {
      const result = await runCommand(this.ffmpeg, ['-hide_banner', '-nostdin', '-i', file], {
        timeoutMs: 15000,
        label: 'ffmpeg probe',
        logger: this.logger,
      });
      return result.stderr || '';
    } catch (error) {
      if (error && error.stderr) return error.stderr;
      return String((error && error.message) || '');
    }
  }

  /** Validate, download, probe and turn an attachment into a playable track. */
  async accept(attachment, { requester = {} } = {}) {
    const { name, contentType } = this.validate(attachment);
    const { file, bytes } = await this.download(attachment, { name });

    let info;
    try {
      info = await this.probe(file);
    } catch (error) {
      try {
        fs.rmSync(file, { force: true });
      } catch (_) {
        /* best effort */
      }
      throw error instanceof UserError
        ? error
        : new UserError('I could not read that audio file.', { code: 'UPLOAD_UNREADABLE' });
    }

    const track = new Track({
      id: `upload:${path.basename(file)}`,
      title: titleFromFilename(name),
      artist: requester.name || null,
      duration: info.durationMs > 0 ? info.durationMs / 1000 : 0,
      url: attachment.url,
      source: 'file',
      requesterId: requester.id || null,
      requesterName: requester.name || null,
    });
    track.localPath = file;
    track.upload = {
      name,
      contentType,
      bytes,
      codec: info.codec,
      sampleRate: info.sampleRate,
      channels: info.channels,
      durationKnown: info.durationMs > 0,
    };
    this.logger.info('upload accepted', {
      name,
      codec: info.codec,
      bytes,
      durationMs: info.durationMs,
      title: track.title,
    });
    return track;
  }

  /** Delete one cached file (a path, a track, or nothing). */
  release(target) {
    const file = typeof target === 'string' ? target : target && target.localPath;
    if (!file) return false;
    try {
      fs.rmSync(file, { force: true });
      if (typeof target === 'object' && target) target.localPath = null;
      return true;
    } catch (error) {
      this.logger.debug('upload cleanup failed', { file, error: describeError(error) });
      return false;
    }
  }

  /** Delete cached files older than the TTL. Runs at boot and after playback. */
  sweep(now = Date.now()) {
    let removed = 0;
    let dir;
    try {
      dir = fs.readdirSync(this.dir);
    } catch (_) {
      return 0;
    }
    for (const entry of dir) {
      const file = path.join(this.dir, entry);
      try {
        const stat = fs.statSync(file);
        if (!stat.isFile()) continue;
        if (now - stat.mtimeMs < this.ttlMs) continue;
        fs.rmSync(file, { force: true });
        removed += 1;
      } catch (_) {
        /* a file another process just removed is fine */
      }
    }
    if (removed) this.logger.info('upload cache swept', { removed });
    return removed;
  }
}

module.exports = { UploadStore, looksLikeAudio, titleFromFilename, megabytes, AUDIO_EXTENSIONS };
