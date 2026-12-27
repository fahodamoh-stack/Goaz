# Command inventory (generated from code)

Generated from the live command objects (`src/commands`, `src/slash`, `src/bot777`, `src/musicbot`). 

**Shared middleware (text commands):** unknown prefixed command -> `Unknown command!`; missing access or missing bot permission -> `You don't have permission!`; cooldown -> `Please wait Ns before using this command again.`; unexpected error -> `Command failed: <message>`. Cooldowns are per user + command from `config.cooldowns` (`default: 3s`, `avatar: 10s`, `moderation: 2s`, `setup: 3s`). All text commands normally require a prefix except in cleared-prefix mode (`setprefix none`), where commands run bare.

## Text commands (53)

| Command | Aliases | Category | Access | Bot perms | Cooldown | Validation / behaviour | Tests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `help` | - | General | Everyone | - | default (3s) | Show the command list, or details for one command: help <command>. | referenced in suite |
| `a` | - | General | Everyone | - | avatar (10s) | Show a member's avatar (yours by default). | referenced in suite |
| `say` | say! | General | Admin (Administrator / ManageGuild / admin role) | - | default (3s) | Send a message as the bot (attachments and stickers are copied). | referenced in suite |
| `embed` | - | General | Discord permission: ManageMessages | - | default (3s) | Send an embed: title \| message. | referenced in suite |
| `bost` | boost, بوست, بوسط | General | Everyone | ManageRoles | setup (3s) | Get the booster role and double XP. | referenced in suite |
| `top` | - | Levels | Everyone | - | default (3s) | Show the text and voice XP leaderboards. | referenced in suite |
| `i` | - | General | Everyone | - | default (3s) | Show how many members joined through your invite. | referenced in suite |
| `ban` | - | Moderation | Discord permission: BanMembers | BanMembers | moderation (2s) | Ban a member (mention / reply / ID / name). | referenced in suite |
| `unban` | - | Moderation | Discord permission: BanMembers | BanMembers | moderation (2s) | Unban a user by ID, mention or name. | referenced in suite |
| `كيك` | - | Moderation | Discord permission: KickMembers | KickMembers | moderation (2s) | Kick a member. | referenced in suite |
| `تايم` | - | Moderation | Discord permission: ModerateMembers | ModerateMembers | moderation (2s) | Timeout a member (default 10 minutes). Duration: 30s, 10m, 10h, 2d, 1h30m — or a bare number = minutes (e.g. 10). Units: s/sec/ثانية, m/min/دقيقة, h/ساعة, d/يوم. | referenced in suite |
| `انتايم` | - | Moderation | Discord permission: ModerateMembers | ModerateMembers | moderation (2s) | Remove a member timeout. | referenced in suite |
| `وارن` | warn | Moderation | Discord permission: ModerateMembers | - | moderation (2s) | Warn a member. | referenced in suite |
| `ورنات` | - | Moderation | Discord permission: ModerateMembers | - | moderation (2s) | Show a member's warnings panel (add / reverse / remove from the buttons). | referenced in suite |
| `انوارن` | - | Moderation | Discord permission: ModerateMembers | - | moderation (2s) | Remove one warning (last one, or by number). | referenced in suite |
| `وارن كلو` | - | Moderation | Discord permission: ModerateMembers | - | moderation (2s) | Clear all of a member's warnings. | referenced in suite |
| `سوفت` | - | Moderation | Discord permission: BanMembers | BanMembers | moderation (2s) | Softban: ban + delete 1 day of messages, then unban. With a duration it is a temporary ban. | referenced in suite |
| `مسح` | - | Channels | Discord permission: ManageMessages | ManageMessages | moderation (2s) | Delete a number of recent messages (1-100). | referenced in suite |
| `ق` | - | Channels | Discord permission: ManageChannels | ManageChannels | moderation (2s) | Lock a channel for @everyone. | referenced in suite |
| `ف` | - | Channels | Discord permission: ManageChannels | ManageChannels | moderation (2s) | Unlock a channel for @everyone. | referenced in suite |
| `سلو` | - | Channels | Discord permission: ManageChannels | ManageChannels | moderation (2s) | Set slowmode in seconds (0 disables, max 21600). | referenced in suite |
| `اخفي` | - | Channels | Discord permission: ManageChannels | ManageChannels | moderation (2s) | Hide a channel from @everyone. | referenced in suite |
| `اظهر` | - | Channels | Discord permission: ManageChannels | ManageChannels | moderation (2s) | Show a hidden channel to @everyone. | referenced in suite |
| `رول` | rol, r, role | Roles | Role Manager (config + DB roleManagers) | - | moderation (2s) | Toggle a role on a member, or open a single role picker. | referenced in suite |
| `شيل` | remove-role, roleremove | Roles | Role Manager (config + DB roleManagers) | - | moderation (2s) | Remove a role from a member (role picker when no role is given). | referenced in suite |
| `nick` | nickname, نك | Roles | Discord permission: ManageNicknames | ManageNicknames | moderation (2s) | Change a nickname (empty resets it, max 32 characters). | referenced in suite |
| `reopen` | - | Tickets | Ticket staff (checked in handler) | - | setup (3s) | Reopen a closed ticket (run inside the ticket channel). | referenced in suite |
| `tct` | - | Tickets | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Send the ticket panel in this channel. | referenced in suite |
| `tpriority` | - | Tickets | Ticket staff (checked in handler) | - | setup (3s) | Set the priority of this ticket: low, normal, high or urgent. | referenced in suite |
| `tnote` | - | Tickets | Ticket staff (checked in handler) | - | setup (3s) | Private staff notes on this ticket: add <text>, list, remove <number>, clear. | referenced in suite |
| `ttransfer` | - | Tickets | Ticket staff (checked in handler) | - | setup (3s) | Transfer the ticket claim to another ticket staff member. | referenced in suite |
| `tlock` | - | Tickets | Ticket staff (checked in handler) | - | setup (3s) | Lock the ticket owner from sending messages in this ticket. | referenced in suite |
| `tunlock` | - | Tickets | Ticket staff (checked in handler) | - | setup (3s) | Unlock the ticket owner so they can send messages again. | referenced in suite |
| `tcategory` | - | Tickets | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Set (or reset) the category where new ticket channels are created. | referenced in suite |
| `tblacklist` | - | Tickets | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Block/unblock members from opening tickets: add <member> [reason], remove <member>, list. | referenced in suite |
| `tstats` | - | Tickets | Ticket staff (checked in handler) | - | setup (3s) | Show ticket statistics (open, opened/closed by type, staff, response, ratings). | referenced in suite |
| `clr` | color | Tickets | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Send or edit the color roles panel. | referenced in suite |
| `panels` | allpanels | Admin | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Send all panels (ticket, color, games, picture) in this channel and refresh the TempVoice lobby. | referenced in suite |
| `games` | العاب, ألعاب, لعب | Admin | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Publish or edit the games roles panel. | referenced in suite |
| `p` | picture | Admin | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Send the Picture role panel in this channel. | referenced in suite |
| `lvl` | lv2 | Levels | Level Manager (admin / coinsManagerRole) | - | setup (3s) | Raise a member level by 1-100 levels. | referenced in suite |
| `rst` | - | Levels | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Reset all coins and levels for every member. | referenced in suite |
| `wlc` | - | Welcome | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Send a test welcome card to the welcome channel. | referenced in suite |
| `joinvc` | join | Voice | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Make the bot join a voice channel and stay (your channel by default). | referenced in suite |
| `tst` | - | Voice | Admin (Administrator / ManageGuild / admin role) | ManageChannels | setup (3s) | Create test voice channels tst1..tst20 (missing ones only). | referenced in suite |
| `tstdel` | tstclear | Voice | Admin (Administrator / ManageGuild / admin role) | ManageChannels | setup (3s) | Delete the test voice channels tst1..tst20 (all of them). | referenced in suite |
| `tvpanel` | - | Voice | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Post (or refresh) the TempVoice lobby panel in the configured panel channel. | referenced in suite |
| `leavevc` | - | Voice | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Leave the voice channel and stop staying 24/7. | referenced in suite |
| `setprefix` | - | Admin | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Change the command prefix (saved in the database). | referenced in suite |
| `autorole` | - | Admin | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Set the role given to new members (off to disable). | referenced in suite |
| `welcome` | - | Admin | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Welcome settings: on \| off \| first <#channel> \| gif <#channel>. | referenced in suite |
| `logs` | - | Admin | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Set log channels. Keys: logs, moderationLogs, deletedMessages, editedMessages, serverLogs, ticketLogs, memberLogs, joinLogs, inviteLogs, roleLogs, channelLogs, voiceLogs, protectionLogs, bulkDeleteLogs, leaveLog. Use "reset" to go back to the default. | referenced in suite |
| `rules` | قوانين | Admin | Admin (Administrator / ManageGuild / admin role) | - | setup (3s) | Send the server rules embeds in this channel (replaces the previous rules message). | referenced in suite |

## Slash commands registered by Glory (19, plus 21 music slash commands = 40 guild commands)

All definitions set no `defaultMemberPermissions` today (authorization is checked inside each handler with `You don't have permission!`).

| Command | Options / subcommands | Handler authorization | Validation & errors | Tests |
| --- | --- | --- | --- | --- |
| `/vc` | channel (voice/stage, required) | isAdmin | Reports if the bot cannot join | integration: slash flow |
| `/add` | coins user amount action:add|remove; staff role | coins: isLevelManager; staff: isStaffManager | amount >= 1 (builder min 1, rechecked) | integration: slash flow |
| `/level` | add user amount (1-100) | isLevelManager | range rechecked; member fetch failure -> Member not found | integration: slash flow |
| `/emoji` | add|remove|reset|list | isAdmin | invalid emoji/unknown sticker rejected | integration: slash flow |
| `/shop` | open|list|add|remove|price|change | list: public; open/add/remove/price/change: isShopManager | missing image/price change rejected; image fetch errors abort mutation | integration: slash flow + shop tests |
| `/badwords` | add|remove|list | isAdmin | empty parsed list rejected; duplicates reported | unit tests for badwords list; slash handler not directly asserted |
| `/warn` | on|off | isAdmin | toggle state messages | integration: warn tests |
| `/bost` | none | public | booster claim failure reported | integration: boost tests |
| `/all` | role (optional) | isAdmin | loops roster; reports permission/hierarchy failures | not directly asserted |
| `/off` | badwords | isAdmin | unknown system rejected | not directly asserted |
| `/on` | badwords | isAdmin | unknown system rejected | not directly asserted |
| `/xp` | speed, text_xp, voice_xp, cooldown (all optional) | isLevelManager | speed > 0 check; builder range limits | not directly asserted |
| `/lvl` | add|edit|remove|list | isLevelManager | edit restricted to coinsManagerRole; image required for edit | integration: lvl image tests |
| `/logs` | category (optional category channel) | server owner or staffManagerRole | setup errors returned | integration: logs test |
| `/rec` | save|restore | server owner or staffManagerRole | restore requires existing snapshot; no confirmation today (bug A11) | integration: /rec test |
| `/rst` | none | isAdmin | no confirmation, no pre-action backup today (A11) | integration: /rst test |
| `/gif` | url (required) | hard-coded channel 1583509729496404240 | rejected outside channel | not directly asserted |
| `/pic` | url (required) | hard-coded channel 1583509751495532784 | rejected outside channel | not directly asserted |

### Music slash commands (21, separate registry `src/musicbot/commands`)

`/play`, `/queue`, `/nowplaying`, `/pause`, `/resume`, `/skip`, `/previous`, `/stop`, `/leave`, `/clear`, `/loop`, `/repeat`, `/shuffle`, `/move`, `/remove`, `/jump`, `/volume`, `/panel`, `/help`, `/artist`, and `/playlist` (`create`, `list`, `view`, `add`, `remove`, `clear`, `rename`, `delete`, `play`, `share`). Voice/permission guards live in `src/musicbot/utils/guards.js`; all are available to everyone in the guild and use the player for the member's voice channel. Saved playlists are stored per guild (`musicPlaylists.<guildId>`) and enforce per-owner ownership; sharing is explicit per playlist. Tested by `tests/artist-playlist.js` and `tests/saved-playlists.js`; real Discord playback and Spotify credentials are not live-verified.

## 777 commands (37, prefix `777`, SQLite economy/games)

All 777 commands share a 20s global cooldown per user (`src/bot777/utils/cooldown.js`) plus optional per-command cooldown (ms). Admin commands check `isCoinAdmin` (role `1561045275643215992` or `OWNER_ID` env); `emojicheck` checks `OWNER_ID`. Error replies are Arabic embeds (`lang.*`); errors are caught by the handler and replied with the generic error text. Coverage: **no dedicated automated tests exist for the 777 module** (audit gap).

| Command | Aliases | Category | Access | Cooldown | Notes | Tests |
| --- | --- | --- | --- | --- | --- | --- |
| `777autohunt` | ah | animals | everyone | 30000ms | صيد تلقائي لعدد من المرات (777autohunt 10) | none |
| `777battle` | b | animals | everyone | 15000ms | حارب بحيوانك | none |
| `777boss` | - | animals | everyone | 60000ms | حارب البوس | none |
| `777crate` | - | animals | everyone | global 20s only | افتح Crate (777crate open) | none |
| `777dismantle` | - | animals | everyone | global 20s only | فك سلاح وخد Essence (777dismantle weapon_sword) | none |
| `777equip` | - | animals | everyone | global 20s only | جهّز سلاح (777equip weapon_sword) | none |
| `777hunt` | h | animals | everyone | 15000ms | اصطياد حيوانات | none |
| `777inv` | inventory, bag | animals | everyone | global 20s only | يعرض الحقيبة | none |
| `777lootbox` | lb | animals | everyone | global 20s only | افتح Lootbox (777lootbox open) | none |
| `777top` | leaderboard, lb | economy | everyone | global 20s only | قائمة المتصدرين (cowoncy/zoo/level/luck) | none |
| `777rename` | - | animals | everyone | global 20s only | سمّي حيوانك (777rename cat ميشو) | none |
| `777sacrifice` | sac | animals | everyone | global 20s only | ضحّي بحيوانات عشان تاخد Essence | none |
| `777sell` | - | animals | everyone | global 20s only | بيع الحيوانات (777sell <animal> <count\|all> \| 777sell all) | none |
| `777team` | - | animals | everyone | global 20s only | عرض/تعديل فريقك (777team set 1 cat) | none |
| `777weapon` | weapons | animals | everyone | global 20s only | عرض/شراء الأسلحة (777weapon buy weapon_sword) | none |
| `777zoo` | z | animals | everyone | global 20s only | يعرض حديقة الحيوانات بتاعتك | none |
| `777zoodex` | owodex, dex | animals | everyone | global 20s only | يعرض الحيوانات اللي اكتشفتها | none |
| `777addcoins` | addcoin | economy | coin admin | global 20s only | إضافة كوينز لعضو (لإدارة الكوينز فقط) | none |
| `777buy` | - | economy | everyone | global 20s only | شراء من المتجر | none |
| `777checklist` | tasks | economy | everyone | global 20s only | قائمة المهام اليومية | none |
| `777cowoncy` | cash, balance, bal, money | economy | everyone | global 20s only | يعرض رصيدك | none |
| `777curse` | لعن | economy | everyone | 5000ms | العن حد وقلل حظه (مزاح) | none |
| `777daily` | - | economy | everyone | 5000ms | المكافأة اليومية | none |
| `777give` | transfer | economy | everyone | global 20s only | تحويل كوينز لعضو | none |
| `777luck` | حظ | economy | everyone | global 20s only | يعرض مستوى الحظ بتاعك | none |
| `777my` | profile, me | economy | everyone | global 20s only | ملفك الشخصي | none |
| `777pray` | صل | economy | everyone | 5000ms | صلّي عشان تزود حظك | none |
| `777quest` | - | economy | everyone | global 20s only | المهام | none |
| `777removecoins` | removecoin, takecoins | economy | coin admin | global 20s only | خصم كوينز من عضو (لإدارة الكوينز فقط) | none |
| `777setcoins` | setcoin | economy | coin admin | global 20s only | تعيين رصيد عضو (لإدارة الكوينز فقط) | none |
| `777shop` | store | economy | everyone | global 20s only | المتجر | none |
| `777vote` | - | economy | everyone | global 20s only | لينك التصويت | none |
| `777wheel` | spin, عجلة | economy | everyone | 5000ms | لف عجلة الحظ (مرة يومياً مجاني، أو ادفع 1000 كوين) | none |
| `777emojicheck` | emoji-check | utility | bot owner (OWNER_ID) | global 20s only | فحص إيموجيات التطبيق (مالك البوت فقط) | none |
| `777help` | commands, اوامر | utility | everyone | global 20s only | قائمة أوامر 777 | none |
| `777ping` | - | utility | everyone | global 20s only | يعرض سرعة البوت | none |
| `777prefix` | - | utility | everyone | global 20s only | يعرض البريفكس | none |

## Non-command message triggers

- `رانك` in the rank room -> rank card (`src/events/messageCreate.js`).
- Text `.play <query>` / `play <query>` -> music playback.
- `afk [reason]` -> AFK system; mentions/replies notify AFK users.
- `777…` -> 777 system.
