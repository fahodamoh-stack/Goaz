# CHANGELOG_PHASE2

Date: 2026-12-28  
Base: `e87676e` (main)  
Status: **uncommitted Phase 2 changes** (no commit/push/merge/deploy)

## Changed files

- `src/systems/badwordsMatch.js`
- `src/systems/badwords.js`
- `src/slash/index.js`
- `tests/badwords-phase2.js` (new)
- `AUDIT_PHASE2.md` (new)
- `CHANGELOG_PHASE2.md` (new)
- `AUDIT_FINAL.md` (new)

## BadWords accuracy / safety fixes

1. **False positive fix (Arabic):** normalization no longer folds `ى` into `ي`, preventing `كسى` from matching `كسي` while keeping other normalization (diacritics/tatweel/presentation forms/Persian kaf-yeh) intact.
2. **Arabic variants:** added safe suffix/plural handling (`كسمكم`, `خولات`, possessive/plural endings) and explicit broken-plural aliases for common insult forms (`شراميط`, etc.) only when the base word exists.
3. **English obfuscation:** improved stretch detection for single->double repeats in longer words (`fuuck`, `biiitch`) and improved leet handling for short symbol-heavy tokens (`a$$`, `@ss`, `$hit`) without reviving unsafe substring matches.
4. **Arabizi (curated):** added explicit Arabizi word/phrase aliases for common insults (`kosomak`, `ya 5awal`, `yala3n dinak`, ...). No aggressive transliteration; ambiguous names like `Nick` are not mapped.
5. **Context/compatibility:** context-word targeting preserved; invalid config allow/context entries are ignored safely; `الbadword`-style prefix case remains supported.

## Reliability / persistence fixes

1. **Persistent duplicate-warning claim:** badword message claims are persisted atomically (`badword-handled.json`, lock + TTL cleanup + in-memory fast path) so restart/concurrent delivery cannot create a second warning for the same message ID.
2. **Failed delete rollback:** claim is released if message deletion fails, allowing a later retry.
3. **Allow-list compatibility:** `badwords.json` writes preserve unknown fields and mirror `allow` to `badwords.json.allow`; loader recovers allow list when an older writer drops it from the main file.
4. **Safer mutation:** badwords/allow mutations refresh from disk before writing and return a clear failure when the file cannot be saved; `/badwords add` reports save failure.

## Regression tests added

- `tests/badwords-phase2.js` (13 tests):
  - independent 56-case corpus with TP/TN/FP/FN/accuracy output
  - `كسى` vs `كسي` regression
  - Arabic suffix/plural/broken-plural cases
  - English obfuscation (`fuuck`, `a$$`, `b1tch`) and safe-word negatives
  - conservative Arabizi matches/non-matches (`Nick` safe)
  - allow-list recovery after legacy file rewrite
  - invalid config entries safety
  - persistent claim across restart
  - concurrent claim single-winner
  - failed-delete retry after claim release
  - edited-message filter path

## Compatibility notes

- No command names removed; existing badwords commands still work.
- `badwords.json` schema remains backward-compatible (`seeded`, `words`, optional `allow`); unknown fields are preserved.
- A small sidecar file `badwords.json.allow` may be created next to `badwords.json` for compatibility with older deployed writers.
- A small runtime claim file `data/badword-handled.json` may be created (data dir is already runtime-ignored).

## Validation evidence

- `node tests/badwords.js` => 19/19 pass.
- `node tests/badwords-phase2.js` => 13/13 pass (56-case independent corpus: 0 FP / 0 FN; sample result only, not a general accuracy guarantee).
- `npm.cmd test` => pass (73+19+66+3+8+6+9+9).
- `npm.cmd run check/lint/typecheck/format:check` => pass.
- `npm.cmd audit --omit=dev` => 0 vulnerabilities.
- Data restore verified SHA-256-identical for `data/` and `badwords.json` after test runs.
