'use strict';

const fs = require('fs');
const path = require('path');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');

const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

// Decoded-image cache (LRU, byte-capped) so repeated renders do not re-read
// and re-decode the same asset file. Missing files are cached too, so a
// missing asset is only checked once per process.
const MAX_IMAGE_CACHE_ENTRIES = 64;
const MAX_IMAGE_CACHE_BYTES = 64 * 1024 * 1024;

// Content sniffing by magic bytes: the extension is never trusted.
function detectImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.slice(0, 6).toString('latin1') === 'GIF89a' || buf.slice(0, 6).toString('latin1') === 'GIF87a') return 'gif';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

function detectFontType(buf) {
  if (!buf || buf.length < 4) return null;
  const tag = buf.slice(0, 4).toString('latin1');
  if (buf[0] === 0 && buf[1] === 1 && buf[2] === 0 && buf[3] === 0) return 'ttf';
  if (tag === 'true') return 'ttf';
  if (tag === 'OTTO') return 'otf';
  return null;
}

class Assets {
  constructor(config, rootDir) {
    this.config = config;
    this.dir = path.resolve(rootDir, config.assets?.dir || 'assets');
    this.missing = new Set();
    this.fontsRegistered = new Set();
    this._missingPaths = new Set();
    this.imageCache = new Map();
    this._cacheBytes = 0;
  }

  file(name) {
    return path.join(this.dir, name);
  }

  exists(name) {
    return fs.existsSync(this.file(name));
  }

  // Returns {buffer, type} for a verified image, or null (and records the asset as unavailable).
  readImage(name) {
    const p = this.file(name);
    if (this._missingPaths.has(p)) return null;
    if (!fs.existsSync(p)) {
      this.noteMissing(name, 'file not found');
      this._missingPaths.add(p);
      return null;
    }
    const buffer = fs.readFileSync(p);
    const type = detectImageType(buffer);
    if (!type) {
      this.noteMissing(name, 'not a valid image (magic bytes)');
      this._missingPaths.add(p);
      return null;
    }
    return { buffer, type };
  }

  // Bounded LRU decoded-image cache, keyed by the resolved path.
  _cacheImage(p, image) {
    this.imageCache.delete(p);
    const bytes = Math.max(1, (image.width || 1) * (image.height || 1) * 4);
    this.imageCache.set(p, { image, bytes });
    this._cacheBytes += bytes;
    while (this.imageCache.size > MAX_IMAGE_CACHE_ENTRIES || this._cacheBytes > MAX_IMAGE_CACHE_BYTES) {
      const oldest = this.imageCache.keys().next();
      if (oldest.done) break;
      const entry = this.imageCache.get(oldest.value);
      this.imageCache.delete(oldest.value);
      if (entry) this._cacheBytes -= entry.bytes;
    }
  }

  // Drops every decoded asset image (the periodic cache sweep calls this).
  // Files stay on disk; the next render decodes them again.
  clearImageCache() {
    const n = this.imageCache.size;
    this.imageCache.clear();
    this._cacheBytes = 0;
    return n;
  }

  invalidate(name) {
    const p = this.file(name);
    const entry = this.imageCache.get(p);
    if (entry) {
      this.imageCache.delete(p);
      this._cacheBytes -= entry.bytes;
    }
    this._missingPaths.delete(p);
  }

  async loadImage(name) {
    const p = this.file(name);
    if (this._missingPaths.has(p)) return null;
    if (this.imageCache.has(p)) return this.imageCache.get(p).image;
    const data = this.readImage(name);
    if (!data) return null;
    try {
      const image = await loadImage(data.buffer);
      this._cacheImage(p, image);
      return image;
    } catch (err) {
      this.noteMissing(name, `decode failed: ${err.message}`);
      this._missingPaths.add(p);
      return null;
    }
  }

  noteMissing(name, reason) {
    if (!this.missing.has(name)) {
      this.missing.add(name);
      console.warn(`[assets] ${name} unavailable: ${reason}`);
    }
  }

  registerFonts() {
    for (const [family, file] of Object.entries(this.config.assets?.fonts || {})) {
      const p = this.file(file);
      if (!fs.existsSync(p)) {
        this.noteMissing(file, 'font file not found');
        continue;
      }
      if (!detectFontType(fs.readFileSync(p))) {
        this.noteMissing(file, 'not a valid font file');
        continue;
      }
      try {
        if (GlobalFonts.registerFromPath(p, family)) this.fontsRegistered.add(family);
      } catch (err) {
        this.noteMissing(file, `font registration failed: ${err.message}`);
      }
    }
    return [...this.fontsRegistered];
  }

  // Arabic text -> ZainRounded, everything else -> Awkward. Safe generic fallback at the end.
  fontFamily(text) {
    const primary = ARABIC_RE.test(String(text || '')) ? 'ZainRounded' : 'Awkward';
    return `"${primary}", "Awkward", "ZainRounded", sans-serif`;
  }

  font(size, text, weight = '') {
    return `${weight ? `${weight} ` : ''}${size}px ${this.fontFamily(text)}`;
  }

  // Report used by scripts/diagnose.js
  inventory() {
    const wanted = [
      ...Object.values(this.config.assets?.fonts || {}),
      ...(this.config.assets?.bars || []),
      this.config.assets?.levelUpBackground,
      this.config.assets?.shopBanner,
      this.config.assets?.rulesBanner,
      this.config.assets?.ticketPanel,
      this.config.assets?.welcomeBackground,
    ].filter(Boolean);
    return wanted.map((name) => {
      const p = this.file(name);
      if (!fs.existsSync(p)) return { name, status: 'missing' };
      const buf = fs.readFileSync(p);
      const type = detectImageType(buf) || detectFontType(buf);
      return { name, status: type ? 'ok' : 'invalid', type, bytes: buf.length };
    });
  }
}

module.exports = { Assets, detectImageType, detectFontType, ARABIC_RE, createCanvas, loadImage };
