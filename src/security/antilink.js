'use strict';

const { COLORS } = require('./cards');
const { securityEvent } = require('./log');
const { isTrusted } = require('./trust');
const { warn } = require('../utils/errors');
const mod = require('../moderation/moderation');

// Anti-link.
//
// The bad-word filter (src/systems/badwords.js) matches words only: it has no
// URL, invite or domain logic at all. This module is the link half of the same
// message-filter pipeline, and it reuses the same exemptions, the same shared
// trust list, the same warn escalation and the same log room.
//
// Three kinds are recognised: Discord invites, known scam/phishing hosts and
// adult hosts. Each can be switched off, extra domains can be blocked and a
// domain allow list keeps legitimate links working.
const CFG_KEY = 'security.antilink.config';

const DEFAULTS = Object.freeze({
  enabled: false,
  blockInvites: true,
  blockScam: true,
  blockAdult: true,
  action: 'delete', // 'delete' | 'warn' | 'timeout'
  timeoutMinutes: 10,
  extraDomains: [],
  allowDomains: [],
  exemptChannelIds: [],
});

const INVITE_HOSTS = Object.freeze([
  'discord.gg',
  'discord.com',
  'discordapp.com',
  'dsc.gg',
  'dis.gd',
  'discord.me',
  'discord.io',
  'inv.wtf',
]);

// Hosts and hostname fragments used by nitro/gift/steam/robux scams and by
// look-alike Discord domains. Matched against the hostname only.
const SCAM_PATTERNS = Object.freeze([
  'nitro',
  'freegift',
  'gift-nitro',
  'nitro-gift',
  'steamcommunlty',
  'stearncommunity',
  'steamcomunity',
  'dlscord',
  'discrod',
  'discorcl',
  'discorde-gift',
  'rbx-gift',
  'robux-gift',
  'free-robux',
  'claim-reward',
  'airdrop-claim',
  'verify-wallet',
  'crypto-gift',
]);

const ADULT_HOSTS = Object.freeze([
  'pornhub.com',
  'xvideos.com',
  'xnxx.com',
  'xhamster.com',
  'redtube.com',
  'youporn.com',
  'spankbang.com',
  'eporner.com',
  'chaturbate.com',
  'onlyfans.com',
  'brazzers.com',
  'livejasmin.com',
  'hqporner.com',
]);

function cfg(app) {
  const fromConfig = app.config?.security?.antilink;
  const stored = app.store?.getPath?.(CFG_KEY, null);
  const merged = {
    ...DEFAULTS,
    ...(fromConfig && typeof fromConfig === 'object' ? fromConfig : {}),
    ...(stored && typeof stored === 'object' ? stored : {}),
  };
  if (!['delete', 'warn', 'timeout'].includes(merged.action)) merged.action = 'delete';
  merged.timeoutMinutes = Math.max(1, Number(merged.timeoutMinutes) || DEFAULTS.timeoutMinutes);
  for (const key of ['extraDomains', 'allowDomains', 'exemptChannelIds']) {
    merged[key] = (Array.isArray(merged[key]) ? merged[key] : [])
      .map((d) => String(d).toLowerCase().trim())
      .filter(Boolean);
  }
  return merged;
}

function setConfig(app, patch = {}) {
  const current = app.store?.getPath?.(CFG_KEY, null) || {};
  app.store.setPath(CFG_KEY, { ...current, ...patch });
  return cfg(app);
}

// ----- detection -----

const LINK_RE = /(https?:\/\/[^\s<>"'`]+)|(www\.[^\s<>"'`]+)|((?:discord\.gg|dsc\.gg|dis\.gd)\/[A-Za-z0-9-]+)/gi;
// People paste bare domains too ("free nitro at x-gift.com"), so the second
// pass looks for a dotted host with a real TLD even without a scheme.
const BARE_DOMAIN_RE =
  /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|net|org|gg|gd|io|me|xyz|top|site|online|club|shop|app|dev|info|ru|tv|cc|wtf|link|store|live|fun|space|vip|cn|tr)(?:\/[^\s<>"'`]*)?/gi;

/** Every link in a message, in the forms people actually paste. */
function extractLinks(text) {
  const out = [];
  const source = String(text || '');
  LINK_RE.lastIndex = 0;
  let match = LINK_RE.exec(source);
  while (match) {
    out.push(match[0]);
    match = LINK_RE.exec(source);
  }
  BARE_DOMAIN_RE.lastIndex = 0;
  let bare = BARE_DOMAIN_RE.exec(source);
  while (bare) {
    const value = bare[0];
    if (!out.some((link) => link.includes(value))) out.push(value);
    bare = BARE_DOMAIN_RE.exec(source);
  }
  return out;
}

function hostOf(link) {
  const raw = String(link || '').trim();
  if (!raw) return '';
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    return new URL(withScheme).hostname.toLowerCase().replace(/^www\./, '');
  } catch (_) {
    return '';
  }
}

function pathOf(link) {
  const raw = String(link || '').trim();
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    return new URL(withScheme).pathname.toLowerCase();
  } catch (_) {
    return '';
  }
}

function isAllowlisted(host, config) {
  if (!host) return false;
  return config.allowDomains.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * Classify one link. Returns null when it is fine.
 * @returns {{ kind: 'invite'|'scam'|'adult'|'custom', host: string, url: string } | null}
 */
function classify(link, config) {
  const host = hostOf(link);
  if (!host) return null;
  if (isAllowlisted(host, config)) return null;
  const path = pathOf(link);

  if (config.extraDomains.some((d) => host === d || host.endsWith(`.${d}`))) {
    return { kind: 'custom', host, url: link };
  }
  if (config.blockInvites) {
    const inviteHost = INVITE_HOSTS.includes(host);
    const invitePath = (host === 'discord.com' || host === 'discordapp.com') && path.startsWith('/invite');
    if (inviteHost && host !== 'discord.com' && host !== 'discordapp.com') {
      return { kind: 'invite', host, url: link };
    }
    if (invitePath) return { kind: 'invite', host, url: link };
  }
  if (config.blockScam && SCAM_PATTERNS.some((pattern) => host.includes(pattern))) {
    return { kind: 'scam', host, url: link };
  }
  if (config.blockAdult && ADULT_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    return { kind: 'adult', host, url: link };
  }
  return null;
}

/**
 * All blocked links in a message body.
 * @returns {{ kind: string, host: string, url: string }[]}
 */
function scan(text, config) {
  const hits = [];
  for (const link of extractLinks(text)) {
    const hit = classify(link, config);
    if (hit && !hits.some((h) => h.host === hit.host && h.kind === hit.kind)) hits.push(hit);
  }
  return hits;
}

const KIND_LABEL = Object.freeze({
  invite: 'دعوة سيرفر',
  scam: 'رابط نصب/تصيّد',
  adult: 'رابط غير لائق',
  custom: 'رابط محظور',
});

// ----- message handling -----

/**
 * @returns {Promise<boolean>} true when the message was consumed
 */
async function handleMessage(app, message) {
  const config = cfg(app);
  if (!config.enabled) return false;
  if (!message?.guild || !message.author || message.author.bot) return false;
  if (config.exemptChannelIds.includes(String(message.channelId || ''))) return false;
  if (message.member && isTrusted(app, message.member)) return false;

  const hits = scan(message.content, config);
  if (!hits.length) return false;

  try {
    await message.delete();
  } catch (err) {
    warn('security', `could not delete a blocked link message ${message.id}`, err);
  }

  let action = 'تمسح الرسالة';
  if (config.action === 'timeout' && message.member) {
    try {
      await message.member.timeout(config.timeoutMinutes * 60 * 1000, `Anti-link: ${hits[0].kind}`);
      action = `تايم أوت ${config.timeoutMinutes} دقيقة`;
    } catch (err) {
      warn('security', `could not timeout ${message.author.id} for a blocked link`, err);
      action = 'تعذر التايم أوت (صلاحيات أو ترتيب رتب)';
    }
  } else if (config.action === 'warn' && message.member) {
    const { total } = mod.addWarning(
      app,
      message.guild.id,
      message.author.id,
      app.client.user?.id || 'system',
      `Anti-link: ${hits[0].kind} (${hits[0].host})`,
    );
    action = `تحذير رقم ${total}`;
  }

  await securityEvent(app, {
    title: 'anti-link blocked',
    lines: [
      { name: 'العضو', value: `<@${message.author.id}> (${message.author.id})` },
      { name: 'الروم', value: `<#${message.channelId}>` },
      { name: 'النوع', value: hits.map((h) => KIND_LABEL[h.kind] || h.kind).join(' • ') },
      { name: 'الرابط', value: hits.map((h) => h.host).join(' • ') },
      { name: 'الإجراء', value: action },
    ],
    color: COLORS.error,
  });

  try {
    await message.channel.send({
      embeds: [
        require('./cards').securityCard({
          title: 'رابط ممنوع',
          lines: [`<@${message.author.id}> الرابط ده ممنوع هنا — ${KIND_LABEL[hits[0].kind] || hits[0].kind}.`],
          color: COLORS.error,
        }),
      ],
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    warn('security', 'could not post the anti-link notice', err);
  }
  return true;
}

module.exports = {
  CFG_KEY,
  DEFAULTS,
  KIND_LABEL,
  INVITE_HOSTS,
  SCAM_PATTERNS,
  ADULT_HOSTS,
  cfg,
  setConfig,
  extractLinks,
  hostOf,
  classify,
  scan,
  handleMessage,
};
