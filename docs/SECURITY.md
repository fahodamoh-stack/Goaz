# Security suite

Six features on top of the protection the bot already had. Nothing here rebuilds
the bad-word filter, anti-spam, the role/channel backup or the Administrator
protection: they are reused, and the new code extends them.

| Feature      | Module                         | Command     |
| ------------ | ------------------------------ | ----------- |
| Trust list   | `src/security/trust.js`        | `.trust`    |
| Verification | `src/security/verification.js` | `.verify`   |
| Honeypot     | `src/security/honeypot.js`     | `.honeypot` |
| Anti-raid    | `src/security/antiraid.js`     | `.antiraid` |
| Anti-link    | `src/security/antilink.js`     | `.antilink` |
| Beast mode   | `src/security/beast.js`        | `.beast`    |
| AutoMod      | `src/security/automod.js`      | `.automod`  |
| Status       | `src/security/index.js`        | `.security` |

Arabic aliases: `.تحقق`, `.فخ`, `.رايد`, `.ثقة`, `.لينك`, `.وحش`, `.اوتو`, `.امان`.

## Slash commands

Every security command exists twice: as a dot command and as a slash command.
There is one implementation — the text command objects in
`src/commands/securityCommands.js` — and `src/slash/securitySlash.js` only turns
the interaction into the same `{app, message, args}` context, so the two can
never drift. `tests/security-suite.js` proves it: a table of 50 slash
invocations is compared argument-by-argument with what the dot parser produces.

| Slash       | Subcommands                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------------- |
| `/verify`   | setup, on, off, mode, passcode, role, unverified, channel, timeout, allow, deny, panel, status |
| `/honeypot` | on, off, add, remove, action, purge, status                                                    |
| `/antiraid` | on, off, threshold, punish, lock, invites, now, status                                         |
| `/beast`    | on, off, action, duration, auto, status                                                        |
| `/automod`  | on, off, dryrun, toggle, preview, apply, clear, panel, status                                  |
| `/antilink` | on, off, invites, scam, adult, action, allow, deny, check, status                              |
| `/trust`    | list, add, remove, staff                                                                       |
| `/security` | (no options — one status card)                                                                 |

Slash answers are ephemeral, so a settings card does not clutter the room. The
same admin check runs for both forms (`hasAccess` on the registry command).

## Cards

Every card in this suite is built by `src/security/cards.js`: a **lowercase bold
title**, **one quoted body** and **no footer**. The body shape is what
`embedStyle.isHouseBody()` recognises, so the global restyle hook leaves these
cards untouched. `tests/security-suite.js` asserts the shape so it cannot drift.

## The trust list

`trust.js` is the single answer to "is this person trusted?". It is read by every
feature, so one entry exempts somebody everywhere.

Order of resolution: the DB list (`settings.security.whitelist`, written by
`.trust`) wins; otherwise `config.security.whitelist`. `config.badwordsExemptUsers`
is always merged in (those are the owner's standing exemptions) and the protected
owner id is always included. `.trust staff on` additionally trusts the admin,
support, escalation and levelManager roles plus the staff-manager role.

Role-based trust only sees the roles a member has at that moment. On join that is
just `@everyone`, so a role-allowlisted member is recognised only after autorole
has run (the join handler applies autorole first for exactly this reason).

## Verification

Three modes, `config.security.verification.mode`:

- `button` — one confirm button.
- `captcha` — an image captcha drawn with `@napi-rs/canvas` (already a
  dependency). The member reads the code and types it into a modal; case is
  ignored. If the canvas backend is unavailable the code is shown as text
  instead of blocking the join.
- `passcode` — the passcode is sent in the DM only, never in the public room.

Allowlist: `allowUsers` and `allowRoles` in the same block, on top of the trust
list. Allowlisted members get the verified role immediately and skip the gate.

Timeout: `timeoutMinutes` (default 10) then `timeoutAction` is `kick` or `leave`.
Deadlines are stored, so a restart does not lose them; a 30 second sweep enforces
them. Running out of attempts (`maxAttempts`) punishes immediately.

`.verify setup` creates the verified role and the verify room when none is
configured and posts the panel, so no id is ever guessed.

## Honeypot

`channelIds` are trap rooms. A message there from a member who is not trusted is
deleted and the poster is kicked or banned (`action`). `purgeRecent` also removes
their recent messages in that room. Bots and webhooks are exempt by default.

## Anti-raid

`joinThreshold` joins inside `windowSeconds` triggers a raid:

1. cached invites are deleted and saved (Discord has no pause call), and restored
   on release;
2. the text rooms are locked with a `SendMessages` deny, except the log rooms so
   the report still lands;
3. the burst accounts are punished (`kick` / `ban` / `timeout` / `none`), skipping
   bots, the owner, trusted members and staff;
4. the event is logged and the owner is DM'd;
5. everything is released after `autoUnlockMinutes`, or immediately with
   `.antiraid off`.

A join while a raid is running is punished at once.

## Beast mode

While it is on, the bot stops waiting for a per-user threshold and punishes every
risky action on sight: bad words (the existing detector is reused), invite / scam
/ adult links, mention spam, and honeypot messages. It also punishes the executor
of an unauthorized Administrator grant, which is the one hook into the existing
anti-nuke path (`src/logs/events.js`).

It turns itself on when anti-raid fires (`autoFromRaid`), optionally expires after
`durationMinutes`, and is always turned off with `.beast off`.

## AutoMod

One page of toggles that writes Discord's native rules through the API:

| Toggle    | Native trigger  | Notes                                        |
| --------- | --------------- | -------------------------------------------- |
| keyword   | Keyword         | reuses `config.defaultBadwords` + extraWords |
| mentions  | MentionSpam     | `limit`, raid protection                     |
| links     | Keyword (regex) | Discord has no native link rule              |
| profanity | KeywordPreset   | Discord's profanity preset                   |

`dryRun` is **on** by default: `.automod preview` shows exactly what would be
sent and `.automod apply` makes no API call until it is turned off. Trusted roles
are passed as `exemptRoles`. `.automod clear` only removes `goaz:` rules.

## Anti-link

The bad-word filter matches words only, so this is the link half of the same
pipeline. It recognises Discord invites, scam/phishing hosts (nitro-gift,
look-alike discord domains, steam/robux scams) and adult hosts, handles both
`https://…` and bare `domain.tld/path`, and supports `allowDomains` and
`extraDomains`. `action` is `delete`, `warn` (uses the existing warn escalation)
or `timeout`. `.antilink check <url>` tests a link without posting it.

**Precedence, in this order** (`decide()` in `src/security/antilink.js`):

1. **ticket room** → allow everything (`allowTickets`). An open ticket record,
   the ticket category, or an exempt channel. Links in a ticket are the point.
2. **GIF** → allow (`allowGifs`). Tenor/Giphy and their media hosts, plus any
   URL whose path ends `.gif`. A GIF is never a link violation, and beast mode
   does not punish one either.
3. **server invite** → block, **for everybody** — staff, the exempt role and
   trusted members included (`blockInvites`). This layer runs before every
   exemption on purpose.
4. **exempt role** → allow (`exemptRoleIds`, plus the shared trust list). The
   owner's link role `1563058044856696932` is seeded in `config.json`; it is a
   list, not a hardcoded id.
5. **domain rules** → scam, adult and `extraDomains` are blocked.

## Logs

Every feature emits its own event to the `securityLogs` room. Until `/logs`
creates that room the events go to `protectionLogs`, so nothing is dropped.

## Defaults

Everything is **off** in `config.json` except the AutoMod dry run. Turn features
on per server: `.verify setup` then `.verify on`, `.honeypot on`,
`.antiraid on`, `.antilink on`, `.automod on`.
