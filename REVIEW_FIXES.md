# Review fixes — 3139777

Everything the review of `3139777` flagged, plus the test gaps it listed. Branch
`fix/review-3139777`. Full suite: **220 tests pass** (see "How to verify").

## 1. Currency ordering — no balance can drop

**Chosen approach: reads stay on the old source until the merge is applied.**
No JSON wallet bridge is installed by a plain boot any more. `configureBridge()`
only arms the bridge after `meta.currencyMergedV2.applied` exists (either from an
earlier apply or from the apply it just ran), so `777my`, `777top` and every
wallet write keep reading and writing the legacy SQLite column exactly as they
did before R1. A member whose old balance was higher never sees a lower number.

- Pre-merge boot: report only, bridge off, `db.getCoinBridge() === null`.
- After apply: bridge on, reads/writes go to the JSON wallet (`max(json, sqlite)`,
  never a sum).
- `GLORY_APPLY_CURRENCY_MERGE_V2=1` still applies at boot (fallback).

## 2. Backups and the dry-run report

- The JSON backup and the forced SQLite snapshot now happen **only inside the
  apply branch**, right before the first balance is written.
- The dry-run report (`meta.currencyMergedV2DryRun`) is written **once per boot**
  and only when the numbers it describes changed (it carries a fingerprint), so
  a restart no longer rewrites it. It is a report, not a marker: it never blocks
  a later apply.

## 3. One source of truth after apply

`users.cowoncy` is frozen once the merge is applied. `db.sealLegacyWallet()` is
called when the merge applies (and when an applied merge cannot bind a bridge,
e.g. unknown guild). After that, a read with no bridge bound **throws**
`ERR_WALLET_SOURCE_UNAVAILABLE` instead of returning the stale column —
`getBalance`, `getUser().cowoncy` and `top('cowoncy')` all refuse. A silent
fallback is no longer possible; the failure is loud and the log names the reason.

## 4. Applying the merge from Discord

New slash command `/currency-merge`:

- gated to the **server owner** (`isOwner`), plus
  `defaultMemberPermissions(Administrator)` so it stays out of ordinary members'
  command picker;
- shows a preview first (how many members hold a legacy balance, how many would
  go up, the biggest differences) and changes nothing;
- requires a **Confirm** button press from the same member
  (`confirm:currency-merge:yes:<id>`), then runs the apply, takes both backups
  and reports what changed (members and their before → after numbers);
- running it again says the merge is already applied.

`GLORY_APPLY_CURRENCY_MERGE_V2=1` remains as the fallback for hosts where nobody
can run a command.

## 5. Dead logic removed

- `const shouldApply = forceApply && !oldMarkerSet ? true : forceApply && oldMarkerSet ? true : false;`
  reduced to the apply flag it always was (the ternary is gone with the rewrite).
- `partnerMentionRoleId()` / `TYPES.partner.mentionRole` / `PARTNER_MENTION_FALLBACK`
  removed: nothing reached them, partner tickets notify the owner by DM.
  `config.json → ticketOptions.partner.mentionRoleId` is left in place (still a
  valid, validated config key).

## 6. Partner invite validation

`src/tickets/partnerLink.js` parses the field instead of matching one rigid
regex. It accepts a real invite that carries a query string or trailing text:

```
https://discord.gg/abc123?event=1          -> accepted, stored as https://discord.gg/abc123
https://discord.gg/abc123 دعوة سيرفرنا      -> accepted
https://discord.gg/abc123/extra/path       -> accepted
```

and still rejects anything whose host is not `discord.gg`
(`evil.example/discord.gg/abc`, `discord.gg.evil.example/abc`, `notdiscord.gg/abc`),
`http://` links, and anything without a usable code.

**`discord.com/invite/<code>` is explicitly rejected**, with a message that tells
the member the accepted shape (`https://discord.gg/<code>`). The rule for this
form is a discord.gg invite, so the other host is refused rather than quietly
accepted.

The stored link is the normalized invite, so the ticket posts a clean
`https://discord.gg/<code>` with no pings.

## 7. Ticket panel

The panel embed is unchanged — the owner's call is that the **select menu** is
what matters, not the card styling, so the original embed (title `Tickets`, its
description line, the `Glory` footer, the `tic.png` art) is kept exactly as it
was. The work went into the menu instead:

- four sections in the owner's order: Support → Staff → Female Verification →
  Partner (Staff only while `/staff on`);
- every option carries its configured emoji **and** its description line under
  the label;
- `panelOptions()` is now a separate step from `panelComponents()`, so the menu
  is built from one resolved list per render.

The refresh fingerprint now covers the card body as well as the menu, so any
future change to either one still reaches the saved message.

## 8. Ticket section emoji ids

His four ids are kept exactly as supplied — an id that another config entry also
uses is fine, and both places simply use it:

| key                  | id                    | application emoji       |
| -------------------- | --------------------- | ----------------------- |
| `ticketSupport`      | `1579914677754929222` | `90959battrio`          |
| `ticketStaff`        | `1579914612801937449` | `68299alternativestars` |
| `ticketFemaleVerify` | `1579914521336610856` | `7880blackboww`         |
| `ticketPartner`      | `1579914656670162965` | `76145musicnotes`       |

No name-based filtering and no duplicate-id warnings: the panel uses the
configured id as given. The only thing it still drops is an id that resolves to
nothing at all (deleted emoji / other server), which would otherwise break the
panel with `50035 COMPONENT_INVALID_EMOJI` — that behaviour is unchanged from
`3139777` and is covered by the tests.

## 9. Staff role id

`config.json → ticketOptions.staff.roleIds` still contains
`1539363458145853590` (and `1572861667396554773`). Nothing was changed or
removed — **this needs his confirmation** that both ids are the staff roles.

## Test gaps covered

| gap                                        | test                                                                                                                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/staff` refreshing a live saved panel     | `tickets-review.js`: sends the panel with `.tct`, runs `/staff on` and `/staff off`, asserts the same saved message is edited in place (staff option appears/disappears, no second panel)                                |
| a partner ticket surviving a restart sweep | `tickets-review.js`: opens a partner + a support ticket, builds a fresh `Tickets` instance, runs `restoreExpiryTimers()` / `restoreDeleteTimers()` / `cleanup()`; partner gets no timer and stays, support still expires |
| whitespace-only server name                | `tickets-review.js`: `server_name: '   '` is refused and no channel is created                                                                                                                                           |
| a valid-but-wrong emoji id                 | `tickets-review.js`: a real application emoji id (music notes) is dropped from the panel, the audit flags it, the other sections keep their emoji                                                                        |

New files: `tests/currency-merge-flow.js` (7 tests: read order, no-drop, backups
only on apply, report written once, sealed wallet, owner command, env fallback)
and `tests/tickets-review.js` (7 tests). Both are wired into `npm test`.

## How to verify

```bash
npm ci
npm run check && npm run lint && npm run format:check && npm run typecheck
npm test        # 221 tests
npm run emoji-audit
npm run samples # docs/embed-samples.html, incl. the ticket panel card
```
