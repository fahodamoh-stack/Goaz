# Glory Bot

Discord bot (Node.js, discord.js v14, CommonJS) with an integrated music system (queue, artist/album/playlist
URLs, persistent saved playlists), the 777 SQLite economy/games module, plus moderation, role tools, welcome GIFs,
message relay, forum thanks, message-based levels with rank card, coins and shop, tickets, color reaction roles,
24/7 voice presence and routed logs.

## Install & run

```bash
cd glory-bot
npm install
cp .env.example .env      # then put your bot token in GLORY_BOT_TOKEN (never commit it)
npm start
```

Requirements: Node >= 22.13 (for the built-in `node:sqlite` used by the 777 database; the optional
`better-sqlite3` package is a fallback on older Node). The token is read only from `.env`; its shape
(3 dot-separated parts, length >= 50) is validated before login and it is never printed.

## Scripts

| Script                 | What it does                                                                                                                                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm start`            | Starts the bot (`node index.js`)                                                                                                                                                                                                                                                            |
| `npm run check`        | `node --check` on every JavaScript file + `config.json` validation                                                                                                                                                                                                                          |
| `npm test`             | Unit tests, integration flows, economy bridge, artist/playlist, saved-playlist, security hardening and 777 atomicity suites (`tests/run-tests.js`, `integration-flows.js`, `economy-bridge.js`, `artist-playlist.js`, `saved-playlists.js`, `security-hardening.js`, `bot777-atomicity.js`) |
| `npm run diagnose`     | Environment report: Node, dependencies, config, assets (magic bytes), fonts, canvas/GIF smoke test                                                                                                                                                                                          |
| `npm run samples`      | Regenerates the house-style sample cards in `docs/embed-samples.html` / `.json` (nothing is sent)                                                                                                                                                                                           |
| `npm run lint`         | ESLint 10 flat config (`eslint.config.js`): CommonJS + Node globals, recommended rules and security rules, zero warnings allowed                                                                                                                                                            |
| `npm run format:check` | Prettier check (`printWidth` 120, single quotes, trailing commas, LF line endings)                                                                                                                                                                                                          |
| `npm run typecheck`    | TypeScript `--noEmit` with `allowJs`/`checkJs` on the documented Phase 1 scope                                                                                                                                                                                                              |

### Type checking scope (Phase 1)

`npm run typecheck` runs `tsc --noEmit -p tsconfig.json` (CommonJS, strict, JSDoc types, no emit). The initial
scope is deliberately small and documented in `tsconfig.json`:

- `src/utils/permissions.js` - role/member authorization guards
- `src/utils/config.js` - `config.json` validation
- `src/utils/token.js` - token shape check
- `src/utils/errors.js` - Discord error helpers
- `src/utils/cooldown.js` - per-user command cooldowns

New or heavily edited critical files should be added to this list incrementally; files outside the scope are
still syntax-checked by `npm run check` and linted by `npm run lint`.

## Dependency updates

Runtime dependencies must stay compatible with Node >= 22.13 (CommonJS) and discord.js v14. Dependabot opens
weekly PRs for npm and GitHub Actions; major updates are intentionally ignored and handled manually. Tooling
devDependencies (`eslint`, `@eslint/js`, `globals`, `prettier`, `typescript`, `@types/node`) are pinned to exact
versions. To apply an update:

1. Read the package changelog / release notes and confirm Node >= 22.13, discord.js v14 and CommonJS compatibility.
2. Apply the update (for example `npm install --save-exact <package>@<version>` for pinned tooling, or check out
   the Dependabot branch).
3. Review the `package.json` and `package-lock.json` diff: lockfile version 3, integrity hashes, and no
   unexpected transitive, engine or platform-specific changes.
4. Run `npm ci` to verify a clean install from the lockfile.
5. Run `npm run check`, `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test`,
   `npm audit --omit=dev` and `node scripts/diagnose.js`.
6. Review the full diff and let CI (including the secret scan) pass before merge. Never auto-merge major upgrades;
   live Discord/voice verification remains manual.

## Music & saved playlists

The music system is mounted on the main client (`src/musicbot/system.js`) and shares the main JSON store.

- Slash commands: `/play` (song or playlist URL), `/queue`, `/nowplaying`, `/pause`, `/resume`, `/skip`,
  `/previous`, `/stop`, `/leave`, `/clear`, `/loop`, `/repeat`, `/shuffle`, `/move`, `/remove`, `/jump`,
  `/volume`, `/panel`, `/help`, `/artist` and `/playlist`.
- `/playlist` subcommands: `create`, `list`, `view [page]`, `add` (song search, track URL or playlist URL),
  `remove`, `clear`, `rename`, `delete`, `play` and `share <public:true|false>`. Each user may keep up to
  25 playlists of up to 500 tracks each. Names are unique per owner (case-insensitive), tracks with the same
  `source:id` are skipped as duplicates, and `view` is paginated 10 tracks per page.
- Ownership and isolation: playlists are stored per Discord server under `musicPlaylists.<guildId>` in
  `data/milan-db.json` (standalone music entry point: `database/playlists.json`). Only the owner can add,
  remove, rename, share or delete; other members can view/play a playlist only after the owner explicitly
  shares it inside that server. Sharing never grants write access and is scoped to that server.
- Spotify URLs are metadata/discovery inputs only; playback resolves through supported sources (e.g.
  SoundCloud/YouTube via yt-dlp). Spotify API access needs `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`.
- Set `MUSIC_VOICE_CHANNEL_ID` for the fixed-room mode; otherwise users must join a voice channel first.
- Live Discord voice playback, real yt-dlp/ffmpeg streaming and Spotify credentials have not been verified in
  an authorized test guild; see `tests/artist-playlist.js` and `tests/saved-playlists.js` for mocked coverage.

## Environment variables

Never commit `.env`; copy `.env.example` and fill values there.

- `GLORY_BOT_TOKEN` (or `DISCORD_TOKEN`): required bot token.
- `GLORY_AUTO_UPDATE=0`: disables the `start.js` self-updater.
- `GLORY_UPDATE_COMMIT`, `GLORY_UPDATE_SHA256`, `GLORY_UPDATE_MODE`, `GLORY_UPDATE_REPO`: updater policy
  (see below). Pinned by default: `GLORY_UPDATE_COMMIT` names the only commit that may run,
  `GLORY_UPDATE_SHA256` the only archive, and `GLORY_UPDATE_MODE=latest` is the explicit opt-out.
- `MUSIC_VOICE_CHANNEL_ID`: optional fixed music voice channel.
- `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`: optional Spotify metadata credentials.
- `PLAYLIST_MAX_PER_USER` (default 25), `PLAYLIST_MAX_TRACKS` (default 500): saved-playlist limits.
- `GLORY_VOICE_ONLY=1`, `GLORY_VOICE_CHANNEL_ID`: voice-only worker mode for extra copies.
- `GLORY_DATA_FILE`, `GLORY_BADWORDS_FILE`, `OWNER_ID`: optional data file overrides and 777 owner/admin checks.
- `GLORY_COMPONENT_RATE_LIMIT` (default 10), `GLORY_COMPONENT_RATE_WINDOW_MS` (default 5000),
  `GLORY_COMPONENT_ACTION_LIMIT` (default 8), `GLORY_COMPONENT_ACTION_WINDOW_MS` (default 2000):
  per-user and per-namespace limits for button/select/modal interactions.
- `GLORY_SLASH_RATE_LIMIT` (default 10), `GLORY_SLASH_RATE_WINDOW_MS` (default 10000),
  `GLORY_SLASH_COMMAND_LIMIT` (default 5), `GLORY_SLASH_COMMAND_WINDOW_MS` (default 10000):
  per-member and per-member+command limits for slash commands. The owner and server admins are exempt.
- `GLORY_777_DB_PATH`: overrides the 777 SQLite file path (default `data/777.db`; set a temp path before
  running tests or staging copies).
- `GLORY_DISABLE_DATA_BACKUP=1`: disables the hourly 777 SQLite snapshots in `data/backups/`.

## Updater & deployment security

`start.js` is **pinned by default**: it reads `data/.update-pin.json` (or `GLORY_UPDATE_COMMIT` /
`GLORY_UPDATE_SHA256`) and only ever runs that exact commit, checked against the archive digest. With no pin
it downloads nothing at all and boots the code already on disk, so a compromised GitHub account can change a
branch but cannot run code on the host.

With no pin the bot logs one plain line at boot - `updates are disabled until a commit is pinned (this is
normal, not an error). To allow the current main to run: node scripts/pin-update.js --ref main` - and boots
the code on disk. Nothing is downloaded and nothing looks broken.

Approve a commit deliberately:

```bash
node scripts/pin-update.js --ref main     # resolves main, records the commit + archive SHA-256
node scripts/pin-update.js --ref <sha>    # pin an exact commit
node scripts/pin-update.js --print        # show what would be pinned, write nothing
```

Or hand-write `data/.update-pin.json` as `{"commit": "<40-char sha>", "sha256": "<64 hex, optional>"}`.
A pin is re-checked on every boot; a hash mismatch aborts before any file is staged. `data/` is never
overwritten by an update, so the pin survives.

`GLORY_UPDATE_MODE=latest` restores the old "pull whatever the branch says" behaviour and logs a warning on
every boot; do not use it on a host you care about. The updater does not run `npm install`, so dependency
changes still need a manual `npm install`/redeploy.

## Hosting disk hygiene

The 1 GB Pterodactyl/Orihost container fills quickly when temp files or logs accumulate. The bot now keeps
every writable area bounded on its own:

- **yt-dlp extraction temp:** each yt-dlp child gets a private `data/tmp/ytdlp-*` (or system-tmp) directory
  and its `TMPDIR/TMP/TEMP` point there. The directory is deleted as soon as the child exits, including
  skipped/stopped songs and timed-out searches. Stale `ytdlp-*` / `_MEI*` leftovers from crashes are swept at
  startup and by maintenance (age-gated so live children are not touched), and `data/tmp` cleanup now removes
  stale directories, not only files.
- **Logs:** `data/music-logs` keeps at most 5 files (2 MB each, daily prune even when no file rotates);
  maintenance also caps `data/music-logs` at 5 files / 10 MB / 14 days and `logs/` at 14 days / 20 MB.
- **Backups/copies:** rotating backups keep 10 copies per data file, `<file>.corrupt-*` safety copies keep
  the newest 2 per file, stale update staging dirs and idle rollback copies (no pending boot marker) are
  removed, and the `data/.update-rollback` copy is deleted automatically once the updated bot logs in or
  rolls back.
- **Visibility:** maintenance (startup + every 6 hours) logs a `[storage]` line with `data` (breakdown:
  `backups`, `musicLogs`, `tmp`), `logs`, `assets`, `node_modules` and free disk space, and warns below
  100 MB free.
- **Deploy-time cleanup (manual, outside the repo):** run `npm ci --omit=dev` and then
  `npm cache clean --force` on the host (npm's `~/.npm` cache can be tens of MB on the same quota), delete
  any uploaded zip/archive after extracting, never copy Windows `node_modules`, and prefer `node index.js`
  (or `GLORY_AUTO_UPDATE=0`) so `start.js` does not stage/rollback a copy of the code tree on every boot.

## Stability & security hardening

- **Outbound URL downloads (SSRF protection):** every bot-side download (`app.fetchBuffer`: shop item images,
  role images, relay attachments, rank cards/avatars) goes through `src/utils/safeFetch.js`. Only `http`/`https`
  on ports 80/443 is allowed, URL credentials are rejected, localhost/`.local`/`.internal`/single-label hosts
  are refused, every DNS answer is checked against private/loopback/link-local/CGNAT/multicast/reserved/
  documentation ranges (IPv4 + IPv6 incl. mapped, NAT64 and 6to4 forms), the validated address is pinned into
  the socket, redirects are re-validated hop by hop (max 3), and requests are capped at 15 s / 10 MB. Shop
  `image_url` values are checked before a gif link is stored. Configured external hosts must therefore be
  reachable on standard ports; there is no allowlist override yet.
- **Component rate limiting:** buttons, select menus and modals (including music controls) share an in-memory
  per-user sliding window (10 per 5 s) plus a per-user/per-namespace window (8 per 2 s), and duplicate
  interaction ids are ignored. Blocked interactions get an ephemeral Arabic notice. Slash commands keep their
  own handlers/cooldowns and bypass this limiter. Limits are tunable via the env vars above.
- **Backup restore verification:** `src/database/backups.js` verifies JSON backups (must parse to an object)
  and SQLite backups (16-byte header + `PRAGMA integrity_check` when a driver is available) before touching
  live files. `restoreLatestBackup` skips corrupt newer snapshots and picks the newest valid one; restores are
  written to a temp file, fsynced and renamed, and the previous live file is kept as `<file>.corrupt-<ts>`.
  A rejected restore leaves the live file and its WAL/SHM sidecars untouched.
- **777 atomicity:** all multi-step 777 actions (buy, weapon buy/equip/dismantle, hunt/autohunt, crate/lootbox,
  sell/sacrifice, wheel, battle/boss rewards, rename, daily, admin add/remove/set + audit log, transfers, give
  confirmation) run inside nested-safe SQLite transactions (`BEGIN IMMEDIATE` + savepoints). When the main
  wallet bridge is active, coin moves inside a transaction are journaled and compensated in reverse order if
  the transaction rolls back, so the SQLite state and the main wallet cannot diverge. Bridge-mode `daily`
  rewards and `claimDaily` now credit the main wallet instead of the unused SQLite column. The 777 cooldown
  maps are swept so they cannot grow without bound.
- Tests: `tests/security-hardening.js` and `tests/bot777-atomicity.js` cover these guarantees without network
  access or writes to the real `data/777.db` (the 777 suites point `GLORY_777_DB_PATH` at a temp folder).
  Restore drills against production data are still not part of automated tests.

## Protection

Four systems, all switched in `config.json` under `protection` and all toggled at runtime with
`/protection set <feature> on|off` (server owner only). Overrides and the runtime whitelist live in the
database, so they survive a restart.

| System           | What it stops                                                                                                           | Defaults                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Anti-nuke        | a burst of bans, kicks, channel deletes, role deletes, webhook creates or permission changes by one executor            | 3 per action per 60s, 2 for webhooks      |
| Anti-raid        | a join wave: 10 joins in 60s flips raid mode and kicks every join until it expires                                      | 10 joins / 60s, 10 minutes                |
| Anti-spam        | the same or a near-copy message repeated, alternating copies, copies spread over channels, message bursts, mention spam | 5 copies / 60s, 11 msgs / 10s, 6 mentions |
| Slash rate limit | slash-command spam, per member and per member+command, with a spoken "wait Ns" refusal                                  | 10 / 10s, 5 per command / 10s             |

Anti-nuke needs the bot to hold **View Audit Log**, and it undoes what Discord lets it undo: bans are lifted,
deleted channels and roles are recreated from the live snapshot (name, type, parent, position, topic, nsfw,
slow mode, permission overwrites; guild-level powers are stripped from restored overwrites), new webhooks are
deleted, and role permission edits are put back. The executor's roles are pulled, and a bot executor that
keeps its power through a managed role is kicked. Every breach writes one embed to `protectionLogs` and one
console line.

Exempt from all of it: the server owner, the protected owner id, the bot itself, and anyone on the whitelist.
The whitelist is config first: `protection.whitelist` is the one list that covers every system (it ships with
the owner's two trusted people, `1093503191951347783` and `1551340851047702528`), and
`protection.antiNuke.whitelist` / `protection.antiRaid.whitelist` add to it per system.
`/protection whitelist add <member>` adds to the runtime list without touching config.json.
**Other bots and any staff who do bulk operations must be whitelisted**, or anti-nuke will stop them too.

`/protection status` shows what is on, who is whitelisted and whether raid mode is active.

## Embed style

Every embed the bot sends goes through one styling system, `src/utils/embedStyle.js`. The house style is
a dark, minimal card: title on top, one short intro line, bold section headings with their description
under each, a blank quoted line between sections and a footer branding line. The global
`EmbedBuilder.prototype.toJSON` hook folds any existing embed's fields into that quoted body without
touching titles, descriptions, colors, thumbnails, images, authors, timestamps or URLs.

The identity lives in one place, `config.json` -> `embedStyle` (defaults in `DEFAULT_THEME`):

- `branding` and `footer` (`{branding}` is expanded in the footer);
- `colors` for the nine variants: `info`, `success`, `error`, `warning`, `moderation`, `log`, `ticket`,
  `profile`, `paginated`;
- `emojis` per variant (optional; empty means no extra emoji).

For new or migrated cards use `buildEmbed(variant, spec)` / `buildEmbeds(variant, spec, theme)` where
`spec` has `title`, `intro`, `sections` (`{ heading, text }`), optional `footer`, `thumbnail`, `image`,
`author`, `url`, `color`, `timestamp` and `emoji`. Bodies longer than one Discord field are split across
additional embeds (with page numbers in the footer), never cut; text that cannot fit Discord's limits
(title 256, intro 4096, footer 2048, field value 1024, 6000 characters per embed, 10 embeds per message)
throws `EmbedLimitError` instead of truncating silently. `npm run samples` renders the rules, error,
ticket and log previews in `docs/embed-samples.html`.

## Layout

- `index.js` – client, startup, graceful shutdown (flushes voice sessions and the database)
- `config.json` – every ID and tunable. Overridable from the database (`settings.*`)
- `src/database` – JSON `Store` (`data/milan-db.json`): `getPath/setPath`, `collection`, 250 ms debounce, atomic tmp+rename, `flush`
- `src/commands` – prefix / no-prefix / mention-prefix text commands
- `src/musicbot` – integrated music system (`commands`, `music` player/queue/sources, `managers/PlaylistStore.js`)
- `src/bot777` – `node:sqlite` economy/games module (prefix `777`)
- `src/slash` – `/vc /add /level /emoji /shop` and other Glory slash commands (plus music commands)
- `src/systems` – levels, rank card, level-up GIF, coins, shop, relay, forum thanks, auto emoji
- `src/tickets`, `src/reactionRoles`, `src/welcome`, `src/voice`, `src/logs`, `src/moderation`, `src/events`, `src/utils`
- `scripts` – `check.js`, `diagnose.js`
- `tests` – harness, in-memory Discord world (`tests/helpers`), unit and integration suites

## Assets (`assets/`)

Put these files in `assets/`; the bot verifies their real type by magic bytes (the extension is not trusted)
and falls back safely when one is missing: `alfont_com_Zain-Rounded-mob.ttf`, `Awkward.ttf`, `bar.1.png`..`bar.4.png`,
`lv1.png`, `shp.gif`, `tic.png`, `wlc.png`. Run `npm run diagnose` to see which are available.

## Known limitations

- The original core systems (moderation, tickets, welcome, levels, logs, shop) still read single-guild
  configuration from `config.json` / `settings.*`; full per-server configuration and data isolation across
  all core systems is not implemented. Music players, music settings and saved playlists are per-guild.
- Live Discord/voice/Spotify/yt-dlp integration is not verified by the automated (mocked) test suites.
- The 777 SQLite store and main JSON store are single-process stores; do not run two bot processes against
  the same data files concurrently.
- Playlist command messages and most music replies are English; the bot is not fully Arabic-first yet.

## Notes

- Panels (tickets, color roles) are only sent by `.tct` / `.clr`. Startup only updates a saved panel and never sends a new one.
- Voice XP is enabled; its rate is `levelSystem.voiceXpPerMinute` in `config.json` (default 1, to be confirmed).
