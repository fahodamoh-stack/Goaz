'use strict';

// Ready-made looks, so a new customer picks one and is finished in a minute and
// then adjusts the details. A preset is only a starting point: applying one
// writes the same fields /brand set would write, so everything stays editable.

const PRESETS = Object.freeze({
  midnight: Object.freeze({
    id: 'midnight',
    label: 'Midnight',
    language: 'en',
    summary: 'Quiet dark grey, white text, no colour noise.',
    theme: Object.freeze({
      colors: Object.freeze({ info: 0x2b2d31, success: 0x57f287, error: 0xed4245, warning: 0xfee75c }),
      footer: '{brand}',
    }),
    emoji: Object.freeze({}),
  }),
  sand: Object.freeze({
    id: 'sand',
    label: 'Sand',
    language: 'ar',
    summary: 'Warm brown and gold, Arabic first.',
    theme: Object.freeze({
      colors: Object.freeze({ info: 0x4a3b2a, success: 0x7fa650, error: 0xc0503f, warning: 0xe0b25c }),
      footer: '{brand}',
    }),
    emoji: Object.freeze({}),
  }),
  ocean: Object.freeze({
    id: 'ocean',
    label: 'Ocean',
    language: 'en',
    summary: 'Deep blue with a light accent.',
    theme: Object.freeze({
      colors: Object.freeze({ info: 0x1f3b57, success: 0x4fd1a5, error: 0xe05a5a, warning: 0xf2c14e }),
      footer: '{brand}',
    }),
    emoji: Object.freeze({}),
  }),
  mono: Object.freeze({
    id: 'mono',
    label: 'Mono',
    language: 'en',
    summary: 'Greyscale, for servers that want the bot to disappear.',
    theme: Object.freeze({
      colors: Object.freeze({ info: 0x36393f, success: 0x8a8f98, error: 0x8a8f98, warning: 0x8a8f98 }),
      footer: '{brand}',
    }),
    emoji: Object.freeze({}),
  }),
});

/** @returns {any[]} */
function presetList() {
  return Object.values(PRESETS);
}

/**
 * @param {unknown} id
 * @returns {any | null}
 */
function presetOf(id) {
  const key = String(id || '');
  return Object.prototype.hasOwnProperty.call(PRESETS, key) ? PRESETS[key] : null;
}

module.exports = { PRESETS, presetList, presetOf };
