'use strict';

const fs = require('node:fs');

// Where ffmpeg comes from, in order:
//   1. FFMPEG_PATH from .env (the owner's own install),
//   2. the static build shipped as an optional dependency
//      (@ffmpeg-installer/ffmpeg) - hosts like the free plan have no ffmpeg,
//   3. whatever `ffmpeg` is on PATH.
function resolveFfmpeg(configured) {
  if (configured) return configured;
  try {
    const bundled = require('@ffmpeg-installer/ffmpeg');
    if (bundled?.path && fs.existsSync(bundled.path)) return bundled.path;
  } catch (_) {
    // Optional dependency not installed for this platform.
  }
  return 'ffmpeg';
}

module.exports = { resolveFfmpeg };
