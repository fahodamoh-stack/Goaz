# Goaz audit: BEFORE (main @ 5bd8632, 2026-12-28)

Method: scores are reviewer judgement (0-100) based on the code paths read and the commands run. Overall = unweighted mean of the 15 categories. Modules not read line by line (music, tickets, temp voice, games, 777, backup, levels, most slash commands) are judged only by their existing tests and static checks.

## Baseline checks (executed)

`npm test` passed (unit 73/73, integration 66/66, economy 3/3, artist 8/8, playlists 6/6, security 9/9, atomicity 9/9). `check` (212 files, 0 problems), `lint`, `typecheck`, `format:check` passed. `npm audit`: 0 vulnerabilities. No real Discord connection was tested.

## Branches

| Branch                                                                                                   | Relation to main                                                            |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| main                                                                                                     | default; updater (`start.js`) tracks it                                     |
| goaz/phase-4-production-readiness                                                                        | identical                                                                   |
| goaz/audit-fixes, goaz/phase-3-games, feature/artist-playlist, feat/ui-identity, improve/goaz, bot-fixes | fully contained in main                                                     |
| music-worker-1..5                                                                                        | 16-17 own commits (audio-only worker config); old 190-line substring filter |
| dependabot x3                                                                                            | one dependency bump each, not merged                                        |

**High: the tip of main merged two unrelated histories and kept one tree only.** Commit 5bd8632 has the same tree as its first parent (586edd3). Changes unique to the second parent (0f33d79) are absent, including parts of `welcome.js` (role-based chat message), and differences in `general.js`, forum, logs and reaction roles. Some may be superseded. This needs an owner's review; nothing was restored.

## Message flow

`index.js` -> `registerEvents` (guarded against double registration) -> `messageCreate.execute` -> ticket activity -> badword filter -> anti-spam -> relay -> stats/partner/AFK/ID mentions -> rank/play/777/commands -> XP/auto emoji. Filter hit: delete -> `addWarning` (store `warnings.<guild>.<user>`, shared with manual warns) -> DM -> timeout 1 min at total 2 -> log. Words live in `badwords.json`. No AI moderation exists.

## Confirmed BadWords findings (reproduced with a probe script)

| Severity | Finding                                                                                                                                                                                                                                         | Evidence                                           |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| High     | Editing a message is never filtered                                                                                                                                                                                                             | `memberAndGuildEvents.js`: MessageUpdate only logs |
| High     | Stretched, spaced, dotted, fullwidth, zero-width, leet, Cyrillic look-alike and Persian-letter spellings pass                                                                                                                                   | `normalizeText`, `tokenizeText`                    |
| Medium   | `لبوة` (lioness) is flagged in neutral speech; no context handling                                                                                                                                                                              | `findBadWord`                                      |
| Medium   | `كسى` normalizes to the insult `كسي`                                                                                                                                                                                                            | `ى -> ي`                                           |
| Medium   | No allow list                                                                                                                                                                                                                                   | `badwords.js`                                      |
| Medium   | Custom emoji names and URL paths are scanned as words                                                                                                                                                                                           | `findBadWord`                                      |
| Low      | No per-message dedupe; a redelivered event can warn twice (not observed live)                                                                                                                                                                   | `handleBadWordMessage`                             |
| Info     | `Galaxy` is NOT flagged on main. Substring matching existed in older code (worker branches and the other history); an outdated deployment is a possible cause, as is a custom entry in the live `badwords.json`, which is not in the repository |                                                    |
| Info     | Default list is Arabic only; English is caught only if an admin adds words                                                                                                                                                                      | `config.json`                                      |

Measured with `tests/fixtures/badwords-corpus.js` (defaults + 4 English test words):

| Set          |  TP |  FP |  FN |  TN | Precision | Recall | Accuracy |
| ------------ | --: | --: | --: | --: | --------: | -----: | -------: |
| Corpus (62)  |  22 |   4 |  12 |  24 |     84.6% |  64.7% |    74.2% |
| Holdout (34) |   6 |   0 |  10 |  18 |      100% |  37.5% |    70.6% |

## Scores

| Category                  | Score | Current state, problem, severity, evidence, recommendation                                                                                                                                     |
| ------------------------- | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture              |    68 | Modular `src/` with app context. Medium: very large files (`tickets.js` 1518 lines, `tempVoice.js` 1117), two config.json files, unreviewed history merge. Split gradually; reconcile history. |
| Stability                 |    75 | Guarded handlers, crash guard, atomic writes, tests pass. Medium: merge may have reverted fixes. Review 0f33d79.                                                                               |
| BadWords accuracy         |    55 | Token matching works. High: edits and obfuscation bypass.                                                                                                                                      |
| Arabic processing         |    60 | Diacritics, tatweel, alef, prefixes. Medium: no stretch, Persian letters, context.                                                                                                             |
| English processing        |    30 | Lowercasing only. High: no obfuscation handling, no default words.                                                                                                                             |
| False-positive prevention |    70 | Boundaries good. Medium: لبوة, emoji names, URLs; no allow list.                                                                                                                               |
| False-negative prevention |    35 | See recall above. High.                                                                                                                                                                        |
| Warning system            |    68 | One warning per create event, history persisted. Medium: edit bypass, no dedupe. Total >= 3 only logs (deliberate per code comment).                                                           |
| Anti-Spam                 |    45 | `antiSpam.js` deletes 5 identical messages in 60 s. Medium: no rate flood or link rule exists; deletes silently. Add only if wanted.                                                           |
| Performance               |    75 | Cached word normalization, debounced store, memory logging. Low.                                                                                                                               |
| Database reliability      |    75 | JSON store, temp+rename, backups. Low/Medium: debounce window can lose the last writes on hard kill.                                                                                           |
| Error handling            |    75 | `warn` helper, per-handler catch. Low: some silent catches.                                                                                                                                    |
| Security                  |    75 | Token validation, SSRF guard, admin checks on /badwords, updater pinning optional. Medium: auto-update from a moving branch unless pinned.                                                     |
| Maintainability           |    65 | ESLint/Prettier/tsc pass. Medium: large files, stale docs possible.                                                                                                                            |
| Testing                   |    70 | Broad custom suites. Medium: filter has no labelled corpus, no coverage measurement.                                                                                                           |

**Overall: 63/100**
