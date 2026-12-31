'use strict';

const { Transform } = require('node:stream');

/**
 * Scales 16-bit stereo PCM (the ffmpeg output) by `gain`.
 *
 * The player used to rely on the voice library's inline volume, which only
 * works while the input is raw PCM. Once we encode Opus ourselves (to control
 * the bitrate), the gain has to sit in front of the encoder, so it lives here.
 *
 * Samples are clipped, never wrapped: a 150% volume on a loud track distorts
 * a little instead of producing a horrible click.
 */
function createGainStream(gain = 1) {
  let current = normalizeGain(gain);
  let carry = null;

  const stream = new Transform({
    transform(chunk, _encoding, callback) {
      let buffer = chunk;
      if (carry) {
        buffer = Buffer.concat([carry, buffer]);
        carry = null;
      }
      // A chunk may split a 2-byte sample; hold the odd byte for the next one.
      const even = buffer.length - (buffer.length % 2);
      if (even !== buffer.length) {
        carry = buffer.subarray(even);
        buffer = buffer.subarray(0, even);
      }
      if (current === 1 || buffer.length === 0) {
        callback(null, buffer);
        return;
      }
      const out = Buffer.from(buffer);
      for (let i = 0; i + 1 < out.length; i += 2) {
        let value = Math.round(out.readInt16LE(i) * current);
        if (value > 32767) value = 32767;
        else if (value < -32768) value = -32768;
        out.writeInt16LE(value, i);
      }
      callback(null, out);
    },
  });

  stream.setGain = (value) => {
    current = normalizeGain(value);
  };
  stream.getGain = () => current;
  return stream;
}

function normalizeGain(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 1;
  return Math.min(4, number);
}

/**
 * Opus encoder with an explicit bitrate, or null when no Opus module is
 * installed. Null is not fatal: the engine falls back to raw PCM and lets the
 * voice library encode at its default bitrate.
 */
function createOpusEncoder({ bitrate = 96000, frameSize = 960, rate = 48000, channels = 2 } = {}) {
  let prism;
  try {
    // Transitive dependency of @discordjs/voice; resolved from the same tree.
    prism = require('prism-media');
  } catch (_) {
    return null;
  }
  try {
    const encoder = new prism.opus.Encoder({ rate, channels, frameSize });
    if (typeof encoder.setBitrate === 'function') encoder.setBitrate(bitrate);
    if (typeof encoder.setFEC === 'function') encoder.setFEC(true);
    return encoder;
  } catch (_) {
    return null;
  }
}

module.exports = { createGainStream, createOpusEncoder, normalizeGain };
