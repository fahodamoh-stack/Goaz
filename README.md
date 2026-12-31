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
  `/seek`, `/volume`, `/panel`, `/help`, `/artist` and `/playlist`. `.m` (prefix, aliases `music`, `اغاني`,
  `موسيقى`) shows the same help in chat.
- Panel: one Components V2 card per server with five control rows (transport, volume, seek/queue edits,
  info/like/replay/fry/HD) and a jump menu. The card never leaves the channel when a track ends; it drops to
  the idle state instead, and it is deleted only when the bot leaves voice.
- Queue: numbered across pages (8 per page), the current track marked, requester and length on every line,
  and the jump menu follows the page it belongs to.
- Audio quality: `audioQuality` in the music config (`standard` 64 kbps, `high` 96 kbps, `hd` 128 kbps -
  Discord's ceiling). The stream is Opus-encoded by the bot so the bitrate is real, and the **HD** button
  switches a server to the highest tier and keeps the current position. Volume is capped by `maxVolume`
  (default 150%, hard ceiling 200%) and applied in the audio pipeline, so it never clips into distortion.
- Uploaded audio: `/play file:` with an attachment, or just post an audio file in the chat (up to 3 per
  message). The file is downloaded to `data/uploads` (cap `maxUploadMb`, default 50 MB), probed with ffmpeg
  for codec and duration, and played from disk through the same pipeline as a search result - panel, queue,
  seek and volume all work on it. Files that ffmpeg cannot decode are refused with a plain message, files are
  deleted when the player goes away, and anything older than `uploadTtlMinutes` (default 180) is swept at boot
  and during playback.
- Seek: `/seek 1:23` or the panel's `-10s` / `+10s`. A seek re-resolves the stream from that point
  (`yt-dlp --download-sections`) and the elapsed time keeps counting from the offset.
- Several music bots: `musicBots` in the music config (or `MUSIC_BOT_TOKENS`) takes a list of
  `{ id, label, token }` entries. Each one logs in as its own account, a server is handed to whichever
  account is free, and a play request is refused with a plain "all music bots are busy" when none is -
  never queued forever. One account failing to log in leaves the others working; the panel shows which
  account is playing.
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
- `MUSIC_BOT_TOKENS`: extra music bot tokens, comma or space separated (each logs in as its own account).
- `AUDIO_QUALITY`: `standard`, `high` (default) or `hd`, unless the music config sets `audioQuality`.
- `maxUploadMb` (default 50), `uploadTtlMinutes` (default 180), `uploadTimeoutMs` (default 60000): limits for
  uploaded audio files.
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
- `GLORY_EXPOSE_GC=1`: restarts `start.js` once with `--expose-gc` so the periodic cache sweep can force a
  garbage collection (off by default; the sweep works without it).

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

## Memory hygiene (periodic cache sweep)

On a small host the process grows over time even when nothing leaks: discord.js keeps message, member and
presence caches, decoded avatars and asset images stay decoded, rate-limit windows and music search sessions
accumulate, and timers outlive the game/ticket/room they were made for. `src/systems/cacheSweeper.js` frees
that on an interval and on demand.

Configure it in `config.json`:

```json
"cacheSweep": {
  "enabled": true,
  "intervalMinutes": 30,
  "forceGc": true,
  "clearMessages": true,
  "pruneMembers": true,
  "memberCacheLimit": 2000,
  "clearPresence": true,
  "dropStaleTimers": true,
  "clearPerGuildCaches": true
}
```

Each sweep drops cached messages, prunes the member cache past `memberCacheLimit` (never below 100), clears
presences and orphaned users, drops timers whose game/ticket/room no longer exists, and clears decoded image
caches, cooldown windows and expired music sessions. It logs one line:

```
[cache-sweep] reason=periodic duration=14ms freed messages=210 members=1840 presences=760 users=95 timers=3 caches=6 heap 214.3MB -> 188.1MB (-26.2MB) skipped games=1 tickets=2 rooms=1 gc=on
```

Two rules hold on every sweep:

- **Nothing persistent is touched.** The store is only read to learn which sessions are alive; no key is
  written or deleted, so levels, coins, tickets, temp-voice records and settings survive a sweep.
- **Live sessions are never interrupted.** Channels and users belonging to a running game, an open ticket or
  an existing temp voice room are skipped, and their timers are kept. Closed tickets that still have a channel
  keep their delete timer too.

The owner can force a sweep with `.sweep` (aliases `.cachesweep`, `.clearcache`). Garbage collection runs only
when the runtime exposes `global.gc`: start the bot with `node --expose-gc start.js`, set
`NODE_OPTIONS=--expose-gc`, or set `GLORY_EXPOSE_GC=1` and let `start.js` restart itself with the flag. Without
it the sweep skips collection silently and the log line says `gc=off`.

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
## Server recovery (`.rc` / `/rc`, short form `/rec`)

One recovery engine, `src/systems/backup.js`, with three doors: `.rc` (text), `/rc` (slash) and `/rec` (the
short alias that keeps the old save/restore shape). All three read and write the same snapshot store.

- **Automatic snapshots every 30 minutes** (`GLORY_SNAPSHOT_INTERVAL_MINUTES`, 1-1440), plus a debounced one
  after role/channel changes, and one recorded at boot. The periodic pass captures synchronously from cache,
  writes its file in the background and never overlaps itself, so a slow disk cannot stall the bot.
- **What is captured:** roles (name, colour, position, hoist, mentionable, permissions), channels (category,
  name, type, position, overwrites, topic, slowmode, nsfw) and every member's roles plus their coins and level
  record (members who left but still hold data are kept too).
- **Storage:** the rolling index lives in `backups.<guildId>.history`; each snapshot body is one file under
  `data/snapshots/<guildId>/`. Keeping bodies out of `data/milan-db.json` means a snapshot never makes an
  unrelated save rewrite megabytes. Retention keeps the newest 24 snapshots plus one per hour for a day,
  capped at 48; dropped files are deleted. Budget roughly 1 MB per snapshot per 5000 members (a 5000-member
  server at full retention is ~47 MB under `data/snapshots/`), and the store itself grows by ~25 KB.
- **A nuke is not a restore target:** a snapshot whose role or channel count drops by 3+ and 20%+ is recorded
  (and logged to the protection room) but never becomes `current`, so the last good structure stays one
  command away.
- **Restore** (`/rc restore [snapshot] [scope] [item] [exact]`) shows the diff first and only runs after the
  requester presses the confirmation button (single-use token, 10 min TTL). It recreates what was deleted,
  matches a missing item by name before creating a duplicate, edits changed fields back (including positions
  and slowmode), and never touches @everyone, admin roles or managed roles. Extra roles are kept unless
  `exact` is given; channels are never deleted, because a channel holds messages a snapshot cannot bring back.
  A pre-restore snapshot and a `pre-rec` data-file backup are written first, so `.rc restore pre` undoes the
  restore itself. Every restore is logged to the protection room with who ran it.
- **Scope:** everything, roles only, channels only, members only, or one role/channel/member by ID. A bulk
  member restore only adds missing roles back and never touches coins or levels; restoring one member's roles,
  coins and level is the explicit per-member path (`item:<userId>`).
- **Rate limits:** every mutating call goes through a bounded retry that honours `retry_after`, and writes are
  paced, so a 429 slows a restore down instead of aborting it half way.
- **Who can run it:** admin only (server owner, Administrator/ManageGuild, or the configured admin role). The
  log-manager role alone no longer restores.
- Tests: `tests/backup-recovery.js` (capture, history, restart, pruning, anomaly, preview, selective and exact
  restore, name matching, member restore, rate-limit retry, `.rc` command surface) plus the `/rc` and `/rec`
  integration test. No live Discord in tests: every API call is a fake guild object.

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
- Ticket lifetime (`config.json` -> `tickets`): `autoDeleteAfterHours` deletes a ticket that has been inactive that
  many hours; `0` switches auto-delete off entirely, so tickets stay open until someone closes them. A missing
  value keeps the old 4-hour default. `reminderAfterHours` is the optional inactivity warning before the delete
  and is ignored while auto-delete is off. Partner tickets are never auto-deleted either way.
- Voice XP is enabled; its rate is `levelSystem.voiceXpPerMinute` in `config.json` (default 1, to be confirmed).

## Superusers

`config.superusers` lists the two accounts that own the bot (`1093503191951347783`, `1551340851047702528`).
They pass every gate (`isAdmin`, `isOwner`, `isSuperuserOrOwner`), cannot be banned, kicked, timed out or
stripped of roles through the bot (their roles are snapshotted and restored, a kick earns a fresh invite),
and they are the only accounts that can open `.dash` or the web dashboard.

## Settings dashboard (`.dash`)

`.dash` is the in-Discord settings hub: welcome, logs, protection, economy, levels, shop, music, tickets,
autoroles, general and bot identity. Every entry is generated from `src/systems/dashboard/spec.js`, so a
setting that exists in `config.json` appears there without extra UI code.

- Changes are stored as overrides (`settings.configOverrides`) and applied to the live config immediately, then
  re-applied on every boot. `Reset` puts the `config.json` value back.
- Every component re-checks the opener and the superuser list; nobody else can drive a dashboard message.
- Logs: each category has its own room and its own on/off switch (`app.settings.logEnabled`); `.logs` still works.
- The bot bio is fixed in `config.botBio` and shown read-only: it is re-asserted on boot and after any identity
  change, and no command writes it.

## Web dashboard

A second, small surface for the same settings, for when Discord is awkward:

```
WEB_PORT=8787 DISCORD_CLIENT_ID=... DISCORD_CLIENT_SECRET=... node web/server.js
```

- Opens on `http://127.0.0.1:8787`. Register `http://<host>:8787/callback` as the redirect URI on the Discord
  application. Sign-in is Discord OAuth (`identify` scope) and only the superusers are accepted.
- No framework and no build step: `web/server.js` (Node `http`), `web/ui.html`, `web/app.js`, `web/style.css`.
  It runs as its own process, so it never touches the bot's event loop.
- Brand mark: **فهد اسد السجون** on the sign-in page and the top bar, with `Goaz dashboard` under it. The Arabic
  name is its own right-to-left node, so it renders correctly inside an English layout.
- Six finished themes - Midnight (default), Obsidian, Nile, Aurora, Sandstone, Paper. Each one is a full token
  block in `web/style.css` (`html[data-theme='...']`), not a colour picker: backgrounds, panels, accent,
  gradients, radii and shadows all move together, and the same theme covers the sign-in page.
- The theme is saved per user in `data/web-preferences.json` (atomic write, `0600`) and served with the page, so
  there is no flash of the wrong theme and nothing depends on browser storage. `WEB_PREF_FILE` moves that file.
- It writes `config.json` atomically (tmp, `fsync`, keep `config.json.bak`, rename), one writer at a time, so a
  crash mid-write cannot empty the config and two saves cannot drop each other.
- Shop prices live in the bot database, so the Shop section reads the live catalogue from there and shows each
  item with its price, read-only with a `Discord only` badge: the bot holds that file in memory and would
  overwrite a change it never saw. Role names are stored with each item (`/shop add` and `/shop price` record
  them) so the page can label rows without a guild cache. An empty catalogue says where to add items instead of
  showing `0`.
- Values that live in the bot database (log switches, music volume, shop prices, bot identity) are shown
  read-only; a setting changed from `.dash` shows `changed from .dash` and keeps winning until it is reset there.
- Session: HMAC-signed `HttpOnly` cookie (12h absolute, 2h idle), `SameSite=Lax`, `Secure` when served over
  https. Sessions are also kept server-side by nonce, so signing out really revokes the cookie instead of only
  clearing it, and an idle session dies on its own.
- Request guards: only the configured `Host` is served (`421` otherwise, which stops DNS rebinding against the
  loopback bind); `Origin` must equal `WEB_BASE_URL` and the body must be JSON on every write; OAuth `state` is
  length-checked and compared in constant time; login, callback, state, theme and writes are rate limited per IP
  or session, under a blanket per-IP ceiling; bodies are capped at 16 KB (4 KB for a theme change).
- Headers: CSP with `frame-ancestors 'none'`, `object-src 'none'`, `script-src 'self'`; `X-Frame-Options: DENY`;
  `nosniff`; `no-referrer`; `Permissions-Policy` off for camera, microphone, geolocation, payment and USB;
  `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy: same-origin`; `noindex`; HSTS once served over
  https. Header and request timeouts are set so a half-open connection cannot hold a slot.
- Names from Discord are stripped of control characters before they reach a log line, and setting values are
  never logged, only keys.
- Env: `WEB_PORT`, `WEB_HOST`, `WEB_BASE_URL`, `WEB_REDIRECT_URI`, `WEB_SESSION_SECRET`, `WEB_SECURE_COOKIES`,
  `WEB_PREF_FILE`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `GLORY_DATA_FILE`.
- Sign-in has been exercised end to end against a local stub of Discord's OAuth endpoints
  (`tests/web-dashboard.js`), including the state check, the superuser gate and sign-out. It has **not** been run
  against Discord itself from here, so that is the one path to check on first deploy.

## Bot identity and per-server branding

- `/avatar` (attachment or URL), `/username` and `/nickname` change the bot's own identity. Superusers only.
  Discord rate-limits avatar and username changes hard; the bot says so plainly instead of failing silently.
- The bio stays exactly `Dev by فهد اسد السجون` (`config.botBio`) and is re-asserted on every boot.
- `/ser` is the server identity card (icon, members, boosts, creation date, owner) with the server icon as the
  thumbnail and Discord's default avatar when there is no icon.
- Per server, the bot can only change its **nickname**: `/ser` → "Take the server name" (or `/nickname`), stored
  in `settings.branding.<guild>.nickname` and re-applied after every restart.
- A bot account has **one avatar across every server it is in**. There is no per-server picture on Discord, and
  the bot says that plainly when asked. A customer who wants their own name _and_ picture needs their own bot
  account: one token per server, which is exactly the multi-bot token list used for the music workers
  (`GLORY_*` worker tokens). Run one instance per customer, each with its own application, name and picture.

## Help surfaces

- `.info` - members: what the server systems are (levels, coins/shop, tickets, music, temp voice, partner,
  invites/boost, AFK) plus every command members can use. No staff command ever appears here.
- `.help` - staff only: the admin systems (dashboard, logs, protection, panels) plus staff commands, with
  `.help <command>` for details. Member commands are sent back to `.info`.
- `.m` - music: text `.play` plus the slash commands and the panel.
