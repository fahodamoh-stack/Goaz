# Selling Glory: plans, licence keys and the paid features

This is how the bot is sold. A customer buys a key, activates it on their server
with `/license activate`, and the paid features open. Nothing is edited by hand
and no build is made for a single customer.

## What a customer gets

|                                                                            | Free  | Pro     |
| -------------------------------------------------------------------------- | ----- | ------- |
| The bot's commands and moderation                                          | yes   | yes     |
| Own branding: name, colours, footer, emoji, artwork                        | yes   | yes     |
| Welcome module                                                             | yes   | yes     |
| Filters module (bad words, auto emoji)                                     | yes   | yes     |
| Levels, economy, shop, tickets, music, games, logs, protection, temp voice | -     | yes     |
| Server backups (`/rec`) and 24/7 voice (`/vc`)                             | -     | yes     |
| The bot's own name and footer in messages and the dashboard                | shown | removed |
| Servers one key may cover                                                  | -     | 3       |

Pro is **$5 per month** (30 days, 3 days of grace). The price is a label in
`config.json -> licensing.plans.pro.priceLabel`; nothing in the bot charges a
card.

The bot owner's own server never needs a key: the server named in
`licensing.homeGuildIds`, or any server owned by an id in `licensing.ownerIds`,
runs on the owner plan (everything, no expiry). A build with
`licensing.enabled: false` behaves the same way.

## The customer's side

- `/license status` - the plan, when it ends, what is included and what is locked.
- `/license activate key:<key>` - put a key on the server. Server owner or an admin.
- `/license deactivate` - release the key so it can be moved to another server.
- `/license plans` - what each plan includes.
- Any paid command a Free server tries answers with what is locked, which plan
  includes it, and `/license activate key:<key>`. It never crashes and it never
  touches the server's data.

## The owner's side

- `/license generate plan:pro days:30 count:1 note:<customer>` - one or more keys.
- `/license list` - every key, its plan, term and how many servers use it.
- `/license servers` - every server on a plan, with its expiry and days left.
- `/license extend key:<key> days:30` (or `server:<guild id>`) - adds days. An
  expired licence restarts from today, so the customer gets the days they paid for.
- `/license revoke key:<key> reason:<why>` - kills the key and drops every server
  on it back to Free.

Keys look like `GOAZ-7K3M-9QX2-4T8B-6YWD`. The last group is a checksum, so a
typo is caught before the database is touched. A key is only valid because the
database has a record for it.

## How the plan rules work

- One licence per server, one key per server. A key binds to the first server
  that activates it. Activating it somewhere else is refused with the servers it
  already sits on, unless the plan's `maxServers` allows it (Pro: 3).
- Deactivating frees the key for another server; the key stays bound to the
  servers it is still active on.
- When the term ends the plan continues for `graceDays` (3 on Pro), then the
  server is back on Free. Expiry only changes what is answered: no data is
  deleted, and a new key or an extension brings the paid features straight back.
- Revoking a key drops its servers to Free immediately.

## Where the gate lives

- `src/licensing/plans.js` - the plans and the one list of features with the
  cheapest plan that includes each one. `config.json -> licensing.featurePlans`
  moves a feature between plans without a code change.
- `src/licensing/licensing.js` - keys, activation, expiry, grace, revocation,
  extension and `check(guildId, feature)`.
- `src/licensing/gate.js` - `requireFeature(app, interaction, 'games')`. This is
  the only way a command asks; nothing else compares plans.
- `src/licensing/commands.js` - `/license`.
- `src/licensing/payments.js` - the payment seam (below).

Adding a sold feature is two edits: an entry in `FEATURES` and one
`requireFeature(...)` call where the feature is used. The bot's own modules are
declared in `src/branding/modules.js`, which names the feature each one needs.

The gate fails open: if the licence code itself throws, the command runs and the
problem is logged, because a bug in licensing must not take the bot down.

## The payment seam

Nothing charges anybody today. `src/licensing/payments.js` defines what a
provider must implement and keeps the registry:

```js
{
  id: 'stripe',
  label: 'Stripe',
  async createCheckout({ plan, planLabel, priceLabel, termDays, guildId, actorId }) {
    return { url: 'https://...', reference: 'pi_123' };
  },
  async verifyEvent({ headers, rawBody, payload }) {
    // verify the signature yourself, then:
    return { ok: true, event: { type: 'purchase.completed', guildId, plan: 'pro', reference: 'pi_123' } };
  },
}
```

1. Register the provider at boot: `require('./src/licensing/payments').registerProvider(provider)`.
2. Point the provider's webhook at a handler that calls
   `app.licensing.applyPurchase({ providerId, headers, rawBody, payload })`.
3. `applyPurchase` verifies the event first, then creates the key and activates
   it on the server in the event. A provider cannot hand out keys without a
   verified event.

`/license purchase plan:pro` already calls `beginPurchase`; with no provider
registered it answers that no payment provider is connected yet.

## Config reference

```json
"licensing": {
  "enabled": true,
  "homeGuildIds": [],
  "ownerIds": ["1093503191951347783", "1551340851047702528"],
  "plans": {
    "free": { "priceLabel": "Free" },
    "pro": { "priceLabel": "$5 / month", "termDays": 30, "graceDays": 3, "maxServers": 3 }
  },
  "featurePlans": {},
  "payments": { "provider": null }
}
```
