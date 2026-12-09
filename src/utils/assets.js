'use strict';

const fs = require('fs');
const path = require('path');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');

const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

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
    if (!fs.existsSync(p)) {
      this.noteMissing(name, 'file not found');
      return null;
    }
    const buffer = fs.readFileSync(p);
    const type = detectImageType(buffer);
    if (!type) {
      this.noteMissing(name, 'not a valid image (magic bytes)');
      return null;
    }
    return { buffer, type };
  }

  async loadImage(name) {
    const data = this.readImage(name);
    if (!data) return null;
    try {
      return await loadImage(data.buffer);
    } catch (err) {
      this.noteMissing(name, `decode failed: ${err.message}`);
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
