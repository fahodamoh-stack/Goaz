'use strict';

const EMOJIS = {
  wolf: { name: 'wolf', id: '1582727924543660073', fallback: '🐺' },
  weapon_sword: { name: 'weapon_sword', id: '1582727921829814302', fallback: '🗡️' },
  weapon_staff: { name: 'weapon_staff', id: '1582727919694909501', fallback: '🪄' },
  weapon_shield: { name: 'weapon_shield', id: '1582727917408878652', fallback: '🛡️' },
  weapon_bow: { name: 'weapon_bow', id: '1582727914208890951', fallback: '🏹' },
  warning: { name: '687088kawaiicaution', id: '1579914731689345105', fallback: '⚠️' },
  vote: { name: 'vote', id: '1582727909444030496', fallback: '🗳️' },
  unicorn: { name: 'unicorn', id: '1582727906717736990', fallback: '🦄' },
  uncommon: { name: 'uncommon', id: '1582727903508959303', fallback: '🟢' },
  turtle: { name: 'turtle', id: '1582727900199911445', fallback: '🐢' },
  tiger: { name: 'tiger', id: '1582727897611763842', fallback: '🐯' },
  sun_lion: { name: 'sun_lion', id: '1582727894659104799', fallback: '🦁' },
  success: { name: 'success', id: '1582727891534356593', fallback: '✅' },
  snail: { name: 'snail', id: '1582727882881634445', fallback: '🐌' },
  slots: { name: 'slots', id: '1582727880025313391', fallback: '🎰' },
  slot_lemon: { name: 'slot_lemon', id: '1582727877621973143', fallback: '🍋' },
  slot_clover: { name: 'slot_clover', id: '1582727874761195691', fallback: '🍀' },
  slot_cherry: { name: 'slot_cherry', id: '1582727872320372897', fallback: '🍒' },
  slot_bell: { name: 'slot_bell', id: '1582727869979959338', fallback: '🔔' },
  shop: { name: 'shop', id: '1582727867559583874', fallback: '🏪' },
  ship: { name: 'ship', id: '1582727864556724286', fallback: '💞' },
  roll: { name: 'roll', id: '1582727862098858106', fallback: '🎲' },
  rare: { name: 'rare', id: '1582727848345735188', fallback: '🔵' },
  rainbow_unicorn: { name: 'rainbow_unicorn', id: '1582727845388623976', fallback: '🌈' },
  rabbit: { name: 'rabbit', id: '1582727841450299474', fallback: '🐰' },
  quest: { name: 'quest', id: '1582727838434328677', fallback: '📜' },
  pray: { name: 'pray', id: '1582727835762557000', fallback: '🙏' },
  pig: { name: 'pig', id: '1582727833128665241', fallback: '🐷' },
  phoenix_chick: { name: 'phoenix_chick', id: '1582727830280609872', fallback: '🔥' },
  penguin: { name: 'penguin', id: '1582727827541860463', fallback: '🐧' },
  panda: { name: 'panda', id: '1582727825197371452', fallback: '🐼' },
  page_prev: { name: 'page_prev', id: '1582727822403838124', fallback: '◀️' },
  page_next: { name: 'page_next', id: '1582727819648049306', fallback: '▶️' },
  owl: { name: 'owl', id: '1582727813117771839', fallback: '🦉' },
  octopus: { name: 'octopus', id: '1582727809904676874', fallback: '🐙' },
  mythical: { name: 'mythical', id: '1582727807224512572', fallback: '🔴' },
  mouse: { name: 'mouse', id: '1582727804427042866', fallback: '🐭' },
  mine: { name: 'mine', id: '1582727801251831808', fallback: '💣' },
  marry: { name: 'marry', id: '1582727798802358352', fallback: '💍' },
  lower: { name: 'lower', id: '1582727795656888380', fallback: '🔽' },
  lottery: { name: 'lottery', id: '1582727792804626472', fallback: '🎟️' },
  lootbox: { name: 'lootbox', id: '1582727790132731935', fallback: '🎁' },
  level: { name: 'level', id: '1582727787477733477', fallback: '⭐' },
  legendary: { name: 'legendary', id: '1582727785192095815', fallback: '🟡' },
  koala: { name: 'koala', id: '1582727782461345802', fallback: '🐨' },
  kitsune: { name: 'kitsune', id: '1582727778766426293', fallback: '🦊' },
  info: { name: 'info', id: '1582727775868162189', fallback: 'ℹ️' },
  ice_fox: { name: 'ice_fox', id: '1582727773703774299', fallback: '❄️' },
  hp: { name: 'hp', id: '1582727771044581387', fallback: '❤️' },
  higher: { name: 'higher', id: '1582727768578334851', fallback: '🔼' },
  hamster: { name: 'hamster', id: '1582727765973672026', fallback: '🐹' },
  griffin: { name: 'griffin', id: '1582727763062820874', fallback: '🦅' },
  golden_dragon: { name: 'golden_dragon', id: '1582727760063758496', fallback: '🐲' },
  gem_safe: { name: 'gem_safe', id: '1582727757010444358', fallback: '💎' },
  frog: { name: 'frog', id: '1582727753739018410', fallback: '🐸' },
  fox: { name: 'fox', id: '1582727750748209183', fallback: '🦊' },
  essence: { name: 'essence', id: '1582727747380318258', fallback: '💠' },
  error: { name: 'error', id: '1582727744457023498', fallback: '❌' },
  epic: { name: 'epic', id: '1582727741894164490', fallback: '🟣' },
  dog: { name: 'dog', id: '1582727739432239184', fallback: '🐶' },
  daily: { name: 'daily', id: '1582727736735047792', fallback: '📅' },
  curse: { name: 'curse', id: '1582727734608789634', fallback: '💀' },
  crate_legendary: { name: 'crate_legendary', id: '1582727732209651733', fallback: '📦' },
  crate: { name: 'crate', id: '1582727729399206041', fallback: '📦' },
  cowoncy: { name: 'cowoncy', id: '1582727726119395358', fallback: '🪙' },
  cosmic_whale: { name: 'cosmic_whale', id: '1582727723229642762', fallback: '🐋' },
  cooldown: { name: 'cooldown', id: '1582727720125730846', fallback: '⏳' },
  cookie: { name: 'cookie', id: '1582727717311221760', fallback: '🍪' },
  common: { name: 'common', id: '1582727714517819413', fallback: '⚪' },
  coins_pile: { name: 'coins_pile', id: '1582727712026525726', fallback: '💰' },
  coin_tails: { name: 'coin_tails', id: '1582727709312688249', fallback: '🪙' },
  coin_heads: { name: 'coin_heads', id: '1582727706338922627', fallback: '🪙' },
  chick: { name: 'chick', id: '1582727703881322496', fallback: '🐥' },
  checklist: { name: 'checklist', id: '1582727701410873415', fallback: '📋' },
  cat: { name: 'cat', id: '1582727699003215943', fallback: '🐱' },
  boss: { name: 'boss', id: '1582727695618416721', fallback: '👹' },
  blackjack: { name: 'blackjack', id: '1582727692741115934', fallback: '🃏' },
  bell: { name: 'bell', id: '1582727690019143730', fallback: '🔔' },
  battle: { name: 'battle', id: '1582727687040933909', fallback: '⚔️' },
  baby_dragon: { name: 'baby_dragon', id: '1582727684583325757', fallback: '🐉' },
  attack: { name: 'attack', id: '1582727681965818068', fallback: '⚡' },
  eightball: { name: '8ball', id: '1582727679902490634', fallback: '🎱' },
};

// Runtime state: if startup verification finds a missing app emoji, we use fallback.
// runtime[name/id override] is filled from actual application emojis on ready.
const state = new Map(); // key -> { ok: boolean, useFallback: boolean, note?: string, runtime?: {name,id,animated} }
for (const key of Object.keys(EMOJIS)) state.set(key, { ok: true, useFallback: false });

function e(key) {
  const def = EMOJIS[key];
  if (!def) {
    console.warn(`[emoji] unknown key "${key}"`);
    return '❔';
  }
  const st = state.get(key);
  if (st && st.useFallback) return def.fallback;
  const use = (st && st.runtime) ? st.runtime : def;
  const prefix = use.animated ? 'a' : '';
  return `<${prefix}:${use.name}:${use.id}>`;
}

function btn(key) {
  const def = EMOJIS[key];
  if (!def) {
    console.warn(`[emoji] unknown key "${key}"`);
    return '❔';
  }
  const st = state.get(key);
  if (st && st.useFallback) return def.fallback;
  const use = (st && st.runtime) ? st.runtime : def;
  return { id: String(use.id), name: use.name };
}

function raw(key) {
  const def = EMOJIS[key];
  return def ? def.id : null;
}

async function verifyApplicationEmojis(client) {
  const report = [];
  try {
    const app = client.application;
    if (!app) throw new Error('client.application not ready');
    const emojis = await app.emojis.fetch();
    const byId = new Map(emojis.map((em) => [String(em.id), em]));
    const byName = new Map(emojis.map((em) => [String(em.name), em]));

    for (const [key, def] of Object.entries(EMOJIS)) {
      // Prefer exact ID match, then name match from the actual application.
      const byIdMatch = byId.get(String(def.id));
      const byNameMatch = byName.get(String(def.name)) || byName.get(String(key));
      const found = byIdMatch || byNameMatch;

      if (!found) {
        state.set(key, { ok: false, useFallback: true, note: 'missing from application' });
        report.push({ key, ok: false, note: 'missing from application' });
        continue;
      }

      const runtime = { name: found.name, id: String(found.id), animated: Boolean(found.animated) };
      if (byIdMatch) {
        const note = found.name !== def.name ? `name differs (app=${found.name})` : null;
        state.set(key, { ok: true, useFallback: false, runtime, note });
        report.push({ key, ok: true, note: note || undefined });
      } else {
        // Matched by name but ID differs (emoji belongs to this app with a different ID) — use the real one.
        state.set(key, { ok: true, useFallback: false, runtime, note: `matched by name (id=${runtime.id})` });
        report.push({ key, ok: true, note: `matched by name (id=${runtime.id})` });
      }
    }
    const okCount = report.filter((r) => r.ok).length;
    const bad = report.filter((r) => !r.ok);
    console.log(`[777 emoji] verified ${okCount}/${report.length} application emojis`);
    if (bad.length) console.warn(`[777 emoji] missing: ${bad.map((b) => b.key).join(', ')}`);
    return { ok: true, report, okCount, total: report.length };
  } catch (err) {
    console.warn('[777 emoji] verification skipped:', err && err.message ? err.message : err);
    // Do not flip to fallbacks on transient fetch failure.
    return { ok: false, error: err && err.message ? err.message : String(err), report: [] };
  }
}

function getEmojiReport() {
  const report = [];
  for (const [key, def] of Object.entries(EMOJIS)) {
    const st = state.get(key) || { ok: true, useFallback: false };
    report.push({ key, name: def.name, id: def.id, ok: st.ok, useFallback: st.useFallback, note: st.note || null });
  }
  return report;
}

module.exports = { EMOJIS, e, btn, raw, verifyApplicationEmojis, getEmojiReport };
