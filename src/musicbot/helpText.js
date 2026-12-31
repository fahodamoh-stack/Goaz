'use strict';

const { qualityLabel } = require('./music/quality');

// Where each command shows up. Anything not listed still appears, under
// "More", so a new command can never be missing from the help.
const GROUP_OF = {
  play: 'Playback',
  pause: 'Playback',
  resume: 'Playback',
  skip: 'Playback',
  previous: 'Playback',
  stop: 'Playback',
  artist: 'Playback',
  repeat: 'Playback',
  loop: 'Playback',
  queue: 'Queue',
  remove: 'Queue',
  clear: 'Queue',
  shuffle: 'Queue',
  jump: 'Queue',
  move: 'Queue',
  playlist: 'Playlists',
  volume: 'Controls',
  seek: 'Controls',
  nowplaying: 'Controls',
  panel: 'Controls',
  leave: 'Controls',
  help: 'Controls',
};

const GROUP_ORDER = ['Playback', 'Queue', 'Playlists', 'Controls', 'More'];

const PANEL_BUTTONS = [
  '**Prev** / **Pause** / **Skip** / **Stop** - transport',
  '**Queue** - the queue, page by page',
  '**Vol -** / **Vol +** / **%** - volume down, up, back to default',
  '**Loop** - off, track, queue',
  '**Shuffle** - shuffle what is waiting',
  '**-10s** / **+10s** - seek inside the track',
  '**Remove** / **Clear** / **Leave** - drop the last track, empty the queue, leave voice',
  '**Info** / **Like** / **Replay** / **Fry** - details, save the song, play it again, loud mode',
  '**HD** - highest quality the stream allows',
  '**Jump menu** - pick any queued track by number',
];

function commandLines(registry) {
  const buckets = new Map(GROUP_ORDER.map((name) => [name, []]));
  const commands = registry && typeof registry.toJSON === 'function' ? registry.toJSON() : [];
  for (const command of commands) {
    const group = GROUP_OF[command.name] || 'More';
    if (!buckets.has(group)) buckets.set(group, []);
    const description = String(command.description || '').trim();
    buckets.get(group).push(`\`/${command.name}\`${description ? ` - ${description}` : ''}`);
  }
  return buckets;
}

/**
 * The one music help, shared by `/help` and the `.m` prefix command.
 * It is built from the live command registry, so it lists what the bot
 * actually supports rather than a hand-kept list that drifts.
 */
function buildMusicHelp({ registry, config = {}, sources = [] } = {}) {
  const buckets = commandLines(registry);
  const sections = [];
  for (const name of GROUP_ORDER) {
    const lines = buckets.get(name) || [];
    if (!lines.length) continue;
    sections.push({ name, value: lines.join('\n') });
  }
  sections.push({ name: 'Panel buttons', value: PANEL_BUTTONS.join('\n') });

  const details = [
    `Prefix: \`${config.prefix || '.'}play <song or link>\` also works in chat.`,
    'Audio files: `/play file:` with an attachment, or just post the file in the chat - mp3, m4a, wav, flac, ogg, opus, webm and anything else ffmpeg can decode.',
    `Volume cap: **${config.maxVolume ?? 150}%** • Default quality: **${qualityLabel(config.audioQuality)}** • HD button switches to the highest bitrate.`,
    `Sources: ${sources.length ? sources.join(', ') : 'youtube, soundcloud, spotify links'}.`,
  ];
  sections.push({ name: 'Good to know', value: details.join('\n') });

  const text = sections.map((section) => `**${section.name}**\n${section.value}`).join('\n\n');
  return { sections, text };
}

module.exports = { buildMusicHelp, PANEL_BUTTONS, GROUP_OF };
