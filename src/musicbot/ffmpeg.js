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
    const bin = bundled?.path;
    if (bin && fs.existsSync(bin)) {
      // Hosting panels can skip the package's postinstall (chmod +x), and then
      // spawning it fails with EACCES. We own the file, so make it executable.
      if (process.platform !== 'win32') {
        try {
          fs.accessSync(bin, fs.constants.X_OK);
        } catch {
          try {
            fs.chmodSync(bin, 0o755);
          } catch {
            /* read-only: keep the path and let the error say so */
          }
        }
      }
      return bin;
    }
  } catch (_) {
    // Optional dependency not installed for this platform.
  }
  return 'ffmpeg';
}

module.exports = { resolveFfmpeg };
