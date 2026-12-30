# Goaz Phase 2 Audit (independent verification)

Date: 2026-12-28 (local)  
Branch / HEAD: `main` @ `e87676e` (`Badwords: filter edits, resist obfuscation, add allow list and context rules`)  
Scope: Phase 2 follow-up only (no rebuild, no unrelated refactors). No commit/push/merge performed.

## Evidence collected

- Git state verified: `git status --short` clean before Phase 2 edits; history inspected with explicit commits (`5bd8632`, `5bd8632^1=586edd3`, `5bd8632^2=0f33d79`, `e87676e`).
- Commands run (after Phase 2 code edits, before final restore): `node tests/badwords.js` (pass), `node tests/badwords-phase2.js` (pass), `npm.cmd test` (all suites passed; see run log), `npm.cmd run check`, `npm.cmd run lint`, `npm.cmd run format:check` (initially flagged 3 touched files, fixed with Prettier), `npm.cmd run typecheck`, `npm.cmd audit --omit=dev` (0 vulnerabilities).
- Data safety: `data/` (25 files) and `badwords.json` were copied to `%TEMP%` before test runs that can mutate runtime state, then restored and verified byte-identical by SHA-256 after runs. No production `data/` files were modified/deleted intentionally; no `.env` was read/printed/packaged.
- Live Discord / hosting panel: **not tested** (no credentials/panel access). Claims below are code/test evidence only.

## 1) Git history / "what was lost" investigation

### What the merge was

- `5bd8632` is a merge commit: parent 1 = `586edd3` (main line), parent 2 = `0f33d79` (older local history line). The merge used `-s ours` (per checkpoint/commit intent), so the resulting tree came from `586edd3` while preserving both histories.

### Comparison (evidence)

- `0f33d79..e87676e` (current main vs old line tip): 229 files changed, 31736 insertions, 2193 deletions.
- Deletions in `0f33d79 -> 3369d1c` were only: `src/commands/moderationCommands.js`, `src/slash/index.js`, `src/systems/badwords.js` (before later Phase 1 re-additions/fixes on main).
- Files present in `0f33d79` tree but absent from `586edd3` tree: only Phase 1/2 audit artifacts added later on main (`AUDIT_AFTER.md`, `AUDIT_BEFORE.md`, `CHANGELOG_IMPROVEMENTS.md`, `src/systems/badwordsMatch.js`, tests) — i.e. not lost product code.
- Spot checks of historically suspicious areas:
  - `src/welcome/welcome.js`: old 0f33d79 role-based plain chat welcome was superseded by newer V2 card / welcome-back / GIF fallback / autorole safety logic already on main. **Superseded, not missing.**
  - `src/commands/general.js`: present; `avatar`/`say`/booster claim behavior exists (refactored).
  - `src/systems/forum.js`: present; thanks + post-count + emoji logic exists.
  - `src/logs/events.js`: present; expanded/refactored (includes bulk-delete/transcript handling). Old deletions are part of refactor, not missing logging subsystem.
  - `src/reactionRoles/*`: present; panel sweep/duplicate handling exists (`sweepDuplicatePanels` used by reaction roles/games/picture panels).
  - `src/bot777/commands/utility/help.js` exists (`777help`/help command) and `emojicheck.js` exists.
  - Voice-only mode exists (`GLORY_VOICE_ONLY` handling in `index.js`/events/app).

### Verdict

- **No confirmed missing product feature/file from the 0f33d79 line was found.** Differences are mostly intentional evolution/refactor after that line (music removal/native changes, moderation redesign, welcome redesign, logs refactor, package updates, Phase 1 fixes). Any claim that "everything was lost" is not supported by file/feature evidence; the real risk was historical divergence, which is already reconciled by the merge commit.

## 2) BadWords Phase 2 (confirmed issues fixed)

### Confirmed issues before this phase

- `كسى الثلج الجبل` was a false positive because normalization folded `ى` -> `ي` (`badwordsMatch.normalizeText`), making `كسى` look like `كسي`. Confirmed by probe.
- Arabic suffix/plural forms were missed (`كسمكم`, `خولات`, broken plural `شراميط`). Confirmed by probe/corpus.
- English obfuscation missed `fuuck` (single-letter stretch to double) and `a$$`/`@ss` in short tokens because leet conversion required 2 Latin letters. Confirmed by probe.
- Curated Arabizi evasions were not detected (`kosomak`, `ya 5awal`, `yala3n dinak`, etc.). Confirmed by probe.
- Badword message dedupe was in-memory only (`_badwordHandled` Set) — restart/race could duplicate warnings. Confirmed by code.
- `badwords.json` allow list could be dropped by older writer that rewrites only `{seeded,words}`; `changeAllowed()` also did not preserve unknown fields. Confirmed by code.
- Invalid config entries for allow/context arrays could throw in matching. Confirmed by code review.

### Fixes implemented (minimal)

- `src/systems/badwordsMatch.js`
  - Kept conservative Arabic normalization but **stopped folding `ى` to `ي`** (fixes `كسى` FP) while still folding tatweel/diacritics/presentation forms and Persian kaf/yeh.
  - Added safe Arabic suffix stripping for token forms (plural/possessive/common suffixes) and stored-form handling; added explicit Arabic broken-plural alias map for common insults (`شراميط`, `خولات/خوال`, `قحاب`, etc.) only when base word is stored.
  - Improved stretch detection to allow single->double stretch for Arabic and 4+ Latin words (catches `fuuck`/`biiitch`) while keeping short-English guard (`assassin`/`class` remain safe).
  - Improved leet handling for tokens with leet runs touching Latin letters and for short 1-letter+symbols cases like `a$$`/`$hit`.
  - Added **curated Arabizi** word/phrase alias maps (explicit only; no aggressive transliteration; ambiguous `nick/nik` not mapped to `نيك`).
  - Kept context handling (`لبوة`) and added `انتى/انتوا/ya` cues; fixed targeted check to use token objects.
- `src/systems/badwords.js`
  - Preserves unknown fields in `badwords.json` when saving; stores allow list in main file and mirrors to `badwords.json.allow` sidecar for compatibility recovery.
  - Loads sidecar allow list when main file lacks `allow` (old-writer case); sanitizes allow/config entries.
  - Added persistent message-claim mechanism (`badword-handled.json` near store, atomic JSON + lock + TTL cleanup + in-memory fast path). `releaseClaim()` on failed delete.
  - Added disk-refresh before mutating badwords/allow lists to reduce cross-process overwrite risk.
  - Invalid config `badwordsAllowlist`/`badwordsContextWords` entries are ignored safely.
- `src/slash/index.js`
  - Returns explicit failure message when badwords file cannot be saved on `/badwords add`.

## 3) BadWords measurement (repeatable)

### Independent corpus (Phase 2)

- Corpus: 56 labeled cases (32 should-match, 24 should-not-match), defined in `tests/badwords-phase2.js` (independent from `tests/fixtures/badwords-corpus.js`).
- Result: **TP=32, TN=24, FP=0, FN=0, Accuracy=100.00%** (for this corpus).

### Existing corpus

- `tests/badwords.js`: **19/19 pass** (includes known FP case `كسى الثلج الجبل` as expected-safe).

### Micro-benchmark (same machine, same message set, 5 loops x 4000 messages = 20000 checks)

- Before (`HEAD:e87676e` matcher): 529.32 ms, 6160 hits.
- After (Phase 2 matcher): 1597.86 ms, 11000 hits.
- Notes: not apples-to-apples quality; "after" detects additional true positives (Arabic plurals/Arabizi/obfuscation). Cost remains ~0.08 ms/message in this benchmark; acceptable for Discord message filtering.

## 4) Broader module review (manual, focused)

Subagents for broad audit failed due model limit; I performed a focused manual read of high-risk areas (`antiSpam`, `tickets`, `tempVoice`, `interactionCreate`, `slash` handlers, `store/backups`).

- **AntiSpam (`src/systems/antiSpam.js`)**: no confirmed high-value bug found. In-memory windowed duplicate detection is simple but bounded.
- **Tickets (`src/tickets/tickets.js`)**: no confirmed high-value bug fixed. Has per-user open lock and timer cleanup paths; deeper race testing not possible without live Discord.
- **TempVoice (`src/systems/tempVoice.js`)**: no confirmed high-value bug fixed. Uses per-room locks; live voice behavior not testable.
- **Slash/interaction auth**: checked representative handlers; admin/manager checks present on audited sensitive commands (`/add`, `/badwords`, `/off|on badwords`, `/all`, confirm buttons). No new missing-auth issue confirmed.
- **Backups/store**: no new confirmed issue fixed; existing atomic/temp+rename patterns retained.

## 5) Tests / checks run

- `node tests/badwords.js` => 19/19 pass.
- `node tests/badwords-phase2.js` => 13/13 pass.
- `npm.cmd test` => all configured suites passed (unit 73/73, badwords 19/19, integration 66/66, economy 3/3, artist 8/8, playlists 6/6, security 9/9, 777 atomicity 9/9).
- `npm.cmd run check` => 216 JS files, 0 problems.
- `npm.cmd run lint` => pass.
- `npm.cmd run format:check` => pass after formatting touched files.
- `npm.cmd run typecheck` => pass.
- `npm.cmd audit --omit=dev` => 0 vulnerabilities.

## 6) Remaining risks / not tested

- No live Discord test (real message delete/warn/timeout/permissions/latency, slash registration, voice/music runtime).
- No hosting panel test.
- BadWords is still deterministic rule-based (not ML). New Arabizi coverage is curated/explicit by design; unknown transliterations may still evade.
- Persistent badword-claim file is new runtime state (`data/badword-handled.json` when store is under `data/`); it is not one of the protected pre-existing prod files and is ignored by `.gitignore` via `data/`.
- Full npm test mutated runtime state during run; restored from backup and verified SHA-256 match.
