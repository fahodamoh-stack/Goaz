# Goaz — UI/UX Audit & Design System Standardization

## 1. Scope & Objective

This audit covers every user-facing interface across all three subsystems of the Goaz (Glory) Discord bot:

1. **Main Bot** (`src/commands/`, `src/slash/`, `src/systems/`, `src/moderation/`, `src/tickets/`, `src/reactionRoles/`, `src/welcome/`, `src/logs/`, `src/games/`, `src/events/`, `src/utils/`)
2. **Music System** (`src/musicbot/`)
3. **777 Economy / Animals Subsystem** (`src/bot777/`)

Design direction applied across the entire codebase:

**Minimal — Clean — Neutral — Consistent — Professional**

### Discord API Limitations Respected

- Discord always renders a left vertical accent bar on embeds. Setting color to `#2b2d31` (`0x2b2d31`) produces the closest native dark-mode neutral appearance without fake image workarounds.
- Components V2 (`ContainerBuilder`) containers follow the same neutral `#2b2d31` accent, except where role/tier colors directly represent semantic data (e.g., color-role picker rows and level-tier cards).

---

## 2. Complete UI Inventory

| Subsystem             | Files Inspected                                                                                                                                                                                                                                                                                                              | UI Elements                                                                                                                                                                                                          |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shared Utilities**  | `src/utils/embedStyle.js`, `src/utils/reply.js`, `src/utils/emoji.js`                                                                                                                                                                                                                                                        | Theme config, `applyHouseStyle`, `buildEmbed`/`buildEmbeds`, `resultEmbed`, quick/admin replies                                                                                                                      |
| **Main Commands**     | `src/commands/general.js`, `src/commands/admin.js`, `src/commands/moderationCommands.js`, `src/commands/roleCommands.js`, `src/commands/ticketCommands.js`, `src/commands/helpers.js`                                                                                                                                        | Help, avatar, say, embed, boost, top leaderboards, invites, warnings panel, rst/welcome/logs settings, ticket stats                                                                                                  |
| **Slash Commands**    | `src/slash/index.js`                                                                                                                                                                                                                                                                                                         | `/games`, `/vc`, `/lvl`, `/logs`, `/rec`, `/rst`, `/emoji`, `/bost`, `/all`, `/badwords`, `/on`, `/off`, `/gif`, `/pic`, `/warn`, `/shop`, confirmation buttons                                                      |
| **Music System**      | `src/musicbot/config/index.js`, `src/config/config.json`, `src/musicbot/utils/embeds.js`, `src/musicbot/utils/format.js`, `src/musicbot/utils/respond.js`, `src/musicbot/utils/guards.js`, `src/musicbot/music/panel.js`, `src/musicbot/buttons/*.js`, `src/musicbot/menus/*.js`, `src/musicbot/commands/*.js` (21 commands) | Components V2 live panel, 4 button rows, queue select menu, search select menu, remove select menu, pagination buttons, `/help`, `/nowplaying`, `/queue`, `/playlist`, `/play`, `/artist`, playback & queue feedback |
| **Moderation & Logs** | `src/moderation/dmEmbeds.js`, `src/moderation/roleMenu.js`, `src/logs/logger.js`, `src/logs/events.js`, `src/systems/badwords.js`                                                                                                                                                                                            | Moderation DMs (warn, kick, timeout, ban, softban, removals), role picker menu & pagination, 20+ server/member/channel/voice log embeds, badword log & warning                                                       |
| **Tickets**           | `src/tickets/tickets.js`                                                                                                                                                                                                                                                                                                     | Panel embed + select menu, ticket control buttons, open ticket card, owner partner notification, close confirmation prompt                                                                                           |
| **Panels & Cards**    | `src/reactionRoles/panelView.js`, `src/systems/tempVoice.js`, `src/systems/shop.js`, `src/systems/rules.js`, `src/systems/stats.js`, `src/systems/afk.js`, `src/systems/levelUp.js`, `src/systems/rankCard.js`, `src/welcome/welcome.js`                                                                                     | Colors/Games/Picture V2 panels, TempVoice lobby & 18-control room panel, Shop panel & paginated browser, Rules embed, Daily stats embed, AFK & welcome-back embeds, Level-up & Rank V2 cards, Welcome V2 cards       |
| **Games**             | `src/games/index.js`                                                                                                                                                                                                                                                                                                         | Menu buttons, lobby card, Tic Tac Toe 3x3 board, Rock Paper Scissors, solo quiz buttons, profile & leaderboard embeds                                                                                                |
| **777 Subsystem**     | `src/bot777/config.js`, `src/bot777/utils/embed.js`, `src/bot777/commands/economy/top.js`, `src/bot777/commands/economy/give.js`, `src/bot777/commands/utility/help.js`                                                                                                                                                      | Shared embed builder, leaderboard pagination, coin transfer confirmation, help embed                                                                                                                                 |
| **Interaction Layer** | `src/events/interactionCreate.js`                                                                                                                                                                                                                                                                                            | Rate-limit ephemeral feedback                                                                                                                                                                                        |

---

## 3. Identified Inconsistencies & Bugs

### Color Fragmentation

- **Three separate color palettes** existed across subsystems:
  - Main bot: `#2b2d31` (neutral) mixed with hardcoded gold `#f0b232` on `resultEmbed`, AFK, `/lvl list`, `/gif`, `/pic`, TempVoice, Welcome, Level-up V2, and Role Panel headers.
  - Music bot: Discord blurple `#5865F2` in both `src/musicbot/config/index.js` and runtime `src/config/config.json`, plus fallback inside `src/systems/tempVoice.js`.
  - 777 subsystem: purple `#7c3aed`.
  - Server logs (`src/logs/events.js`): mixed `#5865f2` and duplicate `#2ecc71` alongside `#57f287`.

### Broken Text, Encoding & Language Mixing

- `src/musicbot/music/panel.js`: literal corrupted status labels `?? Paused` and `?? Idle`.
- `src/musicbot/music/panel.js`: mixed Arabic loading strings (`جاري تحميل الأغنية...`, `جاري تغيير/تخطي الأغنية...`) inside an English music panel.
- `src/musicbot/music/panel.js` & `src/systems/tempVoice.js`: inconsistent personal credit footers (`Made by فهد اسد السجون`, `Copyright © فهد اسد السججون` with typo).
- `src/games/index.js`: leftover development note `(Phase 3/4 starter set)`.
- `src/bot777/commands/utility/help.js`: leftover development note `Phase 1 — gambling/party games قريباً`.

### Real Runtime Bugs Found

- **`src/games/index.js` (empty leaderboard crash)**: When no games had been played, `lines` was assigned the string `'No games played yet.'` and then `lines.join('\n')` threw `TypeError: lines.join is not a function`.
- **`src/musicbot/commands/help.js` (incomplete command list)**: Missing `/artist`, `/playlist`, and `/repeat` (only 18 of 21 music commands were listed).
- **`src/musicbot/commands/nowplaying.js` & `panel.js`**: Live tracks showed `0:00` instead of `LIVE` in several places; status displayed raw lowercase (`playing`/`paused`).
- **`src/musicbot/commands/queue.js`**: Total duration reduction did not guard against non-finite `durationMs`.
- **`src/bot777/commands/economy/top.js`**: Navigation buttons relied on emojis only with no text labels (accessibility issue).
- **`src/bot777/commands/economy/give.js`**: Passed literal `❌` into `errorEmbed()`, producing double error icons.

### Visual Noise & Celebratory Copy

- `src/utils/reply.js`: `resultEmbed` used loud gold `0xf0b232`, animated emoji, `"Mission completed successfully!"`, `"Congrats <user>!"`, redundant `### <command>` inside description, and unnecessary avatar thumbnails on routine confirmations.
- `src/musicbot/utils/embeds.js`: injected animated `<a:success:...>` into every music success title; used casual `"Heads up"` / `"Done"` titles.
- `src/moderation/dmEmbeds.js`: used playful/decorative emojis (`angryCat`, `moonPink`, `heartBubble`, `fireFlames`, `thumbsDown`, `🚫`, `✅`) on serious moderation actions (ban, kick, timeout, warning).
- `src/systems/afk.js`: used `ghostBunny` / `bunnyHappy` emojis on AFK cards.
- `src/systems/stats.js`: decorated title and every field name with unrelated emojis (`📊`, `📥`, `📤`, `💬`, `👥`, `🏆`, `✦`).
- `src/commands/general.js`: decorated help, boost, and leaderboard titles/ranks with `sparkleHearts`, `fireFlames`, `🚀`, `💬`, `🎙️`, `🔷`.
- `src/musicbot/music/panel.js`: doubled emoji `${sourceEmoji(track)}${em.e('musicNotes')}`, mismatched button emojis (`musicPlay` on Previous, `musicFilters` on Remove, `musicLoop` on Replay), and rainbow button styles (`Success`/`Primary`/`Danger`/`Secondary` mixed across toggles).
- `src/musicbot/utils/format.js`: chunky `▬` / `🔘` progress bar.

### Unverified / Preserved Intentionally

- Live Discord client visual rendering (actual dark/light client appearance, custom application emoji availability) could not be tested without live bot credentials and a live Discord guild.
- Owner-configured `config.json` emoji mappings (such as the caution emoji checked by `tests/run-tests.js`) were preserved intentionally.
- Semantic role colors in `panelView.js` (`role?.color`), level-tier fallback colors in `rankCard.js` / `levelUp.js` / `forum.js`, and animal rarity colors in `src/bot777/utils/animals.js` were preserved intentionally.
- The owner-provided `RULES` wording and minimal footer-free rules embed in `src/systems/rules.js` were preserved verbatim.
- All 18 TempVoice actions, custom emoji IDs, and uppercase button labels (`CREATE VOICE`, `NAME`, etc.) were preserved intentionally.
