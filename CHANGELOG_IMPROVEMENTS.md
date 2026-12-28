# Changelog: bad-word filter improvements

## Fixed

- Edited messages now go through the filter (previously only logged).
- Obfuscations now caught: letters stretched to 3+, spaced or dotted letters, fullwidth, zero-width characters, markdown inside a word, common leet (`b1tch`, `$hit`), Cyrillic/Greek look-alikes, Persian ک/ی.
- One message can create at most one bad-word warning (per running process).
- Custom emoji names, mention markup and URLs are no longer scanned.
- `لبوة` in neutral speech is no longer flagged.

## Added

- `/badwords allow` and `/badwords unallow` (admin only); `list` shows allowed entries.
- Config: `badwordsAllowlist`, `badwordsContextWords` (both optional).
- `tests/badwords.js` and a labelled corpus, included in `npm test`.

## Behaviour changes to check

- `لبوة` alone in a longer sentence now needs a cue (يا, انت, انتي, ابن, بنت, you) or a mention. Remove it from `badwordsContextWords` for the old behaviour.
- Links are skipped, so an insult typed inside a URL is not filtered.

## Compatibility and rollback

No database migration. `badwords.json` gains an optional `allow` array, only once you use `/badwords allow`. Rollback: revert the patch. Words and warnings are untouched; the old code ignores `allow` and drops it at its next word-list save.
