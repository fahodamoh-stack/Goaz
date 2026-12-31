'use strict';

// Partner invite validation.
//
// A real invite is accepted when it carries a query string or trailing text
// after the code — people paste "https://discord.gg/abc123 promo" all the time.
// The host must be discord.gg. discord.com/invite/<code> is REJECTED on purpose
// (see REASONS.wrong_form): the owner's rule for this form is a discord.gg
// invite, so the member is told the accepted shape instead of being let
// through with a host the rule does not allow.
//
// https only: http:// links are refused, because a ticket that posts a
// plain-text invite should at least be the canonical one.

const INVITE_HOST = 'discord.gg';
const INVITE_CODE = /^[A-Za-z0-9-]{2,64}$/;

const REASONS = Object.freeze({
  empty: 'empty',
  not_a_url: 'not_a_url',
  insecure: 'insecure',
  wrong_host: 'wrong_host',
  wrong_form: 'wrong_form',
  bad_code: 'bad_code',
});

// Pulls the first URL-looking token out of the field so trailing text after the
// code is ignored, then keeps only the invite code. Returns
// { ok: true, code, url } with the normalized link, or { ok: false, reason }.
function parsePartnerInvite(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return { ok: false, reason: REASONS.empty };

  const match = text.match(/[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/i);
  if (!match) return { ok: false, reason: REASONS.not_a_url };

  // A trailing ")", ",", "." or ";" belongs to the sentence, not the link.
  const token = match[0].replace(/[),.;]+$/, '');
  let url;
  try {
    url = new URL(token);
  } catch (_) {
    return { ok: false, reason: REASONS.not_a_url };
  }

  const protocol = String(url.protocol || '').toLowerCase();
  const host = String(url.hostname || '')
    .toLowerCase()
    .replace(/^www\./, '');
  if (protocol !== 'https:') return { ok: false, reason: REASONS.insecure, host };

  if (host !== INVITE_HOST) {
    const discordCom = host === 'discord.com' || host === 'discordapp.com' || host.endsWith('.discord.com');
    return { ok: false, reason: discordCom ? REASONS.wrong_form : REASONS.wrong_host, host };
  }

  const code = (url.pathname.split('/').filter(Boolean)[0] || '').trim();
  if (!INVITE_CODE.test(code)) return { ok: false, reason: REASONS.bad_code, host };

  // Query strings are dropped from the stored link: the code is the invite.
  return { ok: true, code, host, url: `https://${INVITE_HOST}/${code}` };
}

module.exports = { parsePartnerInvite, REASONS, INVITE_HOST };
