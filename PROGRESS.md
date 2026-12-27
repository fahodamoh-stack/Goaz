# PROGRESS — Goaz / Glory Bot

## Session (2026-12-26) — Phase 1 audit (no runtime/code behavior changes)

### Branch / commits

- Branch: `goaz/phase-1-audit` (from `feat/ui-identity`)
- Commits in this phase:
  - `60c47fd` `Confirm when panels are sent or refreshed` (local change already present in working tree; committed alone as requested)
  - `8e031dc` `Clean stale data/tmp files during maintenance` (small approved exception requested by owner during audit session; tested)

### Baseline (verified on this machine, Windows)

- `node scripts/check.js` ✅ `checked 199 JavaScript files, 0 problem(s)`
- `node tests/run-tests.js` ✅ `60/60 passed`
- `node tests/integration-flows.js` ✅ `64/64 passed`
- `node scripts/diagnose.js` ✅ `28 passed, 0 warning(s), 0 failed`
- `cmd /c npm audit --omit=dev` ✅ `found 0 vulnerabilities`
- Node: v22 (local). Repo declares `"engines": { "node": ">=22.13.0" }`.

**Not verified on live Discord** (mocked/local only): all command flows, buttons/selects/modals, ticket creation, voice/music, welcome delivery, logs routing, permissions, rate limits under real gateway latency.

## Spec vs code (code wins)

- Spec says "Node >= 18.17" and "music system removed on purpose / do not bring back". Code currently requires Node `>=22.13.0` (`package.json`) and contains an active music system (`src/musicbot/**`, wired in `src/app.js`, bridged in `src/events/interactionCreate.js`, slash merge in `src/slash/index.js`).
- Spec says baseline `commit 0f33d79 ... 121 files ... integration 52/52`. Current branch is much newer (feat/ui-identity lineage, 200 JS files in diagnose/check context, 60 unit + 64 integration tests). I did not rewrite history; this audit reports current code.
- Spec says "No real money, betting or wagering" and "New games pay rewards into existing JSON coins and XP". Current 777 system already has gambling-style commands (`wheel`, `luck/slots` style naming in 777 commands) and a separate SQLite economy (`data/777.db`) — this is existing behavior, not introduced by this phase.

## System map (current)

### Entry / lifecycle

- `index.js`: loads env token (`GLORY_BOT_TOKEN`/`DISCORD_TOKEN`), loads config, validates config, creates Discord client, builds app, registers events, login, startup maintenance + memory logging. Fatal `uncaughtException` => logs stack, records crash guard (`data/.crash-guard.json`), bounded shutdown, no store flush, exit 1. `unhandledRejection` => log stack and continue.
- `start.js`: optional self-update from GitHub zip on startup (Pterodactyl), preserves `.env`/`data`/`node_modules`/`badwords.json`, validates archive/JSON/syntax, rollback on apply failure, boot-marker rollback for runtime crash after update, skip bad commit.
- `src/utils/processHandlers.js`: extracted handlers (testable).

### Core wiring

- `src/app.js`: single container holding config/store/settings/assets/cooldowns/coins/levels/shop/tickets/reactionRoles/gamesPanel/tempVoice/picturePanel/voice/command registry/music.
- `src/utils/config.js`: JSON config load + snowflake/shape validation.
- `src/utils/settings.js`: DB-over-config settings (`settings.*`), log/welcome channel resolution, levelSystem merge with legacy-seed cleanup.

### Persistence

- `src/database/store.js`: single JSON store (`data/milan-db.json` default), dot-path get/set/delete, collections, 250ms debounced atomic save (tmp+rename), periodic backup marker, corrupt-file recovery from latest valid backup.
- `src/database/backups.js`: rotating `.bak` copies, JSON/SQLite backup+restore helpers.
- `src/utils/maintenance.js`: startup/6h cleanup for stale staging dirs, `.tmp`, old `data/tmp` files, old backup groups (keeps newest valid), logs.

### Commands / permissions / interactions

- `src/commands/index.js`: text command registry (general/moderation/channel/role/admin/ticket). Prefix/mention/no-prefix parsing, access checks (`admin`/`roleManager`/`levelManager`/`userPerm`), per-user per-command cooldown, error reply.
- `src/commands/*.js`: command implementations.
- `src/slash/index.js`: slash commands (`/vc`, `/add`, `/level`, `/emoji`, `/shop` etc.) + merged music slash commands; guild-scoped registration.
- `src/events/interactionCreate.js`: routes music interactions first, then slash, then customId prefixes (`ticket:`, `color:`, `games:`, `picture:`, role menu, `confirm:`, `shop:`, `help:`, `warnpanel:`, `tv*`).
- `src/utils/permissions.js`, `src/utils/cooldown.js`, `src/utils/reply.js`, `src/utils/resolveTarget.js`.

### Existing systems

- Moderation: `src/commands/moderationCommands.js`, `src/moderation/*` (warns, DM embeds, role menu).
- Badwords/automod-lite: `src/systems/badwords.js` (+ `badwords.json` seeded/normalized).
- Tickets: `src/tickets/*` (panel, open/claim/close/lock/add/remove/rename/transcript, blacklist, auto-close/delete/reminders, stats, store-backed records).
- Reaction roles / panels: `src/reactionRoles/*` (color panel), `src/systems/gamesPanel.js` (game roles panel), `src/systems/picturePanel.js`.
- Levels/XP/rank: `src/systems/levels.js`, `levelMath.js`, `levelUp.js`, `rankCard.js`, `xpRules.js`.
- Economy/shop: `src/systems/coins.js`, `src/systems/shop.js`, `src/commands/admin.js` shop commands.
- Welcome: `src/welcome/welcome.js` (+ card/image generation).
- Logs: `src/logs/*` + event handlers in `src/events/*`.
- Temp voice: `src/systems/tempVoice.js`.
- Invites/AFK/auto role/relay/forum/daily partner/etc.: `src/systems/*`.
- 777 system (separate): `src/bot777/**` with own SQLite DB (`data/777.db`) and own prefix/commands/wallet.
- Music system (present): `src/musicbot/**`.

## Audit findings (bugs / security / performance)

### Critical / high

1. **Deployed-host fragility is currently operational, not code syntax** (`start.js` + manual deploy). Runtime `MODULE_NOT_FOUND` on Orihost was caused by partial manual upload (`index.js` present, `src/utils/config.js` missing). Code-side mitigation exists (boot-marker rollback) but only works for updates applied by `start.js`, not manual partial uploads. Evidence: host log + `index.js:6` requires `./src/utils/config`.
2. **Store is synchronous whole-file JSON on hot paths** (`src/database/store.js:111-174`, `236-249`). Every dirty mark schedules full `JSON.stringify` + `fs.writeFileSync` of entire DB; load/backup/read are sync. This blocks event loop under load and can become risky on 1GB/512MB Pterodactyl as data/history grows. Also no schema version/migration framework.
3. **Non-atomic read-modify-write for coins/inventories/other counters** (`src/systems/coins.js:20-31`, similar patterns in shop/levels/tickets/stats). Single process reduces risk, but async interleaving can lose updates (two commands/buttons interleave before second write). No idempotency keys / transaction log.
4. **777 SQLite backup path interpolation uses SQL string quoting** (`src/database/backups.js:147-149`): `db.exec(\`VACUUM INTO '${escaped}'\`)`escapes`'` only. Local-controlled path, low exploitability, but unsafe pattern.
5. **Two economies / two stores** (`src/systems/coins.js` JSON vs `src/bot777/database/db.js` SQLite). Conflicts with desired end-state (one wallet) and creates user confusion/duplication. Needs explicit product decision.

### Medium

6. **Command prefix parser has suspicious punctuation stripping** (`src/commands/index.js:68`): `cleanToken` removes `[.,OO;!?]` (contains `O` chars, likely mojibake) rather than intended Arabic/ASCII punctuation only. Can mis-handle some names unexpectedly.
7. **Cooldown is consumed before command arg validation succeeds** (`src/commands/index.js:106-124`): `hit()` happens before `command.run()`; bad usage still burns cooldown (UX issue, not security).
8. **Unknown prefixed command replies "Unknown command!"** (`src/commands/index.js:86-93`) — noisy in active chats; may be intentional, but worth confirming.
9. **Interaction router swallows handler errors after logging** (`src/events/interactionCreate.js:34-37`) and has no global per-user/component rate limit; heavy button spam can hit CPU/Discord limits.
10. **Ticket lifecycle depends on in-memory timers** (`src/tickets/tickets.js` auto-close/remind/delete timers). Restart recovery exists for open/closed records (`cleanup`/reschedule methods), but behavior should be verified for missed windows and duplicate timers under rapid restarts.
11. **Maintenance cleanup missed some growth sources** (`src/utils/maintenance.js`): cleans staging/`.tmp`/`data/tmp`/backups/logs now, but does not cap `node_modules` cache, ffmpeg/yt-dlp external temp locations beyond configured temp dir, or large DB/log growth inside `data/` beyond backups. No disk-usage threshold alert.
12. **Music player queue-finished loop/failure path can spam retries/logs** (observed in host logs for failed SoundCloud resolve while looping). Needs bounded retry/backoff and auto-skip after N failures.
13. **`start.js` self-update fetches full zip each startup when enabled** and stores rollback copy in `data/.update-rollback` (disk cost). Also no checksum/signature verification of archive beyond structure/syntax checks.
14. **Config validation is partial** (`src/utils/config.js:12-70`): validates many snowflakes and embedStyle shape but not all runtime-critical IDs/channels/roles semantics; missing IDs can fail at feature use time.

### Low / hygiene

15. **Spec drift in docs/comments**: README/spec/history conflict with actual music/Node baseline; `CHAT-SUMMARY.md` is historical and can mislead.
16. **Some files contain mojibake/encoding artifacts in strings/comments** (seen in command text/UI around admin/welcome/tests), making audits and edits error-prone.
17. **`npm audit` required `cmd /c` on PowerShell execution-policy environments** (tooling friction only).
18. **No explicit schema version field in main JSON store** (spec requires schema version + migration path before schema changes).

## Proposed plan (Phase 2+), pending approval

### Phase 2 (stability/data safety first)

- Add `meta.schemaVersion` + migration helper in JSON store; backup before migrations.
- Add safe write helpers for counters (coins/xp/inventory/tickets stats) with per-key async mutex (in-process) to prevent lost updates.
- Add transaction log entries for coin/xp grants/removals (capped/rotated).
- Fix command token cleanup regex (`src/commands/index.js`) and add tests.
- Add disk/temp cleanup coverage for music temp paths and a startup size report (data/logs/tmp/backups).
- Add bounded retry/skip for music resolve/playback failure loops.
- Do **not** unify 777 + main economy yet; produce tradeoff note.

### Phase 3 (game engine foundation)

- New `src/games/` engine: session manager, namespaced custom IDs (`game:<gameId>:<sessionId>:<action>`), interaction router, 3s ack/defer rules, permissions/turn validation, timeout cleanup, restart-safe session state, idempotent reward function with daily cap.
- Shared reward path into existing JSON coins/XP only.
- First 3 games as slash commands under `/games`: Tic Tac Toe, Rock Paper Scissors, Math Challenge.

### Phase 4-6

- Remaining single-player games in data-driven modules (question banks in `data/games/` or `src/games/data/` with tests).
- Multiplayer games in 3-4 game batches.
- Tournaments for 1v1 games.

### Phase 7-10

- Moderation/AutoMod/tickets/community/progression per spec; settings via existing Settings layer.
- Performance/logging/health/docs.

### Phase 11

- Dashboard proposal only unless approved.

## Decisions needed from owner

1. Keep 777 SQLite economy separate for now? (recommended: yes; no merge without migration spec).
2. Approve Phase 2 scope/fixes above?
3. Confirm guild/channel IDs for future game features (none invented). New IDs should go in `config.json` empty + feature disabled until filled.
4. Confirm whether music system is now an intentional supported feature (code has it) despite old spec text saying removed.
5. For Orihost: confirm Node/start command/AUTO_UPDATE/disk+RAM limits and whether you want git-pull deploy or manual zip deploy.

## Session (2026-12-26) - Phase 2 stability (partial, safe fixes)

### Branch

- goaz/phase-2-stability (from goaz/phase-1-audit)

### Changes

- 60c47fd admin panel confirmation message (carried from phase 1 local change).
- 8e031dc maintenance cleans stale data/tmp files (approved during audit).
- e04db71 command parser trailing-punctuation cleanup hardened; JSON store now seeds meta.schemaVersion=1.
- 27237e2 music player stops repeated loop retries after 3 failed start attempts for same track (prevents log spam / restart loops on bad streams).

### Verified

-

ode scripts/check.js OK (199 files, 0 problems)
-

ode tests/run-tests.js OK (60/60)
-

ode tests/integration-flows.js OK (64/64)

### Not done yet (needs next phase/work)

- In-process mutex/idempotency for coins/xp/shop/ticket counters.
- Transaction log (capped) for coin/xp grants/removals.
- Disk-usage startup report/threshold warning.
- Broader music temp/cache caps.
- Full 777+main economy decision/migration (owner decision required).
- Game engine and all new /games features.
- AutoMod/moderation/community/progression/dashboard per spec.

### Phase 2 continued (safe)

- 33dec3 startup/maintenance logs storage usage (data/logs/assets/node_modules).
- 4fae194 hardened sqlite backup path handling.
- 419bbb7 persist schema version stamp for existing stores.

### Verification after phase 2 continued

-

ode scripts/check.js OK (199 files, 0 problems)
-

ode tests/run-tests.js OK (60/60)
-

ode tests/integration-flows.js OK (64/64) (last full run before this batch)

## Session (2026-12-26) - Phase 3 games (started)

### Branch

- goaz/phase-3-games (from goaz/phase-2-stability)

### Changes

- 76c296f Added minimal games engine + /games slash command (menu/play/profile/leaderboard) and first 3 games:
  - Tic Tac Toe (2 players, lobby, turn validation, timeout)
  - Rock Paper Scissors (2 players, best-of-3, hidden picks)
  - Math Challenge (solo, difficulty, 20s timeout)
  - Rewards: idempotent per session/user, daily cap, coins via existing Coins; XP best-effort via Levels.addXp if present.
  - Custom IDs namespaced as g:<game>:<sessionId>:<action>:...
- ebaa83e clear game engine timers on shutdown.

### Verified

-

ode scripts/check.js OK (200 files, 0 problems)
-

ode tests/run-tests.js OK (60/60)
-

ode tests/integration-flows.js OK (64/64) after updating slash-count expectations.

### Not verified on live Discord

- /games registration/visibility, button interactions, message edits, timeout behavior, permissions, reward persistence under real usage.

### Remaining

- Full Phase 3 hardening: restart resume/cancel persistence, outsider/turn tests, solo/abandon reward rules per spec, more robust session storage.
- Phase 4-10 features from spec.

### Phase 3/4 continued

- c083e3c Expanded /games single-player set: Math, Word Scramble, Reverse Word, True/False, Capital Quiz, Emoji Quiz, Missing Word, Number Sequence (+ existing TTT/RPS multiplayer). Menu buttons added.

### Verification

-

ode scripts/check.js OK (200 files, 0 problems)
-

ode tests/run-tests.js OK (60/60)
-

ode tests/integration-flows.js OK (64/64)

### Still not implemented from full spec (needs follow-up phases)

- Full 27-game catalog (remaining: Fastest Typing image mode, Flag/Logo image modes, Number Sorting interactive, Who Is It progressive clues, Memory Game grid, Roulette, Mafia, Auction, Hot Potato, Musical Chairs, Guess The Number, Hide and Seek, Imposter, Spy Game, Woodle).
- Tournaments, persistent restart-resume for active game sessions, full anti-farm/abandonment rules, rich per-game stats/history.
- Moderation/AutoMod full suite, tickets extensions, community features, progression/achievements dashboard.
- Economy merge decision (777 vs main coins).

### Economy merge (requested)

- 2860793 777 coin wallet bridged to main JSON coins store (single visible wallet for supported coin ops). One-time migration copies 777 balance only when main balance is empty. 777 non-coin data (animals/items/weapons/quests) remains in SQLite.
- Needs live verification (777 commands and main coins commands show same balance).
