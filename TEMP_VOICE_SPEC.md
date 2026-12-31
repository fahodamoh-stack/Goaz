# TempVoice: what was added

This branch keeps the existing TempVoice build (`src/systems/tempVoice.js`) and adds
only the parts of the spec it did not have. Nothing was rebuilt or replaced: the
18-button control card, its emoji mapping, the music panel, the waiting room, the
claim/transfer locks and the expiry timers all work exactly as before.

## What was already there

Join-to-create from one creator room, one room per member, the control panel in the
room chat, the music panel, the panel sweep, name / limit / privacy / waiting room /
chat toggle / trust / invite / kick / region / block / claim / transfer / delete /
time / edit / close, records in the `tempVoice` collection, empty-room and owner-left
deletion, expiry timers restored after a restart, and the lobby panel with
`CREATE VOICE`.

## What is new

| Spec item                                                                                               | Where                                                               |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Five room types, each with its own creation room and defaults, plus the event / squad / private presets | `src/systems/tempVoiceTypes.js`, `config.tempVoice.types`           |
| Mute and deafen everyone with one press, undo the same way                                              | `TempVoice.setEveryoneMuted`, second card button                    |
| Choosing which members may speak (speaker allowlist)                                                    | `TempVoice.applySpeakers`, modal                                    |
| Join-muted with exempt roles                                                                            | `TempVoice.applyJoinVoiceState`, `config.tempVoice.exemptRoles`     |
| Chat per room: open / locked / absent, plus clear                                                       | `TempVoice.applyChatMode`, `TempVoice.clearChat`                    |
| Per-owner memory of last name, limit, lock and chat choice                                              | `TempVoice.ownerMemory` / `rememberOwner`                           |
| 11-event room log with per-event toggles, member named with avatar                                      | `src/systems/tempVoiceLog.js`, `.tvlog`                             |
| Room stats: rooms per day, busiest hour, per-member hours and rooms                                     | `src/systems/tempVoiceStats.js`, `.tvstats`                         |
| Admin roles controlling any room even locked                                                            | `TempVoice.staffRoleIds` / `isStaff`, `config.tempVoice.adminRoles` |
| One-click setup with a warning and a restore button                                                     | `src/systems/tempVoiceSetup.js`, `.tvsetup`                         |

### Room types

Five types ship in `config.json`; edit the labels, limits, chat modes, join-muted
flags or `creationChannelId` there.

| key       | label  | limit | locked | chat   | join muted | waiting room |
| --------- | ------ | ----- | ------ | ------ | ---------- | ------------ |
| `public`  | عام    | 0     | no     | open   | no         | no           |
| `squad`   | سكواد  | 10    | no     | open   | no         | no           |
| `event`   | فعالية | 0     | no     | open   | yes        | no           |
| `private` | خاص    | 5     | yes    | locked | no         | yes          |
| `quiet`   | صامت   | 0     | no     | locked | yes        | no           |

The first type is the default. Joining a type's own creation room opens that type's
room; the lobby panel also has a type menu. The owner's remembered choices win over
the type defaults.

### Emojis

No emoji was added. The four voice controls on the second card reuse the existing
set: `tvBlock` (mute all), `tvUnblock` (unmute all), `tvTrusted` (speakers),
`tvUntrust` (clear speakers), `tvWaiting` (join muted), `tvDelete` (clear chat).
Type options reuse `tvName`, `tvTrusted`, `tvTime`, `tvPrivacy`, `tvBlock`.

### Panel style

Both cards use Arabic `###` headings, kept in one constant (`PANEL_TEXT`) so the
wording is a one-line change.

## Commands

- `.tvsetup` — build the category, one creation room per type, the panel room and
  the log room. Re-running reuses what exists.
- `.tvlog` — list the eleven log events and their toggles.
- `.tvlog <event> on|off` — toggle one event.
- `.tvstats [days]` — rooms per day, busiest hour, per-member hours and rooms.
- `.tvpanel [hide|show]` — unchanged.

## Two limits worth knowing

1. **Absent chat.** Discord cannot remove a voice channel's built-in text chat, so
   `none` means members can neither read nor write it while the owner, trusted
   members and staff keep access. Otherwise the control panel would vanish with it.
2. **Log channel.** The log writes to the room `.tvsetup` creates (or
   `config.tempVoice.logChannelId`). With neither set it stays silent instead of
   spilling room events into the general log room.
