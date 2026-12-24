# Glory Bot

Single-server Discord bot (Node.js, discord.js v14, CommonJS): moderation, role tools, welcome GIFs,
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
| `npm test` | Unit tests (`tests/run-tests.js`) then integration flows (`tests/integration-flows.js`) |
| `npm run diagnose` | Environment report: Node, dependencies, config, assets (magic bytes), fonts, canvas/GIF smoke test |

## Layout

- `index.js` – client, startup, graceful shutdown (flushes voice sessions and the database)
- `config.json` – every ID and tunable. Overridable from the database (`settings.*`)
- `src/database` – JSON `Store` (`data/milan-db.json`): `getPath/setPath`, `collection`, 250 ms debounce, atomic tmp+rename, `flush`
- `src/commands` – prefix / no-prefix / mention-prefix text commands
- `src/slash` – `/vc /add /level /emoji /shop` (registered in the discovered server only)
- `src/systems` – levels, rank card, level-up GIF, coins, shop, relay, forum thanks, auto emoji
- `src/tickets`, `src/reactionRoles`, `src/welcome`, `src/voice`, `src/logs`, `src/moderation`, `src/events`, `src/utils`
- `scripts` – `check.js`, `diagnose.js`
- `tests` – harness, in-memory Discord world (`tests/helpers`), unit and integration suites

## Assets (`assets/`)

Put these files in `assets/`; the bot verifies their real type by magic bytes (the extension is not trusted)
and falls back safely when one is missing: `alfont_com_Zain-Rounded-mob.ttf`, `Awkward.ttf`, `bar.1.png`..`bar.4.png`,
`lv1.gif`, `shp.gif`, `tic.png`, `wlc.png`. Run `npm run diagnose` to see which are available.

## Notes

- Panels (tickets, color roles) are only sent by `.tct` / `.clr`. Startup only updates a saved panel and never sends a new one.
- Voice XP is enabled; its rate is `levelSystem.voiceXpPerMinute` in `config.json` (default 1, to be confirmed).
