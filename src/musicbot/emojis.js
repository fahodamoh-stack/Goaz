'use strict';

// Application emojis used by the music system. The IDs are the bot's own
// application emoji IDs; `name` is kept in sync with Discord so both embed
// text and button emoji payloads render correctly.
const EMOJIS = {
  // The names must match the application emoji names exactly; a mismatch
  // renders the literal ":musicStatus:" text in some clients.
  musicStatus: { name: '45625vinylrecord', id: '1579914578043863161', fallback: '🎵' },
  musicNotes: { name: '76145musicnotes', id: '1579914656670162965', fallback: '🎶' },
  srcYouTubeMusic: { name: 'srcYouTubeMusic', id: '1581576478204895294', fallback: '🎵' },
  srcYouTube: { name: 'srcYouTube', id: '1581576475319209984', fallback: '▶️' },
  srcSpotify: { name: 'srcSpotify', id: '1581576473104482374', fallback: '🟢' },
  srcSoundCloud: { name: 'srcSoundCloud', id: '1581576470856339497', fallback: '☁️' },
  srcAppleMusic: { name: 'srcAppleMusic', id: '1581576468469649428', fallback: '🍎' },
  spamAlert: { name: 'spamAlert', id: '1581576465940480021', fallback: '🚨' },
  shieldProtect: { name: 'shieldProtect', id: '1581576463113785354', fallback: '🛡️' },
  settingsGear: { name: 'settingsGear', id: '1581576460349472818', fallback: '⚙️' },
  pictureIcon: { name: 'pictureIcon', id: '1581576457774309428', fallback: '🖼️' },
  nowPlaying: { name: 'nowPlaying', id: '1581576455479889970', fallback: '🎶' },
  musicVolume: { name: 'musicVolume', id: '1581576452363653281', fallback: '🔊' },
  musicStop: { name: 'musicStop', id: '1581576449209667584', fallback: '⏹️' },
  musicSkip: { name: 'musicSkip', id: '1581576446340767804', fallback: '⏭️' },
  musicShuffle: { name: 'musicShuffle', id: '1581576444033761402', fallback: '🔀' },
  musicResume: { name: 'musicResume', id: '1581576441697542205', fallback: '▶️' },
  musicQueue: { name: 'musicQueue', id: '1581576439055126712', fallback: '📋' },
  musicPlaylist: { name: 'musicPlaylist', id: '1581576435842285669', fallback: '🎼' },
  musicPlay: { name: 'musicPlay', id: '1581576433078112337', fallback: '▶️' },
  musicPause: { name: 'musicPause', id: '1581576430335041667', fallback: '⏸️' },
  musicLyrics: { name: 'musicLyrics', id: '1581576427604676638', fallback: '📝' },
  musicLoop: { name: 'musicLoop', id: '1581576424819531846', fallback: '🔁' },
  musicFilters: { name: 'musicFilters', id: '1581576420671361044', fallback: '🎚️' },
  musicFavorite: { name: 'musicFavorite', id: '1581576418419146815', fallback: '❤️' },
  logVoice: { name: 'logVoice', id: '1581576416024076339', fallback: '🎙️' },
  logTicket: { name: 'logTicket', id: '1581576413318750218', fallback: '🎫' },
  logLeave: { name: 'logLeave', id: '1581576410890248292', fallback: '🚪' },
  logJoin: { name: 'logJoin', id: '1581576408088453261', fallback: '👋' },
  logEdit: { name: 'logEdit', id: '1581576405043388486', fallback: '✏️' },
  logDelete: { name: 'logDelete', id: '1581576401952186438', fallback: '🗑️' },
  logChannel: { name: 'logChannel', id: '1581576398919704697', fallback: '📺' },
  logBoost: { name: 'logBoost', id: '1581576396050792660', fallback: '💥' },
  linkBlocked: { name: 'linkBlocked', id: '1581576393572098108', fallback: '🔗' },
  heartFilled: { name: 'heartFilled', id: '1581576391080812594', fallback: '❤️' },
  filterVaporwave: { name: 'filterVaporwave', id: '1581576388857569330', fallback: '🌈' },
  filterReset: { name: 'filterReset', id: '1581576386454233118', fallback: '♻️' },
  filterNightcore: { name: 'filterNightcore', id: '1581576384097296384', fallback: '🌙' },
  filterEqualizer: { name: 'filterEqualizer', id: '1581576381723181108', fallback: '🎛️' },
  filterBass: { name: 'filterBass', id: '1581576379403603970', fallback: '🔊' },
  filter8d: { name: 'filter8d', id: '1581576375792439296', fallback: '🌀' },
  dashboardGear: { name: 'dashboardGear', id: '1581576370834772071', fallback: '⚙️' },
  2222222: { name: '2222222', id: '1581570035812671601', fallback: '2️⃣' },
  3333: { name: '3333', id: '1581570033669243023', fallback: '3️⃣' },
  '489875vimeo': { name: '489875vimeo', id: '1581569897492783104', fallback: '🎬' },
  '148804spotify': { name: '148804spotify', id: '1581569895215399064', fallback: '🟢' },
  '83897applemusic': { name: '83897applemusic', id: '1581569892832911400', fallback: '🍎' },
  '73925deezer': { name: '73925deezer', id: '1581569890802864222', fallback: '🎧' },
  '49622soundcloud': { name: '49622soundcloud', id: '1581569888915562516', fallback: '☁️' },
};

// key -> { ok, useFallback, runtime? }
const state = new Map();
for (const key of Object.keys(EMOJIS)) state.set(key, { ok: true, useFallback: false });

function resolved(key) {
  const def = EMOJIS[key];
  if (!def) return null;
  const st = state.get(key);
  return st && st.runtime ? st.runtime : def;
}

/** Full <:name:id> string for embed/message text. */
function e(key) {
  const use = resolved(key);
  if (!use) return '❔';
  const st = state.get(key);
  if (st && st.useFallback) return use.fallback || '❔';
  return `<${use.animated ? 'a' : ''}:${use.name}:${use.id}>`;
}

/** Emoji object for ButtonBuilder.setEmoji / select option emoji. */
function btn(key) {
  const use = resolved(key);
  if (!use) return undefined;
  const st = state.get(key);
  if (st && st.useFallback) return use.fallback;
  return { id: String(use.id), name: use.name, animated: Boolean(use.animated) };
}

/** Raw ID (for APIs that only need the snowflake). */
function raw(key) {
  const use = resolved(key);
  return use ? String(use.id) : null;
}

/** Best-effort check at startup: use unicode fallbacks if an emoji is gone. */
async function verifyApplicationEmojis(client) {
  try {
    const app = client?.application;
    if (!app) return { ok: false, verified: 0, total: Object.keys(EMOJIS).length };
    const all = await app.emojis.fetch();
    const byId = new Map(all.map((em) => [String(em.id), em]));
    const byName = new Map(all.map((em) => [String(em.name), em]));
    let verified = 0;
    const missing = [];
    for (const [key, def] of Object.entries(EMOJIS)) {
      const found = byId.get(String(def.id)) || byName.get(String(def.name));
      if (!found) {
        state.set(key, { ok: false, useFallback: true });
        missing.push(key);
        continue;
      }
      state.set(key, {
        ok: true,
        useFallback: false,
        runtime: { name: found.name, id: String(found.id), animated: Boolean(found.animated), fallback: def.fallback },
      });
      verified += 1;
    }
    return { ok: true, verified, total: Object.keys(EMOJIS).length, missing };
  } catch (_) {
    // A transient fetch failure must not hide all emojis.
    return { ok: false, verified: 0, total: Object.keys(EMOJIS).length };
  }
}

module.exports = { EMOJIS, e, btn, raw, verifyApplicationEmojis };
