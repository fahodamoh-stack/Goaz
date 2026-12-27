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

| Script | What it does |
| --- | --- |
| `npm start` | Starts the bot (`node index.js`) |
| `npm run check` | `node --check` on every JavaScript file + `config.json` validation |
| `npm test` | Unit tests, integration flows, economy bridge, artist/playlist and saved-playlist suites (`tests/run-tests.js`, `integration-flows.js`, `economy-bridge.js`, `artist-playlist.js`, `saved-playlists.js`) |
| `npm run diagnose` | Environment report: Node, dependencies, config, assets (magic bytes), fonts, canvas/GIF smoke test |
| `npm run samples` | Regenerates the house-style sample cards in `docs/embed-samples.html` / `.json` (nothing is sent) |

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
- `GLORY_UPDATE_BRANCH`, `GLORY_UPDATE_COMMIT`, `GLORY_UPDATE_SHA256`, `GLORY_UPDATE_REPO`: updater policy
  (see below). `GLORY_UPDATE_COMMIT` pins a commit; `GLORY_UPDATE_SHA256` pins the exact zipball digest.
- `MUSIC_VOICE_CHANNEL_ID`: optional fixed music voice channel.
- `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`: optional Spotify metadata credentials.
- `PLAYLIST_MAX_PER_USER` (default 25), `PLAYLIST_MAX_TRACKS` (default 500): saved-playlist limits.
- `GLORY_VOICE_ONLY=1`, `GLORY_VOICE_CHANNEL_ID`: voice-only worker mode for extra copies.
- `GLORY_DATA_FILE`, `GLORY_BADWORDS_FILE`, `OWNER_ID`: optional data file overrides and 777 owner/admin checks.

## Updater & deployment security

`start.js` downloads a GitHub zipball on every start and applies it after path validation, size limits,
staging, `node --check` validation and a rollback copy. Any failure keeps the current working tree. To pin
trust, set `GLORY_UPDATE_COMMIT` and, when you can pre-compute it, `GLORY_UPDATE_SHA256` for the downloaded
zip; a digest mismatch aborts before any file is staged. The updater still trusts the configured GitHub
repository/ref by default (no release signature verification), and it does not run `npm install`, so
dependency changes need a manual `npm install`/redeploy. **On this branch (`goaz/phase-3-games`), the default
`GLORY_UPDATE_BRANCH=main` points at an older divergent tree**; set the branch explicitly or disable/pin
updates before deploying. Updating from an untrusted repository or moving branch is unsafe.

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
