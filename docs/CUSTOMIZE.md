# Customisation from slash commands (`/customize`), and what the audit found

Two jobs in one branch: give an admin one place to change what the bot says and
shows, and look for the gaps in the command surface that an admin would trip
over. Everything here applies on top of `7cbd803`.

## 1. `/customize` — one surface for the bot's words and looks

```
/customize view [area]                 every text of an area with its current value
/customize set <area> <key> <value>    change one text
/customize emoji <key> <emoji>         use one of the server's emoji where the bot shows its own
/customize reset [area] [key]          back to the default (whole server asks for a click first)
/customize language <auto|en|ar>       default language for the bot's text
/customize preview <area>              see the area exactly as it will look now
/customize tokens                      the tokens a text can carry
```

Admin only (`isAdmin`: server owner, protected owner id, Administrator /
ManageGuild, or the configured admin role). Nothing is stored per member.

### Areas and keys

| Area | Keys |
| --- | --- |
| welcome | message, returning, heading, greeting, rulesLine, chatLine, signature, roleButton, rulesButton, chatButton |
| tickets | panelTitle, panelText, placeholder, label.support, label.staff, label.female_verification, label.buy_bot, label.partner, created, closed, closedDelete |
| levels | heading, subtitle, embedTitle, photoPrompt |
| shop | panelTitle, button, bought |
| music | panelTitle, panelFooter |
| moderation | warnTitle, warnText, kickTitle, kickText, timeoutTitle, timeoutText, banTitle, banText |

Emoji keys are the bot's own set (`coins`, `shopRoles`, `caution`, `ticketSupport`,
`check`, ... from `config.json -> emojis`) plus the embed variants
(`info`, `success`, `error`, `warning`, `moderation`, `log`, `ticket`, `profile`,
`paginated`).

### How a value is chosen

1. the server's own override,
2. the variant for the chosen language (`en` / `ar`),
3. the text the bot shipped with.

`language auto` (the default) is the third step, so a server that never runs
`/customize` sees exactly what it saw before this branch. Every key carries a
built-in text, an English one and an Arabic one.

### Tokens

Texts carry tokens that are filled in when the bot sends the message:
`{user}`, `{user_name}`, `{server}`, `{channel}`, `{rules}`, `{chat}`, `{level}`,
`{role}`, `{price}`, `{balance}`, `{count}`, `{reason}`, `{duration}`, `{seconds}`,
`{emoji}`, `{page}`, `{total}`.

A text only accepts the tokens listed for it. `/customize set` refuses an
unknown token and names the ones that work, so a typo like `{levle}` cannot ship
as broken text. Empty text is refused too (use `reset`), and each key has its own
length cap (panel titles 256, texts 1000).

### Emoji

`/customize emoji coins <server emoji>` stores the emoji by id, so it survives a
rename. An emoji that is no longer in the server falls back to the bot's own
emoji instead of printing a raw id. A unicode emoji is accepted as-is. The four
embed variants are re-applied to the shared embed theme immediately, so a change
shows on the next card without a restart.

### What is wired to it

| Where | What it reads |
| --- | --- |
| `src/welcome/welcome.js` | chat line, returning line, card heading/greeting/rules/chat/signature lines, the three link-button labels |
| `src/tickets/tickets.js`, `src/tickets/types.js` | panel title and text, select placeholder, the five option labels, "ticket created", "ticket closed" + the delete note |
| `src/systems/levelUp.js` | card heading and subtitle, the fallback embed title, the "add photo" prompt, the coins/status emoji |
| `src/systems/shop.js`, `src/slash/index.js` | panel title, panel button label, the purchase confirmation |
| `src/musicbot/music/panel.js`, `src/musicbot/system.js` | music panel title and footer |
| `src/moderation/dmEmbeds.js` | warn / kick / timeout / ban DM title and body |

Storage: `settings.customization.guilds.<guildId>` in the bot's own database, so
it survives restarts, is included in the existing rotating backups, and two
servers on the same database keep separate names.

## 2. `/commands` — one list of everything

`/help` (the music command) listed only music commands; the bot's own slash and
prefix commands were invisible from Discord's own UI. `/commands` lists prefix
commands by category, the bot's slash commands and the music commands.

## 3. What the audit found

Fixed in this branch:

1. **No way to change any text from Discord.** Welcome lines, ticket panel text,
   option labels, level-up heading, shop title/button, music panel title and
   every moderation DM were hardcoded or `config.json`-only. → `/customize`.
2. **`/help` covered music only.** → `/commands` (prefix + slash + music).
3. **Welcome link buttons pinned one guild id** (`1539363168579747840`): on any
   other server the three buttons pointed at the wrong guild. → the buttons now
   use the guild the member joined, and their labels are customisable.
4. **`/gif` and `/pic` pinned channel ids** (`1583509729496404240`,
   `1583509751495532784`): the room could not be changed without editing code,
   and any other server was locked out of the commands entirely. → moved to
   `config.json -> channels.gifRoom` / `channels.pictureRoom` (same ids, so
   nothing changes on the current server), read through `settings.channel()`.
5. **`/warn on|off` answered in Arabic only** while the rest of the slash surface
   is English. → follows the `/customize language` setting.
6. **No autocomplete anywhere.** With 30+ customisable keys, typing one by hand
   is unusable. → the bot now answers autocomplete interactions at all
   (`interactionCreate`), and `/customize` suggests areas and keys.
7. **Level-up rewards read `config.emojis` directly**, so an emoji override would
   have missed the level card. → routed through the same resolver.
8. **`/customize reset` with no arguments wipes every text, emoji and language**
   — destructive and hard to undo. → a confirmation button, and only the member
   who ran the command can press it.

Listed, not changed (his call):

- **No slash equivalent for setup commands.** `/welcome` (channels), `/autorole`,
  `/setprefix`, `/rules`, `/panels`, `/tstats`, `/tblacklist` exist as prefix
  commands only. `/commands` now lists them, but if he wants slash-only
  administration these need a home.
- **`/shop list` is public.** The catalogue and prices are visible to every
  member; buying is guarded, but the price list is not.
- **Music `/help` still lists music only.** `/commands` covers the rest; adding a
  pointer line to `/help` is a one-line change if he wants it.
- **Prefix moderation commands** (`ban`, `كيك`, `تايم`, `وارن`, ...) have no slash
  twins. That is the existing design, not a regression.

## Tests

`tests/customize.js` (23 tests, added to `npm test`): the registry itself (every
key has builtin/en/ar and only declared tokens), defaults changing nothing,
set/render/persist across a restart, refusal of empty/unknown-token/over-long
text, language switching with overrides still winning, reset one key / one area
/ everything, emoji set + unicode + foreign-emoji refusal + deleted-emoji
fallback, the slash command (admin only, area mismatch, unknown key, view,
reset confirmation and its requester check, autocomplete), `/commands`, and each
wired surface: the welcome card and chat line, the ticket panel and option
labels, the shop panel and button, the level-up card, the moderation DM, the
music panel title/footer, and a custom emoji reaching the level card.

Full suite: 266 tests, 0 failures. Lint, prettier and `tsc --noEmit` clean.
