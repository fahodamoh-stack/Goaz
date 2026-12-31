# Logging

One path: every log line goes through `src/logs/dispatch.js` → `logger.sendLog`.
Nothing else sends a log card.

## Shape

- `catalog.js` — the registry. 8 categories, one entry per event with an Arabic
  and an English label, an emoji key and a colour. Adding an event = one entry
  here plus one handler in `events.js`.
- `toggles.js` — persisted switches, all under `settings.logging`:
  - `settings.logging.categories.<category>.channel` — room for the category
  - `settings.logging.categories.<category>.enabled` — category on/off
  - `settings.logging.events.<eventId>` — one event on/off
    An unset value falls back to the legacy log room that category already used, so
    an existing database keeps working untouched.
- `card.js` — the house card: lowercase title, one quoted body holding the
  member, the channel and what changed, no footer, no timestamp block. Arabic
  first (`config.logging.language`, default `ar`; `en` switches the labels).
- `dispatch.js` — resolves the toggle and the room, renders, sends. A repeated
  emit for the same target+event inside 5s is dropped, so an audit-log handler
  and a command handler never write the same action twice.
- `events.js` — one handler per Discord event, all calling `dispatch.emit`.
- `logger.js` — `sendLog` (the only sender) and the legacy `logEmbed` used by the
  ticket, protection and bad-word logs.

## Categories and events

| Category       | Key        | Room fallback     | Events                                                                                                                                                                                                            |
| -------------- | ---------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| الأعضاء        | `members`  | `memberLogs`      | join, leave, bot added/removed, nickname, role given/taken, prune, server avatar                                                                                                                                  |
| الرسايل        | `messages` | `deletedMessages` | delete, edit, bulk delete, attachment, poll, thread message delete/edit, thread create/delete/update/close/reopen/lock/unlock/member join/leave, pin, unpin, reaction removed, reactions cleared, AutoMod blocked |
| الصوت          | `voice`    | `voiceLogs`       | join, leave, move, disconnect, server mute/unmute, deafen/undeafen, stream start/stop, video start/stop, stage start/end/update, speaker invited                                                                  |
| الأكشنات       | `actions`  | `serverLogs`      | invite create/delete, emoji create/delete/update, event create/delete/update, sticker create/delete/update, soundboard add/delete/update, AutoMod rule create/delete/update                                       |
| الرومات        | `channels` | `channelLogs`     | create, delete, update, reorder, permission overwrites, webhook create/delete/update, follow                                                                                                                      |
| السيرفر        | `server`   | `serverLogs`      | update, icon, banner, boost, boost removed                                                                                                                                                                        |
| الرتب          | `roles`    | `roleLogs`        | create, delete, update, permissions, icon                                                                                                                                                                         |
| أكشنات الإدارة | `mod`      | `moderationLogs`  | ban, unban, kick, timeout, timeout removed, warn, warn removed                                                                                                                                                    |

## Commands (admin)

- `.logcat` — every category, its room, its state and how many events are on.
- `.logcat <category>` — the events of one category with their state.
- `.logcat <category> <#channel>` — route a category to a room.
- `.logcat <category> on|off` — switch a whole category.
- `.logevent <event> on|off|reset` — one event, `reset` returns to the default.
- `.logstatus` — live count plus the legacy rooms.
- `.modstats [days] [filter]` — the moderation-stats card: a row of filters
  across the top (All, Warns, Bans, Kicks, Timeouts, Unbans, Timeouts removed,
  Warns removed) plus a Needs a reason filter that carries its own count, and
  the stats body below. Pressing a filter re-renders the same card for that
  action type over the same window; the pressed filter is the primary button
  and the rest stay secondary. The window is 7 to 365 days (default 30), and
  the no-reason share follows the selected action type. The text command takes
  the same filters as a second argument (`.modstats 30 bans`, `.modstats 90
needs-a-reason`).
- `.logexport <category> <from YYYY-MM-DD> <to YYYY-MM-DD>` — writes
  `data/exports/logs-<category>-<from>_<to>-<id>.csv` and replies with the file
  attached, so the owner can download it. An empty date means "no bound".
- `.logs <key> <#channel|reset>` — unchanged: the legacy per-type rooms.

## The journal

Every line that is written is also recorded in `logJournal` (bounded to 20000
rows, oldest dropped first) with the category, event, actor, target, channel,
reason and timestamp. That is what the stats and the CSV read, so neither
depends on Discord history the bot no longer has. A moderation action is
recorded at the single `logModeration` choke point, so it counts even when the
mod category is switched off, and a command plus its audit-log echo produce one
row and one card.
