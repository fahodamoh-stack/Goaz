'use strict';

// Goaz design tokens - "Goaz Nocturne".
//
// One dark, precise surface, restrained status colours, and one set of copy,
// spacing and limit rules. Every user-facing card, panel, button, canvas card
// and error message reads its values from here, so the bot renders like one
// product and a single change lands everywhere.
//
// The palette is centralised twice on purpose: NOCTURNE holds the hex values
// that canvas drawing needs, COLORS holds the integer equivalents Discord's
// embed accent and container accent take. Nothing else in the codebase should
// carry a literal colour.

const NOCTURNE = Object.freeze({
  // Depth: void behind everything, then four surfaces from back to front.
  void: '#090B10',
  background: '#0D1017',
  surface: '#121722',
  surfaceRaised: '#171F2B',
  surfaceElevated: '#1D2735',
  surfaceInset: '#0B0F16',
  // Hairlines. A border is never brighter than the text it separates.
  border: '#27303D',
  borderSubtle: '#202936',
  borderStrong: '#354257',
  // Type.
  textPrimary: '#F3F5FA',
  textSecondary: '#A5AFBF',
  textMuted: '#748094',
  textDisabled: '#515D6E',
  // One accent, one support, one soft fill. Aqua and gold are reserved for
  // state that means something (streak, top rank, reward).
  accentPrimary: '#9295FF',
  accentSecondary: '#777DE6',
  accentSoft: '#34365C',
  accentAqua: '#69D5D0',
  accentGold: '#E5B96F',
  // Status.
  success: '#63C99B',
  warning: '#E7B968',
  danger: '#E87979',
  info: '#7EACED',
});

// Geometry, in layout points. Cards 18, nested panels 14, controls 10, badges 8.
const RADIUS = Object.freeze({ card: 18, panel: 14, control: 10, badge: 8, pill: 999 });

// Type scale. Hero numerals, then headings, then labels; nothing else invents a
// size. Kept as numbers so canvas cards and text cards stay in step.
const TYPE_SCALE = Object.freeze({
  hero: 40,
  heroSmall: 32,
  heading: 22,
  subheading: 15,
  body: 13,
  label: 11,
  micro: 9.5,
});

// Spacing steps. Composition comes from these, not from eye-placed offsets.
const SPACE = Object.freeze({ xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 });

function hexToInt(hex) {
  const m = String(hex || '')
    .replace('#', '')
    .match(/^([0-9a-f]{6})$/i);
  return m ? parseInt(m[1], 16) : 0x121722;
}

const COLORS = Object.freeze({
  // Neutral surface: every card, panel, list and music interface.
  surface: hexToInt(NOCTURNE.surface),
  // A quieter surface for nested/secondary blocks.
  surfaceAlt: hexToInt(NOCTURNE.surfaceInset),
  // The one accent, for cards that carry no status.
  accent: hexToInt(NOCTURNE.accentPrimary),
  accentSoft: hexToInt(NOCTURNE.accentSoft),
  // Status colours: used only when the message carries that status, never for
  // decoration. Discord draws them as the embed's left border.
  success: hexToInt(NOCTURNE.success),
  warning: hexToInt(NOCTURNE.warning),
  danger: hexToInt(NOCTURNE.danger),
  info: hexToInt(NOCTURNE.info),
  gold: hexToInt(NOCTURNE.accentGold),
  aqua: hexToInt(NOCTURNE.accentAqua),
});

// Discord draws a Components V2 container's accent as a 4px strip down the
// card's full height. When the card's identity lives in its header picture, the
// strip is noise: this is the client's own container background, so an accent
// set to it disappears and leaves one accent on the card.
const CONTAINER_NEUTRAL = 0x2b2d31;

const VARIANT_COLORS = Object.freeze({
  info: COLORS.surface,
  list: COLORS.surface,
  success: COLORS.success,
  warning: COLORS.warning,
  error: COLORS.danger,
  log: COLORS.surface,
  moderation: COLORS.danger,
  ticket: COLORS.surface,
  profile: COLORS.surface,
  paginated: COLORS.surface,
});

// Discord's hard limits. Cards are sized against these so a long title, queue
// or warning list can never make a command fail to send.
const LIMITS = Object.freeze({
  title: 256,
  titleRecommended: 80,
  description: 4096,
  fieldName: 256,
  fieldValue: 1024,
  fields: 25,
  footer: 2048,
  author: 256,
  total: 6000,
  embedsPerMessage: 10,
  buttonLabel: 80,
  selectLabel: 100,
  selectDescription: 100,
  selectOptions: 25,
  buttonsPerRow: 5,
  rowsPerMessage: 5,
  content: 2000,
});

// Copy that appears in more than one place. One wording, one place.
const COPY = Object.freeze({
  expired: 'This menu expired. Run the command again.',
  notYours: 'This menu belongs to someone else.',
  unknown: 'Something went wrong. Try again.',
  permission: 'You do not have permission to do that.',
  missingArgument: 'That command needs an argument.',
  empty: 'Nothing to show.',
  loading: 'Working on it...',
});

// Shown before a status line. Empty by default: the neutral design carries
// status in the title and colour, not in decorative marks. The bot's own
// application emojis can be filled in from config.json -> embedStyle.emojis.
const STATUS_MARKS = Object.freeze({
  info: '',
  success: '',
  warning: '',
  error: '',
});

const SEPARATORS = Object.freeze({
  // Between a title and its qualifier: "Queue — 12 tracks".
  title: ' — ',
  // Between metadata items: "Page 2/5 • 12 tracks".
  meta: ' • ',
  // A quoted blank line between sections (the house card style).
  section: '>',
});

const BRANDING = 'Glory';

const CUSTOM_EMOJI = /<a?:\w+:\d+>/g;
// Decorative unicode emoji: pictographs, flags, skin tones and the joiners that
// glue sequences together. Written as alternatives (not one character class) so
// a whole ZWJ sequence is matched and removed.
const UNICODE_EMOJI =
  /\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\uFE0E|\uFE0F|\u20E3|\u200D/gu;
// Private-use sentinels for the application emoji we must not strip.
const KEEP_OPEN = '\uE000';
const KEEP_CLOSE = '\uE001';
// Words that stay upper case in a title.
const SHOUT_ALLOWLIST = new Set([
  'XP',
  'RPS',
  'UI',
  'UX',
  'ID',
  'VC',
  'AFK',
  'GIF',
  'NSFW',
  'DND',
  'DM',
  'DMs',
  'BOT',
  'AI',
  'URL',
  'OK',
]);

function clamp(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  if (max <= 1) return s.slice(0, max);
  return `${s.slice(0, max - 1)}…`;
}

function colorFor(variant) {
  const key = String(variant || 'info').toLowerCase();
  return Object.prototype.hasOwnProperty.call(VARIANT_COLORS, key) ? VARIANT_COLORS[key] : COLORS.surface;
}

// Removes decorative unicode emoji but keeps the bot's own application emoji
// (<:name:id> / <a:name:id>), which are part of the owner's icon set.
function stripDecorativeEmoji(text) {
  const custom = [];
  const kept = String(text ?? '').replace(CUSTOM_EMOJI, (match) => {
    custom.push(match);
    return `${KEEP_OPEN}${custom.length - 1}${KEEP_CLOSE}`;
  });
  const stripped = kept.replace(UNICODE_EMOJI, '');
  return stripped.replace(/\uE000(\d+)\uE001/g, (_, i) => custom[Number(i)]);
}

// Quietens ALL-CAPS words (except the allowlist) so titles read the same.
function deShout(text) {
  return String(text ?? '').replace(/\b[A-Z]{4,}\b/g, (word) => {
    if (SHOUT_ALLOWLIST.has(word)) return word;
    return word[0] + word.slice(1).toLowerCase();
  });
}

// Lowercase titles are the house style (the owner's reference card reads
// "rules", "welcome"). Acronyms in the allowlist and Arabic stay untouched.
function toLowerTitle(text) {
  return String(text ?? '').replace(/\b[A-Za-z][A-Za-z0-9'’.-]*\b/g, (word) => {
    if (SHOUT_ALLOWLIST.has(word)) return word;
    return word.toLowerCase();
  });
}

// One title convention: no decorative emoji, lowercase, no stray whitespace,
// no doubled separators, no trailing separators.
function normalizeTitle(text, max = LIMITS.title) {
  let s = stripDecorativeEmoji(text);
  s = toLowerTitle(s);
  s = s
    .replace(/\s+/g, ' ')
    .replace(/(\s*—\s*){2,}/g, SEPARATORS.title)
    // Leading/trailing separators go; '?' and '!' stay (a question mark is content).
    .replace(/^[\s\-—:•]+|[\s\-—:•]+$/g, '')
    .trim();
  return clamp(s, max);
}

// Body text: keeps formatting, removes decorative emoji and trailing spaces.
function normalizeBody(text) {
  return String(text ?? '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// "Queue — 12 tracks" / "Queue" with no qualifier.
function titleWith(title, qualifier) {
  const head = normalizeTitle(title);
  const tail = qualifier == null || qualifier === '' ? '' : String(qualifier).trim();
  if (!head) return clamp(tail, LIMITS.title);
  if (!tail) return head;
  return clamp(`${head}${SEPARATORS.title}${tail}`, LIMITS.title);
}

// "Page 2/5 • 12 tracks" with no leading/trailing separators.
function metaLine(parts) {
  return (parts || [])
    .filter((p) => p !== null && p !== undefined && String(p).trim() !== '')
    .map((p) => String(p).trim())
    .join(SEPARATORS.meta);
}

function footerText(branding = BRANDING) {
  return String(branding || BRANDING).trim();
}

module.exports = {
  NOCTURNE,
  RADIUS,
  TYPE_SCALE,
  SPACE,
  hexToInt,
  COLORS,
  CONTAINER_NEUTRAL,
  VARIANT_COLORS,
  LIMITS,
  COPY,
  STATUS_MARKS,
  SEPARATORS,
  BRANDING,
  SHOUT_ALLOWLIST,
  clamp,
  colorFor,
  stripDecorativeEmoji,
  deShout,
  toLowerTitle,
  normalizeTitle,
  normalizeBody,
  titleWith,
  metaLine,
  footerText,
};
