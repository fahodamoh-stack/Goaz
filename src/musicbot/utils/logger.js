'use strict';

const fs = require('node:fs');
const path = require('node:path');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
// Keep the on-disk log budget small (was 5 MB x 14 files = up to 70 MB) - the
// free hosting plan has very little disk, and the full log is on the console.
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const KEEP_LOG_FILES = 5;
// Bytes written per daily file in this process. Child loggers share one file,
// so this map lives at module scope; it removes the per-line statSync.
const fileSizes = new Map();

class Logger {
  constructor({ dir, level = 'info', name = 'bot', console: useConsole = true } = {}) {
    this.dir = dir;
    this.level = LEVELS[level] !== undefined ? level : 'info';
    this.name = name;
    this.useConsole = useConsole;
    this.ready = false;
    this.prunedDay = null;
  }

  setLevel(level) {
    if (LEVELS[level] !== undefined) this.level = level;
  }

  child(name) {
    return new Logger({ dir: this.dir, level: this.level, name: `${this.name}:${name}`, console: this.useConsole });
  }

  ensureDir() {
    if (this.ready || !this.dir) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      this.ready = true;
    } catch {
      this.ready = false;
    }
  }

  fileFor(date) {
    const day = date.toISOString().slice(0, 10);
    return path.join(this.dir, `bot-${day}.log`);
  }

  prune(keepFile = null) {
    try {
      const files = fs
        .readdirSync(this.dir)
        .filter((entry) => entry.startsWith('bot-') && entry.endsWith('.log'))
        .map((entry) => ({ entry, time: fs.statSync(path.join(this.dir, entry)).mtimeMs }))
        .sort((a, b) => b.time - a.time);
      const keepBase = keepFile ? path.basename(keepFile) : null;
      // Reserve a slot for the active file even before its first line creates it.
      const keepLimit = keepBase ? Math.max(0, KEEP_LOG_FILES - 1) : KEEP_LOG_FILES;
      const keep = new Set();
      for (const file of files) {
        if (keep.size >= keepLimit) break;
        if (keepBase && file.entry === keepBase) continue;
        keep.add(file.entry);
      }
      if (keepBase && KEEP_LOG_FILES > 0 && files.some((file) => file.entry === keepBase)) keep.add(keepBase);
      for (const file of files) {
        if (keep.has(file.entry)) continue;
        try {
          fs.unlinkSync(path.join(this.dir, file.entry));
        } catch {
          /* another child logger may have pruned it first */
        }
      }
    } catch {
      // Pruning must never throw into the caller.
    }
  }

  // Called once per write: seeds the tracked size on the first write of a file
  // (one statSync), then rotates purely from the in-memory counter.
  rotate(file) {
    let size = fileSizes.get(file);
    if (size === undefined) {
      try {
        size = fs.statSync(file).size;
      } catch {
        size = 0;
      }
    }
    if (size < MAX_LOG_BYTES) {
      fileSizes.set(file, size);
      return;
    }
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.renameSync(file, file.replace(/\.log$/, `.${stamp}.log`));
      this.prune();
    } catch {
      // Log rotation must never throw into the caller.
    }
    fileSizes.set(file, 0);
  }

  write(level, message, meta) {
    if (LEVELS[level] < LEVELS[this.level]) return;
    const now = new Date();
    const detail = meta === undefined ? '' : ` ${safeStringify(meta)}`;
    const line = `[${now.toISOString()}] [${level.toUpperCase()}] [${this.name}] ${message}${detail}`;

    if (this.useConsole) {
      const sink = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
      sink.write(`${line}\n`);
    }
    if (!this.dir) return;
    this.ensureDir();
    if (!this.ready) return;
    const file = this.fileFor(now);
    // Daily files only rotate after 2 MB; on a quiet day they would keep
    // piling up day after day without ever hitting the rotation branch.
    const day = now.toISOString().slice(0, 10);
    if (this.prunedDay !== day) {
      this.prunedDay = day;
      this.prune(file);
    }
    this.rotate(file);
    try {
      fs.appendFileSync(file, `${line}\n`, 'utf8');
      fileSizes.set(file, (fileSizes.get(file) || 0) + Buffer.byteLength(line, 'utf8') + 1);
    } catch {
      // Disk problems must not take the bot down.
    }
  }

  debug(message, meta) {
    this.write('debug', message, meta);
  }

  info(message, meta) {
    this.write('info', message, meta);
  }

  warn(message, meta) {
    this.write('warn', message, meta);
  }

  error(message, meta) {
    this.write('error', message, meta);
  }
}

function safeStringify(meta) {
  if (meta instanceof Error) {
    return JSON.stringify({ error: meta.message, stack: meta.stack, code: meta.code });
  }
  try {
    return JSON.stringify(meta);
  } catch {
    return JSON.stringify({ meta: String(meta) });
  }
}

function createLogger(options = {}) {
  return new Logger(options);
}

module.exports = { Logger, createLogger, LEVELS };
