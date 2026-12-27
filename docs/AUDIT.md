# Glory / GOAZ audit (Phase 1)

Baseline recorded on `improve/goaz` at `a21cc05` (local Windows Node v26.13.1; host reported Node v25.9.0):

- `npm ci`: 38 packages, 0 vulnerabilities.
- `npm run check`: 190 JavaScript files, 0 problems.
- Unit tests: 42/42 passed.
- Integration tests: 52/52 passed.

The description in the master prompt was written against an older commit. **Code wins:** this
repository does contain an integrated music system (`src/musicbot/`, 18 slash commands + text
`play`), a `node:sqlite` games/economy module under `src/bot777/` (prefix `777`), and the Games
Panel in `src/systems/gamesPanel.js` is a **role panel**, not a mini-game engine. There is still no
mini-game engine (`src/games/` does not exist).

## Architecture notes

- **Entry points:** `index.js` validates config + token, creates the JSON `Store`, the discord.js
  client (intents: Guilds, GuildMembers, GuildMessages, MessageContent, GuildMessageReactions,
  GuildEmojisAndStickers, GuildModeration, GuildVoiceStates) and the app container, registers
  events, handles graceful shutdown. `start.js` is the Pterodactyl launcher: it currently downloads
  a GitHub branch zip on every boot into the live directory, then calls `index.js`.
- **App container:** `src/app.js` wires settings, assets, cooldowns, coins, levels, level-up, shop,
  tickets, reaction roles, games/picture/temp-voice panels, voice manager, text registry, and the
  music system. Tests construct the same container with in-memory mocks.
- **Persistence:** `src/database/store.js` is a JSON store (`data/milan-db.json`) with debounced
  atomic temp+rename saves and default-key merging. The 777 module owns a separate SQLite file
  `data/777.db` (WAL) via `node:sqlite` (fallback `better-sqlite3`, which is not a dependency).
- **Settings:** `src/utils/settings.js` resolves `settings.*` DB overrides over `config.json`
  (prefix, log/welcome channels, roles, autorole, voice channel, badwords/warn toggles, level
  system). Note `settings.guildId` reads `config.guildId` only (`'0'` => discover first guild).
- **Events:** registered once in `src/events/index.js`; events are in `src/events/*.js`,
  `memberAndGuildEvents.js` (joins/leaves/invites/guild/role/channel events), and `src/logs/events.js`
  routes log payloads to dedicated rooms created at startup by `ensureLogChannels` in the configured
  logs category.
- **Commands:** 45 text commands (`src/commands/*`) with permission/cooldown middleware in
  `src/commands/index.js`; 18 Glory slash commands (`src/slash/index.js`) + 18 music slash commands
  registered per guild at ready; 37 `777` commands loaded dynamically from `src/bot777/commands`.
  Full table: [`docs/COMMANDS.md`](COMMANDS.md).
- **Tickets:** single 825-line class `src/tickets/tickets.js`. Stores records in `tickets.<channelId>`
  (`channelId, channelName, guildId, userId, type, number, status, claimedBy, escalated, added,
createdAt, details, closedBy, closedAt`). Panels are saved in `messages.ticketPanel[Channel]`.
  Types/roles/labels come from hard-coded maps and `config.ticketOptions` + `config.buyBotId`.
- **Moderation/logging:** `src/moderation/*`, `src/logs/*` (house embed style via
  `src/utils/embedStyle.js`, 14 dedicated log room routes).
- **UI:** bootstrap embeds use `0x2b2d31`; the 777 module uses purple/green/red theme
  (`src/bot777/utils/embed.js`); `src/utils/embedStyle.js` normalises main-bot embeds. No unified
  theme module exists yet.

## Confirmed problems (verified in code)

### Tickets (`src/tickets/tickets.js`)

| #   | Problem                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Evidence                                                                  | Planned phase |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------- |
| T1  | Duplicate-ticket race: `open()` checks `findOpenFor` before `await interaction.deferReply()`, then creates the channel. Two fast selections both pass the check.                                                                                                                                                                                                                                                                                                 | lines 337-365; test with two concurrent `open` calls creates two channels | 2 / 3         |
| T2  | `close()` and `closeConfirm()` perform no permission check; any member in the channel can confirm a close.                                                                                                                                                                                                                                                                                                                                                       | lines 491-524 (only status check)                                         | 2 / 3         |
| T3  | Double confirm is not harmless: both calls pass the status check before `await interaction.update()` in `closeConfirm()`, then both call `performClose()`, double-logging and double-DMing.                                                                                                                                                                                                                                                                      | lines 511-524                                                             | 2 / 3         |
| T4  | `submitRemove()` accepts any snowflake from the modal, edits its overwrite, and only blocks the ticket owner. It accepts role IDs, the guild ID, staff roles and the bot.                                                                                                                                                                                                                                                                                        | lines 601-620                                                             | 2 / 3         |
| T5  | Transcripts fetch only the last 100 messages and only produce a plain `.txt` file.                                                                                                                                                                                                                                                                                                                                                                               | `generateTranscript` lines 431-443                                        | 2 / 3         |
| T6  | Restart during the delete delay loses the deletion timer; the closed ticket channel stays forever because `restoreExpiryTimers` only handles `status === 'open'`.                                                                                                                                                                                                                                                                                                | lines 466-479, 292-294; `deleteTimers` is memory-only                     | 2 / 3         |
| T7  | Auto-delete uses `createdAt` (creation time), not activity, so an active conversation is closed/deleted after `autoDeleteAfterHours` (4h).                                                                                                                                                                                                                                                                                                                       | lines 273-289, 296-323                                                    | 2 / 3         |
| T8  | With `deleteOnClose: true`, reopening is only possible during the 5s delete delay; after that the channel is deleted.                                                                                                                                                                                                                                                                                                                                            | lines 466-479, 526-550                                                    | 3             |
| T9  | Ticket types `support`/`buy_bot`/`partner` are hard-coded in `TYPE_KEYS`, panel options, button layout, staff-role selection, DM text, channel naming, and modal. `supportTeamRoleId` has a hard-coded role fallback `1565446860359868508`; `staffRoleFor('buy_bot')` returns `config.buyBotId` (currently `1563541870150164631`, distinct from `config.roles.admin` `1576700291892384065` — the prompt's "equals admin role" is no longer true in this config). | lines 24, 76-89, 173-184, 192, 207, 359, 389-392                          | 3             |
| T10 | `warningText()` uses `client.guilds.cache.first()` instead of the interaction's guild.                                                                                                                                                                                                                                                                                                                                                                           | lines 570-573                                                             | 2             |
| T11 | Ticket channels have no inactive reminder/auto-close, rating, notes, priority, lock/unlock, claim transfer, category settings, blacklist, or stats.                                                                                                                                                                                                                                                                                                              | whole file                                                                | 3 / 4         |

### Platform / safety

| #   | Problem                                                                                                                                                                                                                                                                                                                                                                              | Evidence                                                                   | Planned phase     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- | ----------------- |
| P1  | `package.json` declares `node >=18.17`, but `src/bot777/database/db.js` needs `node:sqlite` (Node 22.5+) or the undeclared `better-sqlite3`. On Node 18-22.4 the 777 module fails to load and logs `[777] module disabled`. Host Node v25.9.0 and local v26.13.1 have `node:sqlite`.                                                                                                 | `database/db.js` lines 6-34                                                | 2                 |
| P2  | `start.js` writes the downloaded zip directly over live code: no staging, no validation before overwrite, no delete of removed files, no previous-version snapshot/rollback, no commit/tag pin. Any partially written/failed update can corrupt the running tree.                                                                                                                    | `start.js` `selfUpdate()`                                                  | 2                 |
| P3  | Corrupt JSON DB is renamed and the bot starts from empty defaults with no attempt to recover a backup. There is no rotating backup of `data/milan-db.json` or `data/777.db`; `systems/backup.js` only covers roles/channels.                                                                                                                                                         | `store.js` lines 118-139                                                   | 2                 |
| P4  | `/rst` wipes all coins+levels immediately with no confirmation and no pre-action data backup. `/rec restore` can delete extra roles immediately with no confirmation and no pre-action snapshot. Text command `.rst` also exists.                                                                                                                                                    | `src/slash/index.js` lines 439-450, 505-522; `src/commands/admin.js` `rst` | 2                 |
| P5  | Two unrelated currencies: JSON `app.coins` in `coins.<guildId>.<userId>` (shop, level rewards, `.top`, `/add coins`, `gift`/`top` commands) and SQLite `cowoncy` in `data/777.db` (all `777` economy/animal commands). They never convert to each other; shop uses JSON coins, 777 shop/animals use cowoncy. Merging changes balances and needs owner approval.                      | `src/systems/coins.js`, `src/bot777/database/db.js`                        | awaiting approval |
| P6  | 777 money flows are not atomic across steps: `buy` deducts coins then adds item in separate transactions; `sell` removes animals then adds coins; `wheel` deducts price then runs prize in a separate transaction. A crash/throw between steps creates/loses value. Repeated button clicks on `give` can execute more than once (no busy guard before the async collector callback). | `777buy`, `777sell`, `777wheel`, `777give`                                 | 5                 |

### Security / hardening (detailed audit takes place in Phase 7)

| #   | Finding                                                                                                                                                                                | Evidence                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| S1  | User-supplied image URLs in shop and role-image flows are fetched server-side without blocking private/loopback/link-local addresses or redirects; size/time limits need verification. | `src/systems/shop.js`, `src/systems/roleImages.js` |
| S2  | `start.js` zip handling blocks `..` but not absolute/drive-root entry names or symlink-like modes; it also writes over the live tree (P2).                                             | `start.js`                                         |
| S3  | `777` is not linked to the main bot's permission helpers; its coin admin check uses a hard-coded role id duplicated in `src/bot777/config.js`.                                         | `src/bot777/utils/permissions.js`                  |
| S4  | Several slash admin actions lack `setDefaultMemberPermissions` in the definition; checks exist in handlers, but Discord-side visibility is not restricted.                             | `src/slash/index.js` definitions                   |
| S5  | Text `embed`/`say` user content must keep explicit `allowedMentions`; verify in Phase 7.                                                                                               | `src/commands/general.js`                          |

## Currency impact (needs owner decision before merging)

- Main bot currency (`app.coins`, JSON): earned from level rewards, daily stats/other main-bot
  systems; spent in the main role shop (`app.shop`), shown by `.top`, managed by `/add coins` and
  `.top`/owner commands. Stored as `coins.<guildId>.<userId>`.
- 777 currency (`cowoncy`, SQLite): earned via `777daily`, `777hunt`/`777animals`/`777sell`/
  `777wheel`, spent in `777shop`/`777buy`/`777weapon`/`777hunt`. Stored in `data/777.db`.
- Impact of merging: one balance would change what existing users own in one of the two shops,
  require a conversion rate/offset, migration in both directions, and updates to every 777 and main
  economy command. **No merging is performed without explicit approval.**

## Dashboard assessment (do not build without approval)

No dashboard exists. The bot runs on a shared Pterodactyl/Orihost container (512 MB RAM, 1 GB
disk) with no guaranteed extra public port, no HTTPS terminator, and no OAuth2 app credentials in
the repository. Adding a web dashboard would need a hosting/port/TLS plan, Discord OAuth2 setup,
session/CSRF handling, and memory for a second HTTP stack. Recommendation: do not build on the
current host without an approved hosting change; a static settings file or Discord commands remain
safer.
