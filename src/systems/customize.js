'use strict';

// One place for everything the bot says and shows, so an admin can change it
// from a slash command instead of editing config.json or the code.
//
// Resolution order for a text:
//   1. the server's own override        (settings.customization.guilds.<id>.texts.<area>.<key>)
//   2. the variant for the chosen language (en / ar), when language is not 'auto'
//   3. the built-in text the bot shipped with ('auto': nothing changes)
//
// Emoji resolution order for a key (e.g. "coins", "shopRoles"):
//   1. the server's own emoji for that key
//   2. the bot's configured emoji id from config.json -> emojis.<key>
//   3. empty string (never a raw id in user-facing text)

const { resolveEmojiText, parseEmojiInput } = require('../utils/emoji');
const { configureEmbedStyle, VARIANTS } = require('../utils/embedStyle');

const LANGUAGES = ['auto', 'en', 'ar'];

// Tokens a text may carry. Each key lists the ones that make sense for it; an
// unknown token is refused at set time so a typo cannot ship as broken text.
const TOKENS = {
  user: 'the member (mention)',
  user_name: "the member's display name",
  server: 'the server name',
  channel: 'a channel mention',
  rules: 'the rules channel mention',
  chat: 'the chat channel mention',
  level: 'the level number',
  role: 'a role mention',
  price: 'a price in coins',
  balance: 'a coin balance',
  count: 'a count (warnings, members, ...)',
  reason: 'the moderation reason',
  duration: 'a formatted duration',
  seconds: 'a number of seconds',
  emoji: 'the emoji chosen for this feature',
  page: 'the page number',
  total: 'the number of pages',
};

const AREAS = [
  { key: 'welcome', en: 'Welcome', ar: 'الترحيب' },
  { key: 'tickets', en: 'Tickets', ar: 'التذاكر' },
  { key: 'levels', en: 'Levels', ar: 'اللفلات' },
  { key: 'shop', en: 'Shop', ar: 'المتجر' },
  { key: 'music', en: 'Music', ar: 'الموسيقى' },
  { key: 'moderation', en: 'Moderation', ar: 'الإشراف' },
];

const MAX_PANEL = 256;
const MAX_TEXT = 1000;

// id, area, builtin (what the bot ships today), en, ar, tokens, max.
// `builtin` is the exact text the code used before customisation existed, so a
// server that never touches a key sees no change at all.
const KEYS = [
  // ---- welcome -----------------------------------------------------------
  {
    id: 'welcome.message',
    area: 'welcome',
    builtin: 'Welcome {user} {emoji}',
    en: 'Welcome {user} {emoji}',
    ar: 'أهلاً {user} {emoji}',
    tokens: ['user', 'server', 'emoji'],
    max: 200,
  },
  {
    id: 'welcome.returning',
    area: 'welcome',
    builtin: 'Welcome back {user} {emoji}',
    en: 'Welcome back {user} {emoji}',
    ar: 'نورت تاني {user} {emoji}',
    tokens: ['user', 'server', 'emoji'],
    max: 200,
  },
  {
    id: 'welcome.heading',
    area: 'welcome',
    builtin: '## Welcome!',
    en: '## Welcome!',
    ar: '## أهلاً!',
    tokens: ['user', 'server'],
    max: 200,
  },
  {
    id: 'welcome.greeting',
    area: 'welcome',
    builtin: '## Welcome {user} to GLORY!',
    en: '## Welcome {user} to {server}!',
    ar: '## أهلاً {user} في {server}!',
    tokens: ['user', 'server'],
    max: 200,
  },
  {
    id: 'welcome.rulesLine',
    area: 'welcome',
    builtin: '### pls read the {rules}',
    en: '### pls read the {rules}',
    ar: '### اقرا القوانين {rules}',
    tokens: ['rules'],
    max: 200,
  },
  {
    id: 'welcome.chatLine',
    area: 'welcome',
    builtin: '### talk with ppl here {chat}',
    en: '### talk with ppl here {chat}',
    ar: '### اتكلم مع الناس هنا {chat}',
    tokens: ['chat'],
    max: 200,
  },
  {
    id: 'welcome.signature',
    area: 'welcome',
    builtin: 'Welcome {user}',
    en: 'Welcome {user}',
    ar: 'أهلاً {user}',
    tokens: ['user', 'server'],
    max: 200,
  },
  {
    id: 'welcome.roleButton',
    area: 'welcome',
    builtin: 'Take your role',
    en: 'Take your role',
    ar: 'خد رولك',
    tokens: [],
    max: 80,
  },
  {
    id: 'welcome.rulesButton',
    area: 'welcome',
    builtin: 'Read rules',
    en: 'Read rules',
    ar: 'اقرا القوانين',
    tokens: [],
    max: 80,
  },
  {
    id: 'welcome.chatButton',
    area: 'welcome',
    builtin: 'Talk with ppl',
    en: 'Talk with ppl',
    ar: 'اتكلم مع الناس',
    tokens: [],
    max: 80,
  },

  // ---- tickets -----------------------------------------------------------
  {
    id: 'tickets.panelTitle',
    area: 'tickets',
    builtin: 'Tickets',
    en: 'Tickets',
    ar: 'التذاكر',
    tokens: ['server'],
    max: MAX_PANEL,
  },
  {
    id: 'tickets.panelText',
    area: 'tickets',
    builtin: 'اضغط من المنيو تحت لفتح تذكرة Support.',
    en: 'Pick a type from the menu below to open a ticket.',
    ar: 'اضغط من المنيو تحت لفتح تذكرة.',
    tokens: ['server', 'count'],
    max: MAX_TEXT,
  },
  {
    id: 'tickets.placeholder',
    area: 'tickets',
    builtin: 'Select a ticket type',
    en: 'Select a ticket type',
    ar: 'اختار نوع التذكرة',
    tokens: [],
    max: 150,
  },
  {
    id: 'tickets.label.support',
    area: 'tickets',
    builtin: 'Support',
    en: 'Support',
    ar: 'مساعده',
    tokens: [],
    max: 100,
  },
  {
    id: 'tickets.label.staff',
    area: 'tickets',
    builtin: 'Staff',
    en: 'Staff',
    ar: 'تقديم الاداره',
    tokens: [],
    max: 100,
  },
  {
    id: 'tickets.label.female_verification',
    area: 'tickets',
    builtin: 'Female Verification',
    en: 'Female Verification',
    ar: 'توثيق بنات',
    tokens: [],
    max: 100,
  },
  {
    id: 'tickets.label.buy_bot',
    area: 'tickets',
    builtin: 'Buy Bot',
    en: 'Buy Bot',
    ar: 'شراء بوت',
    tokens: [],
    max: 100,
  },
  {
    id: 'tickets.label.partner',
    area: 'tickets',
    builtin: 'Partner',
    en: 'Partner',
    ar: 'بارتنر',
    tokens: [],
    max: 100,
  },
  {
    id: 'tickets.created',
    area: 'tickets',
    builtin: 'Your ticket has been created: {channel}',
    en: 'Your ticket has been created: {channel}',
    ar: 'تذكرتك اتعملت: {channel}',
    tokens: ['channel', 'user', 'server'],
    max: MAX_TEXT,
  },
  {
    id: 'tickets.closed',
    area: 'tickets',
    builtin: 'Ticket closed by {user}.',
    en: 'Ticket closed by {user}.',
    ar: 'التذكرة اتقفلت بواسطة {user}.',
    tokens: ['user', 'server'],
    max: MAX_TEXT,
  },
  {
    id: 'tickets.closedDelete',
    area: 'tickets',
    builtin: 'This channel will be deleted in {seconds} seconds.',
    en: 'This channel will be deleted in {seconds} seconds.',
    ar: 'الروم هتتمسح بعد {seconds} ثانية.',
    tokens: ['seconds'],
    max: MAX_TEXT,
  },

  // ---- levels ------------------------------------------------------------
  {
    id: 'levels.heading',
    area: 'levels',
    builtin: 'Level up, {user_name}!',
    en: 'Level up, {user_name}!',
    ar: 'لفل أب يا {user_name}!',
    tokens: ['user', 'user_name', 'server'],
    max: 200,
  },
  {
    id: 'levels.subtitle',
    area: 'levels',
    builtin: '{user} reached level **{level}**',
    en: '{user} reached level **{level}**',
    ar: '{user} وصل للفل **{level}**',
    tokens: ['user', 'user_name', 'level', 'server'],
    max: 300,
  },
  {
    id: 'levels.embedTitle',
    area: 'levels',
    builtin: 'Level up',
    en: 'Level up',
    ar: 'لفل أب',
    tokens: ['level', 'user'],
    max: MAX_PANEL,
  },
  {
    id: 'levels.photoPrompt',
    area: 'levels',
    builtin: 'Add *photo*',
    en: 'Add *photo*',
    ar: 'ضيف *صورة*',
    tokens: ['user', 'level'],
    max: 200,
  },

  // ---- shop --------------------------------------------------------------
  {
    id: 'shop.panelTitle',
    area: 'shop',
    builtin: 'Shop',
    en: 'Shop',
    ar: 'المتجر',
    tokens: ['server'],
    max: MAX_PANEL,
  },
  {
    id: 'shop.button',
    area: 'shop',
    builtin: 'Shop',
    en: 'Shop',
    ar: 'المتجر',
    tokens: [],
    max: 80,
  },
  {
    id: 'shop.bought',
    area: 'shop',
    builtin: 'Purchased {role} for **{price}**.',
    en: 'Purchased {role} for **{price}**.',
    ar: 'اشتريت {role} بـ **{price}**.',
    tokens: ['role', 'price', 'balance', 'user'],
    max: MAX_TEXT,
  },

  // ---- music -------------------------------------------------------------
  {
    id: 'music.panelTitle',
    area: 'music',
    builtin: 'Music Panel',
    en: 'Music Panel',
    ar: 'لوحة الموسيقى',
    tokens: ['server'],
    max: MAX_PANEL,
  },
  {
    id: 'music.panelFooter',
    area: 'music',
    builtin: 'Glory',
    en: 'Glory',
    ar: 'Glory',
    tokens: ['server'],
    max: MAX_PANEL,
  },

  // ---- moderation --------------------------------------------------------
  {
    id: 'moderation.warnTitle',
    area: 'moderation',
    builtin: 'Warning',
    en: 'Warning',
    ar: 'تحذير',
    tokens: [],
    max: MAX_PANEL,
  },
  {
    id: 'moderation.warnText',
    area: 'moderation',
    builtin: 'You received a warning in **{server}**.\n**Reason:** {reason}\n**Your warnings:** {count}',
    en: 'You received a warning in **{server}**.\n**Reason:** {reason}\n**Your warnings:** {count}',
    ar: 'خدت تحذير في **{server}**.\n**السبب:** {reason}\n**عدد تحذيراتك:** {count}',
    tokens: ['server', 'reason', 'count', 'user'],
    max: MAX_TEXT,
  },
  {
    id: 'moderation.kickTitle',
    area: 'moderation',
    builtin: 'Kick',
    en: 'Kick',
    ar: 'كيك',
    tokens: [],
    max: MAX_PANEL,
  },
  {
    id: 'moderation.kickText',
    area: 'moderation',
    builtin: 'You received a kick in **{server}**.\n**Reason:** {reason}',
    en: 'You received a kick in **{server}**.\n**Reason:** {reason}',
    ar: 'اتكيكت من **{server}**.\n**السبب:** {reason}',
    tokens: ['server', 'reason', 'user'],
    max: MAX_TEXT,
  },
  {
    id: 'moderation.timeoutTitle',
    area: 'moderation',
    builtin: 'Timeout',
    en: 'Timeout',
    ar: 'تايم أوت',
    tokens: [],
    max: MAX_PANEL,
  },
  {
    id: 'moderation.timeoutText',
    area: 'moderation',
    builtin:
      'You received a timeout in **{server}**.\n**Reason:** {reason}\n**Duration:** {duration}\n**Times timed out:** {count}',
    en: 'You received a timeout in **{server}**.\n**Reason:** {reason}\n**Duration:** {duration}\n**Times timed out:** {count}',
    ar: 'خدت تايم أوت في **{server}**.\n**السبب:** {reason}\n**المدة:** {duration}\n**عدد مرات التايم أوت:** {count}',
    tokens: ['server', 'reason', 'duration', 'count', 'user'],
    max: MAX_TEXT,
  },
  {
    id: 'moderation.banTitle',
    area: 'moderation',
    builtin: 'Ban',
    en: 'Ban',
    ar: 'بان',
    tokens: [],
    max: MAX_PANEL,
  },
  {
    id: 'moderation.banText',
    area: 'moderation',
    builtin: 'You received a ban in **{server}**.\n**Reason:** {reason}',
    en: 'You received a ban in **{server}**.\n**Reason:** {reason}',
    ar: 'اتعمل لك بان من **{server}**.\n**السبب:** {reason}',
    tokens: ['server', 'reason', 'duration', 'user'],
    max: MAX_TEXT,
  },
];

const BY_ID = new Map(KEYS.map((k) => [k.id, k]));

function isArea(area) {
  return AREAS.some((a) => a.key === area);
}

function areaLabel(area, lang = 'en') {
  const found = AREAS.find((a) => a.key === area);
  if (!found) return String(area || '');
  return lang === 'ar' ? found.ar : found.en;
}

function key(id) {
  return BY_ID.get(String(id || '')) || null;
}

function keysOf(area = null) {
  return area ? KEYS.filter((k) => k.area === area) : [...KEYS];
}

// {token} names used by a text, in order of appearance.
function tokensIn(text) {
  const out = [];
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

// Replaces every known {token} with its value. A token with no value is left
// as-is, so a mistake is visible instead of silently disappearing.
function fillTokens(text, vars = {}) {
  return String(text ?? '').replace(/\{([a-zA-Z0-9_]+)\}/g, (whole, name) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) return whole;
    const value = vars[name];
    return value == null ? '' : String(value);
  });
}

const isCustomEmoji = (value) => /^<a?:\w+:\d+>$/.test(String(value || ''));

class Customize {
  constructor(app) {
    this.app = app;
  }

  get store() {
    return this.app.store;
  }

  // The bot runs for one server, but every override is stored under a guild id
  // so the same database can serve more than one server without mixing names.
  gid(guildId) {
    return String(guildId || this.app.guildId || 'global');
  }

  base(guildId) {
    return `settings.customization.guilds.${this.gid(guildId)}`;
  }

  language(guildId) {
    const value = this.store.getPath(`${this.base(guildId)}.language`, 'auto');
    return LANGUAGES.includes(value) ? value : 'auto';
  }

  setLanguage(guildId, language) {
    const value = String(language || '').toLowerCase();
    if (!LANGUAGES.includes(value)) return { ok: false, error: `language must be one of: ${LANGUAGES.join(', ')}` };
    this.store.setPath(`${this.base(guildId)}.language`, value);
    return { ok: true, language: value };
  }

  // Effective text for one key: override -> language variant -> built-in.
  get(guildId, id) {
    const def = key(id);
    if (!def) return '';
    const override = this.store.getPath(`${this.base(guildId)}.texts.${def.area}.${def.id.slice(def.area.length + 1)}`);
    if (typeof override === 'string' && override.length) return override;
    const lang = this.language(guildId);
    if (lang === 'ar') return def.ar;
    if (lang === 'en') return def.en;
    return def.builtin;
  }

  isOverridden(guildId, id) {
    const def = key(id);
    if (!def) return false;
    const stored = this.store.getPath(`${this.base(guildId)}.texts.${def.area}.${def.id.slice(def.area.length + 1)}`);
    return typeof stored === 'string' && stored.length > 0;
  }

  render(guildId, id, vars = {}) {
    return fillTokens(this.get(guildId, id), vars);
  }

  // Validates and stores one text. Refuses empty values (use reset) and
  // tokens the key does not carry, so a typo cannot ship as broken text.
  set(guildId, id, raw) {
    const def = key(id);
    if (!def) return { ok: false, error: `unknown text "${id}"` };
    const value = String(raw ?? '')
      .replace(/\r\n?/g, '\n')
      .trim();
    if (!value) return { ok: false, error: 'empty text: use reset to go back to the default' };
    if (value.length > def.max) return { ok: false, error: `too long: ${value.length}/${def.max} characters` };
    const unknown = tokensIn(value).filter((t) => !def.tokens.includes(t));
    if (unknown.length) {
      return {
        ok: false,
        error: `unknown token(s): ${unknown.map((t) => `{${t}}`).join(', ')}. This text accepts: ${
          def.tokens.length ? def.tokens.map((t) => `{${t}}`).join(', ') : 'no tokens'
        }`,
      };
    }
    const field = def.id.slice(def.area.length + 1);
    this.store.setPath(`${this.base(guildId)}.texts.${def.area}.${field}`, value);
    return { ok: true, value };
  }

  // Resets one key, one area, or everything. Returns how many keys changed.
  reset(guildId, { id = null, area = null } = {}) {
    if (id) {
      const def = key(id);
      if (!def) return { ok: false, error: `unknown text "${id}"` };
      const removed = this.store.deletePath(
        `${this.base(guildId)}.texts.${def.area}.${def.id.slice(def.area.length + 1)}`,
      );
      return { ok: true, removed: removed ? 1 : 0 };
    }
    const targets = area ? keysOf(area) : KEYS;
    if (area && !isArea(area)) return { ok: false, error: `unknown area "${area}"` };
    let removed = 0;
    for (const def of targets) {
      const path = `${this.base(guildId)}.texts.${def.area}.${def.id.slice(def.area.length + 1)}`;
      if (this.store.deletePath(path)) removed += 1;
    }
    return { ok: true, removed };
  }

  // Every override on this server, as [{id, value}].
  overrides(guildId) {
    return KEYS.filter((def) => this.isOverridden(guildId, def.id)).map((def) => ({
      id: def.id,
      value: this.get(guildId, def.id),
    }));
  }

  // ---- emojis ------------------------------------------------------------
  // Keys the bot already uses from config.json -> emojis, plus the embed
  // variants, so an admin can swap any of them for one of the server's own.
  emojiKeys() {
    const configured = Object.keys(this.app.config?.emojis || {});
    return [...new Set([...configured, ...VARIANTS])].sort();
  }

  storedEmoji(guildId, emojiKey) {
    const value = this.store.getPath(`${this.base(guildId)}.emojis.${emojiKey}`);
    return typeof value === 'string' && value ? value : null;
  }

  // Resolves one emoji key to something safe to put in a message: the server's
  // own emoji when set, else the bot's configured emoji, else ''.
  async emoji(guildId, emojiKey, guild = null) {
    const stored = this.storedEmoji(guildId, emojiKey);
    if (stored) {
      if (!isCustomEmoji(stored)) return stored; // unicode
      const id = stored.slice(stored.lastIndexOf(':') + 1, -1);
      const g = guild || this.app.client?.guilds?.cache?.get(this.gid(guildId)) || null;
      const known = g?.emojis?.cache?.get?.(id);
      if (known) return `<${known.animated ? 'a' : ''}:${known.name}:${known.id}>`;
      // Deleted from the server since it was set: fall back to the bot's own.
      const fallback = this.app.config?.emojis?.[emojiKey];
      return fallback ? resolveEmojiText(this.app.client, fallback, g) : '';
    }
    const configured = this.app.config?.emojis?.[emojiKey];
    if (!configured) return '';
    const g = guild || this.app.client?.guilds?.cache?.get(this.gid(guildId)) || null;
    return resolveEmojiText(this.app.client, configured, g);
  }

  // Accepts a server emoji (mention or id) or a unicode emoji. Stores the
  // canonical form so a renamed emoji still renders by id.
  async setEmoji(guildId, emojiKey, raw, guild = null) {
    if (!this.emojiKeys().includes(String(emojiKey))) {
      return { ok: false, error: `unknown emoji key "${emojiKey}"` };
    }
    const parsed = parseEmojiInput(raw);
    if (!parsed) return { ok: false, error: 'send a server emoji or a single unicode emoji' };
    if (parsed.type === 'unicode') {
      this.store.setPath(`${this.base(guildId)}.emojis.${emojiKey}`, parsed.value);
      return { ok: true, value: parsed.value };
    }
    const g = guild || this.app.client?.guilds?.cache?.get(this.gid(guildId)) || null;
    const id = parsed.id;
    let emoji = g?.emojis?.cache?.get?.(id) || null;
    if (!emoji && g?.emojis?.fetch) {
      emoji = await g.emojis.fetch(id).catch(() => null);
    }
    if (!emoji) return { ok: false, error: 'that emoji is not in this server' };
    const value = `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`;
    this.store.setPath(`${this.base(guildId)}.emojis.${emojiKey}`, value);
    return { ok: true, value };
  }

  resetEmoji(guildId, emojiKey = null) {
    if (emojiKey)
      return { ok: true, removed: this.store.deletePath(`${this.base(guildId)}.emojis.${emojiKey}`) ? 1 : 0 };
    let removed = 0;
    for (const k of this.emojiKeys()) {
      if (this.store.deletePath(`${this.base(guildId)}.emojis.${k}`)) removed += 1;
    }
    return { ok: true, removed };
  }

  // Embed variant emojis (info/success/error/...) come from the shared theme;
  // rebuilding it here makes an override apply to every card already built by
  // the variant builders without restarting.
  applyTheme() {
    const config = this.app.config || {};
    const base = config.embedStyle || {};
    const emojis = { ...(base.emojis || {}) };
    for (const variant of VARIANTS) {
      const stored = this.storedEmoji(null, variant);
      if (stored) emojis[variant] = stored;
    }
    configureEmbedStyle({ ...config, embedStyle: { ...base, emojis } });
  }
}

module.exports = {
  Customize,
  KEYS,
  AREAS,
  LANGUAGES,
  TOKENS,
  key,
  keysOf,
  isArea,
  areaLabel,
  tokensIn,
  fillTokens,
};
