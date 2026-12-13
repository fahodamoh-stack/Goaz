'use strict';

// Audio filter presets mapped to Lavalink filter options (Shoukaku's
// FilterOptions). `volume` (0-5 multiplier) is merged in by the manager
// when the user volume goes above 100%, so presets leave it unset.

const PRESETS = {
  off: {
    label: 'Off',
    emojiKey: 'filterReset',
    filters: null,
  },
  bassboost: {
    label: 'Bass Boost',
    emojiKey: 'filterBass',
    filters: {
      equalizer: [
        { band: 0, gain: 0.25 },
        { band: 1, gain: 0.2 },
        { band: 2, gain: 0.12 },
        { band: 3, gain: 0.06 },
        { band: 4, gain: 0.02 },
        { band: 5, gain: -0.02 },
        { band: 6, gain: -0.04 },
      ],
    },
  },
  nightcore: {
    label: 'Nightcore',
    emojiKey: 'filterNightcore',
    filters: { timescale: { speed: 1.25, pitch: 1.3, rate: 1.0 } },
  },
  '8d': {
    label: '8D Audio',
    emojiKey: 'filter8d',
    filters: { rotation: { rotationHz: 0.2 } },
  },
  vaporwave: {
    label: 'Vaporwave',
    emojiKey: 'filterVaporwave',
    filters: {
      timescale: { speed: 0.82, pitch: 0.78, rate: 0.95 },
      lowPass: { smoothing: 18 },
    },
  },
  equalizer: {
    label: 'Equalizer',
    emojiKey: 'filterEqualizer',
    filters: {
      equalizer: [
        { band: 0, gain: 0.08 },
        { band: 1, gain: 0.05 },
        { band: 2, gain: 0.1 },
        { band: 3, gain: 0.12 },
        { band: 4, gain: 0.14 },
        { band: 5, gain: 0.12 },
        { band: 6, gain: 0.1 },
        { band: 7, gain: 0.06 },
        { band: 8, gain: 0.02 },
      ],
    },
  },
};

const RESET_ALIAS = 'reset';

function presetFor(key) {
  if (key === RESET_ALIAS) return { key: 'off', ...PRESETS.off };
  if (PRESETS[key]) return { key, ...PRESETS[key] };
  return { key: 'off', ...PRESETS.off };
}

function filterOptionsFor(key, volumePercent) {
  const preset = presetFor(key);
  if (!preset.filters) return null;
  const out = JSON.parse(JSON.stringify(preset.filters));
  const pct = Number(volumePercent);
  if (Number.isFinite(pct) && pct > 100) out.volume = Math.min(5, pct / 100);
  return out;
}

module.exports = { PRESETS, RESET_ALIAS, presetFor, filterOptionsFor };
