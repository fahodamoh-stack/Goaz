'use strict';

// Number, label and caption formatting shared by every card and every text
// command, so a balance reads the same in the rank card, the wallet card, the
// leaderboard and plain messages.

const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function hasArabic(text) {
  return ARABIC_RE.test(String(text ?? ''));
}

function group(value) {
  const n = Math.round(Number(value) || 0);
  return n.toLocaleString('en-US');
}

function trimZeros(text) {
  return String(text)
    .replace(/\.0+$/, '')
    .replace(/(\.\d*?)0+$/, '$1');
}

// 1,284,900 -> "1.28M". Three digits of precision at most, never a fake
// trailing zero ("12.0K" reads as an estimate, "12K" reads as a fact).
function compact(value) {
  const v = Number(value) || 0;
  const abs = Math.abs(v);
  const units = [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ];
  for (const [size, suffix] of units) {
    if (abs >= size) {
      const scaled = v / size;
      const decimals = Math.abs(scaled) >= 100 ? 0 : Math.abs(scaled) >= 10 ? 1 : 2;
      return `${trimZeros(scaled.toFixed(decimals))}${suffix}`;
    }
  }
  return group(v);
}

// One place decides how a coin amount is written. `short` is for tight chips,
// `full` for anything with room to breathe.
function coinText(value) {
  const n = Math.max(0, Math.round(Number(value) || 0));
  return { full: group(n), short: compact(n), raw: n };
}

function percentText(pct) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  return `${Math.round(p)}%`;
}

function waitText(ms) {
  const total = Math.max(1, Math.ceil((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

// Labels are data, not decoration: every card reads them from here so a locale
// switch flips the whole surface at once. Tier names come from config
// (statusTiers) and are translated through `tierNames`.
const LABELS = {
  ar: {
    level: 'المستوى',
    levelShort: 'لفل',
    xp: 'الخبرة',
    coins: 'كوينز',
    rank: 'الترتيب',
    messages: 'رسائل',
    voice: 'صوت',
    toNext: 'للمستوى',
    max: 'أقصى مستوى',
    of: 'من',
    levelUp: 'مستوى جديد',
    rewards: 'مكافآت',
    balance: 'الرصيد',
    streak: 'أيام متتالية',
    shifts: 'شيفتات',
    items: 'أغراض',
    nextReward: 'مكافأة المستوى الجاي',
    leaderboard: 'أفضل اللاعبين',
    byXp: 'بالخبرة',
    byCoins: 'بالكوينز',
    page: 'صفحة',
    you: 'إنت',
    noData: 'مفيش داتا لسه',
  },
  en: {
    level: 'LEVEL',
    levelShort: 'LVL',
    xp: 'XP',
    coins: 'COINS',
    rank: 'RANK',
    messages: 'MESSAGES',
    voice: 'VOICE',
    toNext: 'to level',
    max: 'MAX LEVEL',
    of: 'of',
    levelUp: 'LEVEL UP',
    rewards: 'REWARDS',
    balance: 'BALANCE',
    streak: 'DAY STREAK',
    shifts: 'SHIFTS',
    items: 'ITEMS',
    nextReward: 'NEXT LEVEL REWARD',
    leaderboard: 'LEADERBOARD',
    byXp: 'BY XP',
    byCoins: 'BY COINS',
    page: 'page',
    you: 'you',
    noData: 'no data yet',
  },
};

const TIER_NAMES = {
  ar: { Yellow: 'أصفر', Green: 'أخضر', Blue: 'أزرق', Purple: 'بنفسجي' },
  en: { Yellow: 'Yellow', Green: 'Green', Blue: 'Blue', Purple: 'Purple' },
};

function localeOf(config) {
  const raw = config?.rankCard?.locale || config?.locale || 'en';
  return raw === 'en' ? 'en' : 'ar';
}

function labelsFor(locale) {
  return LABELS[locale === 'en' ? 'en' : 'ar'];
}

function tierName(name, locale) {
  const map = TIER_NAMES[locale === 'en' ? 'en' : 'ar'];
  return map[name] || String(name || '');
}

module.exports = {
  ARABIC_RE,
  hasArabic,
  group,
  compact,
  trimZeros,
  coinText,
  percentText,
  waitText,
  labelsFor,
  localeOf,
  tierName,
};
