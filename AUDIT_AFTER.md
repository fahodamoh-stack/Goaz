# Goaz audit: AFTER

Same categories and method as AUDIT_BEFORE.md (reviewer judgement, unweighted mean). Changes are uncommitted on top of main @ 5bd8632.

| Category                  | Before |  After | Difference |
| ------------------------- | -----: | -----: | ---------: |
| Architecture              |     68 |     69 |         +1 |
| Stability                 |     75 |     75 |          0 |
| BadWords accuracy         |     55 |     76 |        +21 |
| Arabic processing         |     60 |     74 |        +14 |
| English processing        |     30 |     55 |        +25 |
| False-positive prevention |     70 |     82 |        +12 |
| False-negative prevention |     35 |     62 |        +27 |
| Warning system            |     68 |     80 |        +12 |
| Anti-Spam                 |     45 |     45 |          0 |
| Performance               |     75 |     74 |         -1 |
| Database reliability      |     75 |     75 |          0 |
| Error handling            |     75 |     75 |          0 |
| Security                  |     75 |     75 |          0 |
| Maintainability           |     65 |     68 |         +3 |
| Testing coverage          |     70 |     76 |         +6 |
| **Overall**               | **63** | **71** |     **+8** |

## Filter measurements

| Set          |        |  TP |  FP |  FN |  TN | Precision | Recall | Accuracy |
| ------------ | ------ | --: | --: | --: | --: | --------: | -----: | -------: |
| Corpus (62)  | before |  22 |   4 |  12 |  24 |     84.6% |  64.7% |    74.2% |
|              | after  |  34 |   1 |   0 |  27 |     97.1% |   100% |    98.4% |
| Holdout (34) | before |   6 |   0 |  10 |  18 |      100% |  37.5% |    70.6% |
|              | after  |  10 |   0 |   6 |  18 |      100% |  62.5% |    82.4% |

The code was built against the corpus, so its numbers are optimistic. The holdout was not tuned against, but the same author wrote it, so it is not an independent test. Neither is real server traffic.

## Executed

Passed: `npm test` (unit 73/73, badwords 19/19, integration 66/66, economy 3/3, artist 8/8, playlists 6/6, security 9/9, atomicity 9/9), `check`, `lint`, `typecheck`, `format:check`, `npm audit` (0). Startup without a token stops with the expected token message (config validation passed).

Not tested / blocked (no token or server): Discord login, slash command registration, real message and edit events, timeouts and DMs, voice and music.

Speed: matching a short message went from about 0.01 ms to about 0.08 ms.

## Files changed

| File                                                   | Why                              |
| ------------------------------------------------------ | -------------------------------- |
| `src/systems/badwordsMatch.js` (new)                   | normalization and matching       |
| `src/systems/badwords.js`                              | allow list, dedupe, edit handler |
| `src/events/memberAndGuildEvents.js`                   | filter edited messages           |
| `src/slash/index.js`                                   | allow/unallow subcommands        |
| `src/utils/config.js`, `config.json`                   | two optional keys                |
| `tests/badwords.js`, `tests/fixtures/`, `package.json` | tests                            |
| `docs/COMMANDS.md`, audit and changelog files          | documentation                    |

No dependencies added or removed.

## Remaining problems and limitations

- **High:** the history merge at the tip of main discarded one side's changes; an owner should review 0f33d79.
- Misses: two-letter stretches (`fuuck`), suffixes and plurals (`كسمكم`, `خولات`, `bitches`), `a$$`, Arabizi, and anything not in the list. Add important forms with `/badwords add`.
- `كسى` (clothed) is still flagged, because ى is commonly typed for ي. `/badwords allow` can protect a specific phrase.
- Context handling is a small heuristic for listed words only. Explicit words are still removed in quotes and discussion, since exempting quotes would be an easy bypass.
- `نيك` also transliterates the name Nick. Add it to `badwordsContextWords` if that matters (this weakens detection).
- Dedupe does not span restarts or two bot processes.
- Text in images, nicknames and attachments is not checked.
- Anti-link and rate-based anti-flood rules do not exist; none were added.
- Music, tickets, temp voice, games, 777, backup and levels were not audited line by line.

## Recommended next steps

Review the discarded history; try this on a test server; add real false positives and misses to the corpus; pin `GLORY_UPDATE_COMMIT` in production.
