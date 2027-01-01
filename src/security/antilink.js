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
//
// Order matters, and it is explicit in decide():
//   1. ticket room      -> allow everything (links in a ticket are the point)
//   2. GIF              -> allow (Tenor/Giphy, media hosts, .gif files)
//   3. server invite    -> block, for everybody, staff and exempt roles included
//   4. exempt role      -> allow (the general link/domain rules only)
//   5. normal rules     -> scam / adult / custom domains
// Each layer has its own toggle where a toggle makes sense.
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
  allowGifs: true, // layer 2
  allowTickets: true, // layer 1
  exemptRoleIds: [], // layer 4: roles that may post links normally
});

// GIF links are never a violation: Discord's own picker (Tenor/Giphy), the
// media hosts, and any URL whose path ends in .gif.
const GIF_HOSTS = Object.freeze([
  'tenor.com',
  'tenor.co',
  'giphy.com',
  'gph.is',
  'media.tenor.com',
  'media.giphy.com',
  'c.tenor.com',
]);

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
  for (const key of ['extraDomains', 'allowDomains', 'exemptChannelIds', 'exemptRoleIds']) {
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
function classify(link, config, { invites = true } = {}) {
  const host = hostOf(link);
  if (!host) return null;
  if (isAllowlisted(host, config)) return null;
  const path = pathOf(link);

  if (config.extraDomains.some((d) => host === d || host.endsWith(`.${d}`))) {
    return { kind: 'custom', host, url: link };
  }
  if (invites && config.blockInvites) {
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

// ----- the precedence layers -----

/** A Tenor/Giphy link, a media host, or any .gif file. */
function isGifLink(link) {
  const host = hostOf(link);
  if (!host) return false;
  if (GIF_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true;
  const path = pathOf(link);
  return path.endsWith('.gif') || path.endsWith('.gifv');
}

/** A Discord server invite in any of the forms people paste. */
function isInviteLink(link) {
  const host = hostOf(link);
  if (!host) return false;
  const path = pathOf(link);
  if (host === 'discord.com' || host === 'discordapp.com') return path.startsWith('/invite');
  return INVITE_HOSTS.includes(host);
}

/** Ticket rooms: an open ticket record, the ticket category, or an exempt room. */
function isTicketChannel(app, channel, channelId, config) {
  const id = String(channelId || channel?.id || '');
  if (!id) return false;
  if (config.exemptChannelIds.includes(id)) return true;
  if (!config.allowTickets) return false;
  try {
    if (app.tickets?.get?.(id)) return true;
  } catch (_) {
    /* tickets system not loaded */
  }
  const parent = channel?.parentId;
  const category = app.config?.channels?.ticketCategory;
  if (parent && category && String(parent) === String(category)) return true;
  return false;
}

function hasExemptRole(member, config) {
  if (!member || !config.exemptRoleIds.length) return false;
  const roles = member.roles?.cache;
  if (!roles || typeof roles.keys !== 'function') return false;
  for (const id of roles.keys()) {
    if (config.exemptRoleIds.includes(String(id))) return true;
  }
  return false;
}

/**
 * The ordered decision for one message. Pure apart from reading app.tickets.
 * @returns {{ action: 'allow'|'block', layer: string, hits: object[] }}
 */
function decide(app, message, config = cfg(app)) {
  const allow = (layer) => ({ action: 'allow', layer, hits: [] });
  if (!config.enabled) return allow('disabled');
  const channelId = String(message?.channelId || message?.channel?.id || '');
  if (isTicketChannel(app, message?.channel, channelId, config)) return allow('ticket');
  if (config.exemptChannelIds.includes(channelId)) return allow('channel');

  const links = extractLinks(message?.content);
  if (!links.length) return allow('none');

  // With the GIF layer off, a .gif URL is just a link and the rules see it.
  const gifs = config.allowGifs ? links.filter(isGifLink) : [];
  const rest = links.filter((l) => !gifs.includes(l));
  if (gifs.length && !rest.length) return allow('gif');

  // Layer 3 runs before every exemption: an invite is blocked for everybody.
  if (config.blockInvites) {
    const invites = rest.filter(isInviteLink);
    if (invites.length) {
      return {
        action: 'block',
        layer: 'invite',
        hits: invites.map((url) => ({ kind: 'invite', host: hostOf(url), url })),
      };
    }
  }

  // Layer 4: exempt roles (and the shared trust list) skip the domain rules.
  if (message?.member && (hasExemptRole(message.member, config) || isTrusted(app, message.member))) {
    return allow('exempt');
  }

  const hits = rest.map((link) => classify(link, config, { invites: false })).filter(Boolean);
  if (hits.length) return { action: 'block', layer: 'rules', hits };
  return allow('none');
}

const KIND_LABEL = Object.freeze({
  invite: 'Server invite',
  scam: 'Scam/phishing link',
  adult: 'Adult link',
  custom: 'Blocked link',
});

// ----- message handling -----

/**
 * @returns {Promise<boolean>} true when the message was consumed
 */
async function handleMessage(app, message) {
  const config = cfg(app);
  if (!config.enabled) return false;
  if (!message?.guild || !message.author || message.author.bot) return false;

  const decision = decide(app, message, config);
  if (decision.action !== 'block') return false;
  const hits = decision.hits;

  try {
    await message.delete();
  } catch (err) {
    warn('security', `could not delete a blocked link message ${message.id}`, err);
  }

  let action = 'Message deleted';
  if (config.action === 'timeout' && message.member) {
    try {
      await message.member.timeout(config.timeoutMinutes * 60 * 1000, `Anti-link: ${hits[0].kind}`);
      action = `Timeout ${config.timeoutMinutes} minutes`;
    } catch (err) {
      warn('security', `could not timeout ${message.author.id} for a blocked link`, err);
      action = 'Timeout failed (permissions or role order)';
    }
  } else if (config.action === 'warn' && message.member) {
    const { total } = mod.addWarning(
      app,
      message.guild.id,
      message.author.id,
      app.client.user?.id || 'system',
      `Anti-link: ${hits[0].kind} (${hits[0].host})`,
    );
    action = `Warning ${total}`;
  }

  await securityEvent(app, {
    title: 'anti-link blocked',
    lines: [
      { name: 'Member', value: `<@${message.author.id}> (${message.author.id})` },
      { name: 'Room', value: `<#${message.channelId}>` },
      { name: 'Kind', value: hits.map((h) => KIND_LABEL[h.kind] || h.kind).join(' • ') },
      { name: 'Rule', value: decision.layer === 'invite' ? 'Server invite (blocked for everyone)' : 'Link rules' },
      { name: 'Link', value: hits.map((h) => h.host).join(' • ') },
      { name: 'Action', value: action },
    ],
    color: COLORS.error,
  });

  try {
    await message.channel.send({
      embeds: [
        require('./cards').securityCard({
          title: 'Blocked link',
          lines: [`<@${message.author.id}> that link is not allowed here: ${KIND_LABEL[hits[0].kind] || hits[0].kind}.`],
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
  GIF_HOSTS,
  SCAM_PATTERNS,
  ADULT_HOSTS,
  cfg,
  setConfig,
  extractLinks,
  hostOf,
  classify,
  scan,
  isGifLink,
  isInviteLink,
  isTicketChannel,
  hasExemptRole,
  decide,
  handleMessage,
};
