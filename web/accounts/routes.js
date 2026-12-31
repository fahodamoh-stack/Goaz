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

const path = require('path');
const crypto = require('crypto');
const { Accounts, PLANS, ONE_TIME, BRAND_MARK, sectionFeature } = require('./service');

const ROOT = path.join(__dirname, '..', '..');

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
<link rel="stylesheet" href="/style.css"></head><body><main class="page">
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
      (plan) => `<section class="card">
      <h2>${escapeHtml(plan.label)} <span class="price">${escapeHtml(plan.price)}</span></h2>
      <p class="muted">${escapeHtml(plan.summary)}</p>
      <p class="small muted">${escapeHtml(plan.term)}</p>
    </section>`,
    )
    .join('');
  const oneTime = `<section class="card">
      <h2>${escapeHtml(pricing.oneTime.label)} <span class="price">${escapeHtml(pricing.oneTime.price)}</span></h2>
      <p class="muted">${escapeHtml(pricing.oneTime.summary)}</p>
      <p class="small">Buy the bot once, or buy a Pro licence - either way you talk to the owner:
        <a class="button" href="${escapeHtml(pricing.owner.profileUrl)}">Message the owner on Discord</a></p>
      <p class="small muted">الشراء بالتواصل مع صاحب البوت على ديسكورد: البوت كامل بـ ٤٥ دولار مرة واحدة، أو اشتراك برو بـ ٥ دولار شهريًا.</p>
    </section>`;
  const signedIn = account
    ? `<p class="small">Signed in as <strong>${escapeHtml(account.username || account.discord_id)}</strong> - <a href="/account">your account</a></p>`
    : '<p class="small"><a class="button" href="/join">Create an account with Discord</a></p>';
  return page(
    'Goaz - plans',
    `<h1>Goaz</h1>
    <p class="muted">A Discord bot you can make your own: your name, your colours, your language, your modules.</p>
    ${signedIn}
    <div class="grid">${plans}${oneTime}</div>
    <p class="small muted">Free keeps a small "powered by" line on the bot's pages. Pro removes it.</p>
    <p class="small muted">${escapeHtml(BRAND_MARK)}</p>`,
  );
}

/**
 * @param {any} account
 * @param {any} plan
 * @param {string[]} sections
 * @returns {string}
 */
function accountHtml(account, plan, sections) {
  const rows = sections
    .map(
      (section) =>
        `<li>${escapeHtml(section.id)} - ${section.editable ? 'editable' : 'locked'}${
          section.editable ? '' : ` (needs ${escapeHtml(section.needs)})`
        }</li>`,
    )
    .join('');
  const mark = plan.brandingMark
    ? `<p class="small muted">Free plan: ${escapeHtml(BRAND_MARK)}</p>`
    : '<p class="small muted">Pro: the bot brand mark is hidden.</p>';
  const expiry = plan.expiresAt
    ? `<p class="small">Paid until ${new Date(plan.expiresAt).toISOString().slice(0, 10)}.</p>`
    : '';
  return page(
    'Your Goaz account',
    `<h1>${escapeHtml(account.username || account.discord_id)}</h1>
    <section class="card">
      <h2>Plan: ${escapeHtml(plan.label)}</h2>
      <p class="muted">${escapeHtml(plan.summary)}</p>
      ${expiry}
      ${mark}
    </section>
    <section class="card">
      <h2>What you can edit</h2>
      <ul class="small">${rows}</ul>
    </section>
    <section class="card">
      <h2>Licence key</h2>
      <form method="post" action="/api/account/licence">
        <input name="key" placeholder="GOAZ-XXXX-XXXX-XXXX-XXXX" autocomplete="off">
        <button type="submit">Activate</button>
      </form>
      <p class="small muted">One key per server. Pro covers up to three servers.</p>
    </section>
    <p class="small"><a href="/pricing">See the plans</a></p>`,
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
    return ids.map((id) => {
      const editable = accounts.canEdit(account, id);
      const feature = sectionFeature(id);
      return { id, editable, needs: feature === 'welcome' || feature === 'filters' ? 'Free' : 'Pro' };
    });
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

    if (pathname === '/join') {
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
      return (send(res, 200, accountHtml(account, accounts.planFor(account), sectionsFor(ctx, account))), true);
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
      if (!String(req.headers['content-type'] || '').includes('application/json')) {
        return (send(res, 415, { ok: false, error: 'Send JSON.' }), true);
      }
      const wait = ctx.limited(`licence:${session.id}`, 10, 60_000);
      if (wait) return (send(res, 429, { ok: false, error: `Slow down. Wait ${wait}s.` }), true);
      let body;
      try {
        body = JSON.parse((await ctx.readBody(req)) || '{}');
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

module.exports = { createRoutes, createAccounts, pricingHtml, accountHtml, escapeHtml, page, PLANS, ONE_TIME };
