'use strict';

// The site's account and pricing surface. Everything here is self-contained:
// web/server.js only hands over the request and a few helpers, so the accounts
// work and the settings dashboard can be changed side by side.
//
//   GET  /pricing            Free, Pro ($5/month) and the $45 one-time bot
//   GET  /join               customer sign-in (Discord OAuth, separate from the owner's)
//   GET  /join/callback      creates or refreshes the account, then /account
//   GET  /account            the customer's account: plan, what they can edit, licence box
//   GET  /api/account        the same as JSON
//   POST /api/account/licence   activate a licence key on the account

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Accounts, PLANS, ONE_TIME, BRAND_MARK, sectionFeature } = require('./service');

const ROOT = path.join(__dirname, '..', '..');

// The dashboard section ids, in words a customer reads.
const SECTION_LABELS = Object.freeze({
  welcome: 'Welcome',
  general: 'General and branding',
  protection: 'Filters and moderation',
  autoroles: 'Autoroles',
  logs: 'Logs',
  economy: 'Economy',
  levels: 'Levels',
  shop: 'Shop',
  music: 'Music',
  tickets: 'Tickets',
  bot: 'Bot identity',
});

/**
 * @param {Record<string, any>} [env]
 * @returns {Accounts}
 */
function createAccounts(env = process.env) {
  const dbPath = env.GLORY_ACCOUNTS_DB
    ? path.resolve(ROOT, env.GLORY_ACCOUNTS_DB)
    : path.join(ROOT, 'data', 'accounts.db');
  const botStorePath = env.GLORY_DATA_FILE
    ? path.resolve(ROOT, env.GLORY_DATA_FILE)
    : path.join(ROOT, 'data', 'milan-db.json');
  return new Accounts({ dbPath, botStorePath, configFile: path.join(ROOT, 'config.json') });
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * @param {string} title
 * @param {string} body
 * @returns {string}
 */
function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/style.css">
<link rel="stylesheet" href="/accounts.css"></head><body class="acct"><main class="acct-wrap">
${body}
</main></body></html>`;
}

/**
 * @param {any} pricing
 * @param {any} [account]
 * @returns {string}
 */
function pricingHtml(pricing, account = null) {
  const plans = pricing.plans
    .map(
      (plan) => `<section class="acct-card">
      <h2>${escapeHtml(plan.label)} <span class="acct-price">${escapeHtml(plan.price)}</span></h2>
      <p>${escapeHtml(plan.summary)}</p>
      <p class="acct-meta">${escapeHtml(plan.term)}</p>
    </section>`,
    )
    .join('');
  const oneTime = `<section class="acct-card">
      <h2>${escapeHtml(pricing.oneTime.label)} <span class="acct-price">${escapeHtml(pricing.oneTime.price)}</span></h2>
      <p>${escapeHtml(pricing.oneTime.summary)}</p>
      <p class="acct-meta">One payment, no subscription.</p>
      <a class="acct-cta" href="${escapeHtml(pricing.owner.profileUrl)}">Message the owner on Discord</a>
    </section>`;
  const signedIn = account
    ? `<p class="acct-meta">Signed in as <strong>${escapeHtml(account.username || account.discord_id)}</strong> - <a href="/account">your account</a></p>`
    : '<a class="acct-cta secondary" href="/join">Create an account with Discord</a>';
  return page(
    'Goaz - plans',
    `<div class="acct-head"><h1>Goaz</h1></div>
    <p class="acct-lede">A Discord bot you can make your own: your name, your colours, your language, your modules.</p>
    ${signedIn}
    <div class="acct-grid" style="margin-top:18px">${plans}${oneTime}</div>
    <p class="acct-meta">Every purchase goes through the owner: he sends your licence key himself, then you activate it here or in Discord with <code>/license activate</code>.</p>
    <p class="acct-meta" dir="rtl" lang="ar">الشراء بالتواصل مع صاحب البوت: البوت كامل بـ ٤٥ دولار مرة واحدة، أو اشتراك برو بـ ٥ دولار شهريًا. هو اللي بيبعتلك المفتاح بنفسه.</p>
    <p class="acct-mark">${escapeHtml(BRAND_MARK)}</p>`,
  );
}

/**
 * @param {any} account
 * @param {any} plan
 * @param {any[]} sections
 * @returns {string}
 */
function accountHtml(account, plan, sections) {
  const rows = sections
    .map(
      (section) =>
        `<li>${escapeHtml(section.label || section.id)} - ${
          section.editable ? 'editable' : `<span class="acct-locked">locked (${escapeHtml(section.needs)})</span>`
        }</li>`,
    )
    .join('');
  const mark = plan.brandingMark
    ? `<p class="acct-mark">Free plan keeps this line on your pages: ${escapeHtml(BRAND_MARK)}</p>`
    : '<p class="acct-mark">Pro: the bot brand mark is hidden.</p>';
  const expiry = plan.expiresAt
    ? `<p class="acct-meta">Paid until ${new Date(plan.expiresAt).toISOString().slice(0, 10)}.</p>`
    : '';
  return page(
    'Your Goaz account',
    `<div class="acct-head"><h1>${escapeHtml(account.username || account.discord_id)}</h1>
      <a class="acct-cta secondary" href="/pricing">Plans</a></div>
    <p class="acct-lede">Your account, your plan, and the sections you can edit.</p>
    <div class="acct-grid">
      <section class="acct-card">
        <h2>Plan <span class="acct-price">${escapeHtml(plan.label)}</span></h2>
        <p>${escapeHtml(plan.summary)}</p>
        ${expiry}
        ${mark}
      </section>
      <section class="acct-card">
        <h2>What you can edit</h2>
        <ul>${rows}</ul>
      </section>
    </div>
    <section class="acct-card">
      <h2>Licence key</h2>
      <p>Paste the key the owner sent you.</p>
      <form class="acct-form" method="post" action="/api/account/licence">
        <input name="key" placeholder="paste your licence key" autocomplete="off" spellcheck="false">
        <button type="submit">Activate</button>
      </form>
      <p class="acct-meta">One key per server. Pro covers up to three servers.</p>
    </section>`,
  );
}

/**
 * The page a claim link opens: the key is already in the box, one press left.
 * @param {any} account
 * @param {string} key
 * @param {any} plan
 * @returns {string}
 */
function claimHtml(account, key, plan) {
  const masked = key
    ? `${key.slice(0, 6)}${'•'.repeat(Math.max(0, Math.min(40, key.length - 10)))}${key.slice(-4)}`
    : '';
  return page(
    'Claim your Goaz licence',
    `<div class="acct-head"><h1>Claim your licence</h1></div>
    <p class="acct-lede">Signed in as ${escapeHtml(account.username || account.discord_id)}. One press and the key is on your account.</p>
    <section class="acct-card">
      <h2>Key <span class="acct-price">${escapeHtml(masked)}</span></h2>
      <form class="acct-form" method="post" action="/api/account/licence">
        <input name="key" value="${escapeHtml(key)}" autocomplete="off" spellcheck="false">
        <button type="submit">Activate on my account</button>
      </form>
      <p class="acct-meta">You are on the ${escapeHtml(plan.label)} plan now. One key per server; Pro covers up to three.</p>
    </section>
    <p class="acct-meta"><a href="/account">Your account</a> · <a href="/pricing">Plans</a></p>`,
  );
}

/**
 * @returns {string}
 */
function joinHtml() {
  return page(
    'Join Goaz',
    `<div class="acct-head"><h1>Goaz</h1></div>
    <p class="acct-lede">Sign in with Discord to get your account: your plan, your server and your settings in one place.</p>
    <section class="acct-card">
      <h2>Sign in</h2>
      <p>We only read your Discord id and username. No messages, no server list.</p>
      <a class="acct-cta" href="/join?go=1">Sign in with Discord</a>
    </section>
    <p class="acct-meta">Buying the bot or a Pro plan? <a href="/pricing">See the plans</a> and message the owner.</p>`,
  );
}

/**
 * @param {{ accounts?: Accounts, env?: Record<string, any> }} [options]
 * @returns {{ accounts: Accounts, handle: Function, sectionForKey: Function, canEditKey: Function }}
 */
function createRoutes(options = {}) {
  const env = options.env || process.env;
  const accounts = options.accounts || createAccounts(env);
  const clientId = String(env.DISCORD_CLIENT_ID || '').trim();
  const clientSecret = String(env.DISCORD_CLIENT_SECRET || '').trim();

  /**
   * @param {any} ctx request context from web/server.js
   * @param {string} key
   * @returns {string}
   */
  function sectionForKey(ctx, key) {
    try {
      const entries = ctx.load().entries;
      const entry = entries.find((item) => item.key === String(key || ''));
      return entry ? entry.section : '';
    } catch (_err) {
      return '';
    }
  }

  /**
   * @param {any} account
   * @param {any} ctx
   * @param {string} key
   * @returns {boolean}
   */
  function canEditKey(account, ctx, key) {
    const section = sectionForKey(ctx, key);
    if (!section) return false;
    return accounts.canEdit(account, section);
  }

  /**
   * @param {any} ctx
   * @returns {string}
   */
  function sectionsFor(ctx, account) {
    let ids;
    try {
      ids = ctx.load().entries.reduce((list, entry) => {
        if (!list.includes(entry.section)) list.push(entry.section);
        return list;
      }, []);
    } catch (_err) {
      ids = [];
    }
    const labelled = ids.map((id) => {
      const editable = accounts.canEdit(account, id);
      const feature = sectionFeature(id);
      return {
        id,
        label: SECTION_LABELS[id] || id,
        editable,
        needs: feature === 'welcome' || feature === 'filters' ? 'Free' : 'Pro',
      };
    });
    // Editable sections first, in the order a new customer works through them.
    const order = ['welcome', 'general', 'protection', 'autoroles'];
    const rank = (item) => {
      const index = order.indexOf(item.id);
      return (item.editable ? 0 : 100) + (index === -1 ? 50 : index);
    };
    return labelled.sort((a, b) => rank(a) - rank(b));
  }

  /**
   * @param {any} req
   * @param {any} res
   * @param {any} ctx
   * @returns {Promise<boolean>} true when this module answered the request
   */
  async function handle(req, res, ctx) {
    const { pathname, url, session, send, cookie, makeSession } = ctx;

    if (pathname === '/pricing') {
      const account = session ? accounts.accountByDiscordId(session.id) : null;
      return (send(res, 200, pricingHtml(accounts.pricing(), account)), true);
    }

    if (pathname === '/accounts.css') {
      return (
        send(res, 200, fs.readFileSync(path.join(__dirname, '..', 'accounts.css'), 'utf8'), {
          'Content-Type': 'text/css; charset=utf-8',
        }),
        true
      );
    }

    if (pathname === '/claim') {
      const key = String(url.searchParams.get('key') || '').trim();
      if (!session) {
        // Keep the key for a few minutes so signing in does not lose it.
        res.writeHead(302, {
          Location: '/join',
          'Set-Cookie': cookie('goaz_claim', key.slice(0, 200), { maxAge: 900000 }),
        });
        res.end();
        return true;
      }
      const account = accounts.upsertAccount(session.id, session.name || '');
      return (send(res, 200, claimHtml(account, key, accounts.planFor(account))), true);
    }

    if (pathname === '/join') {
      if (url.searchParams.get('go') !== '1') return (send(res, 200, joinHtml()), true);
      if (!clientId || !clientSecret) {
        return (
          send(
            res,
            500,
            page('Goaz', '<h1>Sign-in is not configured</h1><p>Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET.</p>'),
          ),
          true
        );
      }
      const state = crypto.randomBytes(16).toString('hex');
      const target = new URL(String(env.DISCORD_AUTHORIZE_URL || 'https://discord.com/oauth2/authorize'));
      target.searchParams.set('client_id', clientId);
      target.searchParams.set('redirect_uri', `${ctx.BASE_URL}/join/callback`);
      target.searchParams.set('response_type', 'code');
      target.searchParams.set('scope', 'identify');
      target.searchParams.set('state', state);
      res.writeHead(302, {
        Location: target.toString(),
        'Set-Cookie': cookie('goaz_join', state, { maxAge: 600000 }),
      });
      res.end();
      return true;
    }

    if (pathname === '/join/callback') {
      const state = url.searchParams.get('state') || '';
      const code = url.searchParams.get('code') || '';
      const expected = String((ctx.parseCookies(req) || {}).goaz_join || '');
      const sameState =
        state.length > 0 &&
        expected.length > 0 &&
        state.length === expected.length &&
        crypto.timingSafeEqual(Buffer.from(state), Buffer.from(expected));
      if (!code || !sameState) {
        return (
          send(res, 400, page('Goaz', '<h1>That sign-in link expired</h1><p><a href="/join">Try again</a></p>')),
          true
        );
      }
      const form = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${ctx.BASE_URL}/join/callback`,
      });
      const token = await ctx.discord('/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const accessToken = token.json && token.json.access_token;
      if (!accessToken) return (send(res, 502, page('Goaz', '<h1>Discord did not finish the sign-in</h1>')), true);
      const me = await ctx.discord('/users/@me', { headers: { Authorization: `Bearer ${accessToken}` } });
      const user = me.json;
      if (!user || !user.id) return (send(res, 502, page('Goaz', '<h1>Discord did not return an account</h1>')), true);
      accounts.upsertAccount(user.id, user.username || '');
      res.writeHead(302, {
        Location: '/account',
        'Set-Cookie': [
          cookie('goaz_session', makeSession(user), { maxAge: ctx.SESSION_TTL_MS }),
          cookie('goaz_join', '', { maxAge: 1 }),
        ],
      });
      res.end();
      return true;
    }

    if (pathname === '/account') {
      if (!session) {
        res.writeHead(302, { Location: '/join' });
        res.end();
        return true;
      }
      const account = accounts.upsertAccount(session.id, session.name || '');
      const claimed = String((ctx.parseCookies(req) || {}).goaz_claim || '');
      const html = claimed
        ? claimHtml(account, claimed, accounts.planFor(account))
        : accountHtml(account, accounts.planFor(account), sectionsFor(ctx, account));
      if (claimed) res.setHeader('Set-Cookie', cookie('goaz_claim', '', { maxAge: 1 }));
      return (send(res, 200, html), true);
    }

    if (pathname === '/api/account') {
      if (!session) return (send(res, 401, { ok: false, error: 'Sign in first.' }), true);
      const account = accounts.upsertAccount(session.id, session.name || '');
      const plan = accounts.planFor(account);
      return (
        send(res, 200, {
          ok: true,
          account: {
            discordId: account.discord_id,
            username: account.username,
            guildId: account.guild_id,
            plan: plan.id,
            planLabel: plan.label,
            expiresAt: plan.expiresAt,
            brandMark: accounts.brandMark(account),
          },
          sections: sectionsFor(ctx, account),
          pricing: accounts.pricing(),
        }),
        true
      );
    }

    if (pathname === '/api/account/licence' && req.method === 'POST') {
      if (!session) return (send(res, 401, { ok: false, error: 'Sign in first.' }), true);
      const origin = String(req.headers.origin || '');
      if (origin !== ctx.BASE_URL) return (send(res, 403, { ok: false, error: 'Bad origin.' }), true);
      const contentType = String(req.headers['content-type'] || '');
      const isJson = contentType.includes('application/json');
      const isForm = contentType.includes('application/x-www-form-urlencoded');
      if (!isJson && !isForm) return (send(res, 415, { ok: false, error: 'Send JSON or a form.' }), true);
      const wait = ctx.limited(`licence:${session.id}`, 10, 60_000);
      if (wait) return (send(res, 429, { ok: false, error: `Slow down. Wait ${wait}s.` }), true);
      let body;
      try {
        const raw = (await ctx.readBody(req)) || '';
        body = isJson ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
      } catch (_err) {
        return (send(res, 400, { ok: false, error: 'Bad request body.' }), true);
      }
      const result = accounts.activateLicence(session.id, String(body.key || ''));
      if (!result.ok) return (send(res, 400, { ok: false, error: result.reason }), true);
      console.log(`[web] ${session.name} activated a licence (${result.plan})`);
      return (send(res, 200, { ok: true, plan: result.plan, expiresAt: result.expiresAt }), true);
    }

    return false;
  }

  return { accounts, handle, sectionForKey, canEditKey };
}

module.exports = {
  createRoutes,
  createAccounts,
  pricingHtml,
  accountHtml,
  joinHtml,
  claimHtml,
  escapeHtml,
  page,
  PLANS,
  ONE_TIME,
};
