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

## Session (2026-12-27) - Phase 1: Automated Foundation (only this phase)

### Branch and baseline

- Branch: `goaz/phase-4-production-readiness` created once from `goaz/audit-fixes` at `3cb3c57` (no push, no merge, no GitHub settings changed).
- Baseline before edits: `npm ci` exit 0 (0 vulnerabilities); `npm run check` -> `checked 211 JavaScript files, 0 problem(s)`; `npm test` exit 0 (168/168 tests: unit 68, integration 65, economy bridge 3, artist-playlist 8, saved-playlists 6, security hardening 9, 777 atomicity 9); `node scripts/diagnose.js` -> 28 passed, 0 warnings, 0 failed; `npm audit --omit=dev` -> 0 vulnerabilities.
- Protected `data/` files: SHA-256 recorded for all 29 files before any work; verified byte-identical again at the end of Phase 1 (see note below about the existing music-log test side effect).

### Implemented (commits on the Phase 1 branch)

- `a5fbc08` chore: add eslint configuration - ESLint `10.17.0`, `@eslint/js` `10.0.1`, `globals` `17.15.1` (exact devDependencies) and `eslint.config.js` flat config for CommonJS/Node, `@eslint/js` recommended plus security rules (`no-eval`, `no-implied-eval`, `no-new-func`, `no-script-url`, `no-unsafe-optional-chaining`, `no-empty` with explanatory comments). Required rules kept enabled: `no-undef`, `no-unreachable`, `no-constant-condition`, `no-dupe-keys`, `no-unsafe-finally`, `no-prototype-builtins`. `npm run lint` = `eslint . --max-warnings=0`.
- `46285b9` fix: resolve eslint findings - all 112 findings fixed at root cause (unused imports/variables/dead code removed, real caught errors kept or narrowed, empty catches documented, duplicate `panel` key in music config removed because the later normalized value already won, non-ASCII/control regex checks replaced with code-point checks, preserved error causes in `start.js`); no lint rules disabled, no `eslint-disable`, no silent catch added. `no-unused-vars` intentionally ignores only `_`-prefixed parameters/variables per existing repo convention.
- `a895558` chore: add prettier configuration - Prettier `3.10.3` exact, `.prettierrc.json` (`printWidth: 120`, `tabWidth: 2`, semicolons, single quotes, `trailingComma: all`, LF line endings), `.prettierignore` (generated/vendor/data/local files), `.gitattributes` (`* text=auto eol=lf`), scripts `format` and `format:check`.
- `ae91cac` style: format existing codebase - isolated formatting-only commit (147 files changed), no logic changes; `npm run format:check` passes.
- `713db9a` chore: add jsdoc and type checking - TypeScript `5.9.3` and `@types/node` `22.20.8` exact, `tsconfig.json` (`allowJs`/`checkJs`, `noEmit`, CommonJS, `strict`, Node types), `npm run typecheck`. Documented Phase 1 scope in `README.md` and `tsconfig.json`: `src/utils/permissions.js`, `src/utils/config.js`, `src/utils/token.js`, `src/utils/errors.js`, `src/utils/cooldown.js`. JSDoc only, no `any` annotations, no `@ts-ignore`/`@ts-nocheck`.
- `bf8cb2a` ci: add secure cross-platform workflow - `.github/workflows/ci.yml` on `push` and `pull_request`, `permissions: contents: read`, no `pull_request_target`, Actions pinned by full commit SHA (`actions/checkout` v4.4.0 `11d5960a326750d5838078e36cf38b85af677262`, `actions/setup-node` v4.4.0 `49933ea5288caeca8642d1e84afbd3f7d6820020`), matrix `ubuntu-latest` + `windows-latest` x Node `22.13.0` (minimum) + `22.x`, `npm ci`, `npm run check`, `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test`, `npm audit --omit=dev`; separate full-history (`fetch-depth: 0`) Gitleaks `8.30.1` linux binary download with SHA-256 check (`551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb`), `--redact`, report kept in `RUNNER_TEMP` (not uploaded) and only rule/file/line/commit locations printed on failure.
- `98acaf3` ci: configure dependabot - `.github/dependabot.yml` weekly updates for npm (limit 5) and GitHub Actions (limit 3), `semver-major` updates ignored for all packages (including `discord.js` v14 kept intentional); no auto-merge or auto major updates.
- `f34aef6` docs: document dependency update process - README section: read changelog/release notes and confirm Node >= 22.13 / discord.js v14 / CommonJS compatibility, apply update (exact pins for tooling), review `package.json` + `package-lock.json` diff (lockfile v3, integrity, engines), `npm ci`, run check/lint/format:check/typecheck/test/audit/diagnose, review diff and CI (including secret scan) before merge.

### Final verification (local, actual results)

- `npm ci` exit 0; lockfile v3; root deps/devDeps match `package.json`; engines `>=22.13.0` consistent; 0 vulnerabilities; clean tree after install.
- `npm run check` -> `checked 212 JavaScript files, 0 problem(s)` (exit 0).
- `npm run lint` -> exit 0, 0 errors / 0 warnings.
- `npm run format:check` -> `All matched files use Prettier code style!` (exit 0).
- `npm run typecheck` -> exit 0, no diagnostics (strict checkJs on the 5 documented files).
- `npm test` -> all suites pass: unit 68/68, integration 65/65, economy bridge 3/3, artist-playlist 8/8, saved-playlists 6/6, security hardening 9/9, 777 atomicity 9/9 (total 168/168).
- `npm audit --omit=dev` -> `found 0 vulnerabilities` (exit 0).
- `node scripts/diagnose.js` -> `diagnose: 28 passed, 0 warning(s), 0 failed` (exit 0).
- Local secret scan with Gitleaks `8.30.1` (Windows release zip SHA-256 verified `d29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e`): full history `--all`, redacted, report kept in temp -> no leaks found.
- Protected `data/` files: all 29 SHA-256 values match the pre-phase baseline at the end of Phase 1. Note: the existing test harness (`tests/helpers/mocks.js` builds the app with `rootDir: ROOT`) makes `npm test` append to ignored `data/music-logs/bot-2026-12-27.log`; the appended 189,210 bytes from this session's test runs were trimmed back and the file hash was verified equal to the pre-phase baseline. No other `data/` file was touched.

### CI and live status

- GitHub Actions CI: **GREEN** on `goaz/phase-4-production-readiness` at `66648ff` - run `52132407445`, all 5 jobs passed (Node 22.13.0 + 22.x on ubuntu-latest and windows-latest, plus full-history Gitleaks scan). Branch was pushed to `origin`; no PR, merge, branch protection or repo settings changed. (The same commands were also executed locally.)
- Live Discord / voice / Spotify verification: **NOT FULLY LIVE-VERIFIED**; no real token was used, no bot process was started (`start.js` not run), and no production restore/deploy drill was performed.

### Not done in Phase 1 (intentionally left for later phases / owner decisions)

- Phase 2+ items: log rotation/retention policy work, health checks, graceful shutdown wiring, webhook alerts, restore drill, live verification pack, updater trust policy/default branch and signature enforcement (pending owner approval), coverage/c8, load/soak tests, file splitting, runbook, permission matrix, config reference, setup guide, changelog/SemVer, UX unification.
- No Node/discord.js version changes, no ESM/TypeScript conversion, no `data/` production changes, no Phase 1 commits pushed or merged.

## Session (2026-12-28) - Hosting disk filling fix

### Root causes found

- Every yt-dlp run is a PyInstaller one-file binary that unpacks itself into `TMPDIR`. The bot SIGKILLs
  yt-dlp on every skip/stop/leave and on search timeouts, leaving `_MEI*` extraction folders behind. They were
  only swept at startup, so they piled up at runtime while the bot stayed online; maintenance `data/tmp`
  cleanup removed files only and skipped directories.
- Daily music log files were pruned only when one file reached the 2 MB rotation size; quiet days accumulated
  files, and maintenance never capped `data/music-logs`.
- Update rollback copies (`data/.update-rollback`) stayed on disk after a successful boot or rollback.
- No automatic breakdown of what filled `data/` and no free-space warning in the periodic storage log.

### Implemented

- `src/musicbot/ensureYtDlp.js`: per-child `ytdlp-*` temp dirs (`makeProcessTmp`/`removeTmpDir`/`envWithTmp`),
  age-gated `cleanTmpDir` that also recognizes `ytdlp-*` plus legacy `_MEI*`, and isolated temp dirs for
  `--version` probes.
- `src/musicbot/utils/process.js` + `src/musicbot/music/sources/youtube.js`: `runCommand` and `startProcess`
  accept `tmpRoot`, give yt-dlp a private `TMPDIR`, and remove it on exit/error/timeout kill; all yt-dlp
  search/resolve/stream/health calls pass `tmpRoot`, so skipped songs no longer leak extraction folders.
- `src/musicbot/utils/logger.js`: prunes to 5 log files on the first write of each day (reserving a slot for
  the active file) and protects the active file during rotation pruning.
- `src/utils/maintenance.js`: `data/tmp` cleanup removes stale directories too; sweeps stale system-tmp
  `ytdlp-*`/`_MEI*`; caps `data/music-logs`; keeps newest 2 `.corrupt-*` copies per file; removes stale
  `.update-rollback` when no update boot is pending; storage stats now break down backups/musicLogs/tmp and
  report free MB.
- `index.js`: `[storage]` log includes breakdown + free MB and warns under 100 MB; startup/6h maintenance.
- `start.js`: `clearPendingBoot` (successful login or rollback) removes `data/.update-rollback`.
- `README.md`: new "Hosting disk hygiene" section with automatic limits and deploy-time cleanup (`npm cache
clean --force`, remove uploaded archives, avoid Windows `node_modules`).
- Tests added: yt-dlp temp-dir cleanup after normal exit/timeout/SIGKILL stream, maintenance dir/log/corrupt/
  rollback cleanup + pending-boot preservation, daily logger prune, rollback dir removal after boot/rollback.

### Verification

- `npm run check` -> 212 files, 0 problems.
- `npm run lint` -> 0 errors/warnings; `npm run format:check` pass; `npm run typecheck` pass.
- `npm test` -> 172/172 passed (unit 72, integration 65, economy 3, artist-playlist 8, saved-playlists 6,
  security 9, 777 atomicity 9).
- Protected `data/` (29 files) restored byte-identically after tests from a temp snapshot and verified with
  SHA-256 against the pre-session baseline (`data_match=True`); `badwords.json` hash unchanged.
