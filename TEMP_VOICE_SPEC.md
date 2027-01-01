# TempVoice: what was added

This branch keeps the existing TempVoice build (`src/systems/tempVoice.js`) and adds
only the parts of the spec it did not have: the music panel, the waiting room, the
claim/transfer locks and the expiry timers all work as before. The room's control
card was rebuilt on request into the house card (see "The rebuilt room panel"
below); every control it had is still there, and every permission check is
unchanged.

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

## The rebuilt room panel

The room's control card is now built with the same helper as the rest of the build
(`src/ui/cardMessage.js`): a title block, one fact per line with its value in a
pill, then the controls grouped under Arabic headings. Nothing is drawn — there is
no banner image and no generated picture.

The room gets two cards, because Discord caps a Components V2 message at 40
components (nested ones included):

| Card            | Contents                                                                              |
| --------------- | ------------------------------------------------------------------------------------- |
| `لوحة الروم`    | facts (الحد، القفل), his four groups, the bitrate menu and the room-type menu         |
| `الصوت و الشات` | facts (الجميع مكتوم، دخول مكتوم، المتحدثون), the voice controls and the room settings |

### Controls and the exact label each one shows

Toggles name the action the press will take, so the card always reads as the next
step: a locked room shows `فتح الروم`.

| Group             | Control               | Label                         | What it does                                                  |
| ----------------- | --------------------- | ----------------------------- | ------------------------------------------------------------- |
| الوصول و الخصوصية | Lock / Unlock         | `قفل الروم` / `فتح الروم`     | @everyone `Connect` deny / clear                              |
| الوصول و الخصوصية | Hide / Show           | `إخفاء الروم` / `إظهار الروم` | @everyone `ViewChannel` deny / clear                          |
| الوصول و الخصوصية | Invite                | `رابط الروم`                  | the room link, plus a menu of anyone in the waiting room      |
| إعدادات الروم     | Rename                | `تغيير الاسم`                 | modal                                                         |
| إعدادات الروم     | Limit +               | `الحد +1`                     | one more (0 = no limit, so the first + sets 2)                |
| إعدادات الروم     | Limit -               | `الحد -1`                     | one fewer (below 1 turns the limit off)                       |
| إعدادات الروم     | Set Limit             | `تحديد الحد`                  | modal, exact number 0-99                                      |
| إعدادات الروم     | Bitrate               | `جودة الصوت · 64 kbps` (menu) | 64 / 96 / 128 / 256 / 384 kbps, cut to the guild's boost tier |
| الأعضاء و الوصول  | Trust                 | `توثيق عضو`                   | modal                                                         |
| الأعضاء و الوصول  | Untrust               | `إلغاء التوثيق`               | modal                                                         |
| الأعضاء و الوصول  | Block                 | `حظر عضو`                     | modal                                                         |
| الأعضاء و الوصول  | Unblock               | `فك الحظر`                    | modal                                                         |
| الإدارة و الملكية | Kick                  | `طرد عضو`                     | modal                                                         |
| الإدارة و الملكية | Transfer              | `نقل الملكية`                 | modal                                                         |
| الإدارة و الملكية | Claim                 | `المطالبة بالملكية`           | takes the room when the owner has left                        |
| الإدارة و الملكية | Delete                | `حذف الروم`                   | owner only                                                    |
| الصوت             | Mute all / Unmute all | `كتم الجميع` / `إلغاء الكتم`  | one press, undone the same way                                |
| الصوت             | Join muted            | `دخول مكتوم`                  |                                                               |
| الصوت             | Speakers              | `المتحدثون` / `مسح المتحدثين` |                                                               |
| الشات             | Chat mode             | `حالة الشات`                  | open / locked / hidden                                        |
| الشات             | Clear chat            | `مسح الشات`                   |                                                               |
| إعدادات إضافية    | Waiting room          | `غرفة الانتظار`               |                                                               |
| إعدادات إضافية    | Region                | `المنطقة`                     |                                                               |
| إعدادات إضافية    | Auto-delete timer     | `مؤقت الحذف`                  |                                                               |
| إعدادات إضافية    | Edit name and limit   | `تعديل الاسم و الحد`          |                                                               |
| إعدادات إضافية    | Close                 | `إغلاق الروم`                 | disconnects everyone else and locks                           |

### Checks

Every button and every select menu passes the same gate in `handleInteraction`:
the record is read from the channel in the customId, then staff, then
`canControl` (owner, trusted, or staff role), then `OWNER_ONLY`
(delete / transfer / close). Claim keeps its own stricter path inside the room
lock (must be inside the room, the owner must have left). Nothing was relaxed —
the selects that used to have their own copy of the check now share the gate.

### The posted cards

Four messages live in a room's chat, each with one job: the room card
(`rec.panelMessageId`, who is inside), the temp voice panel
(`rec.controlPanelMessageId`, the menus), the settings card
(`rec.voicePanelMessageId`) and the actions card (`rec.actionsMessageId`). Every
state change re-renders the same messages instead of posting new ones — including
the panel, so its labels always name what the next press will do (Lock Room while
the room is open, Unlock Room while it is locked). On boot, `restoreTimers`
re-resolves each message and re-posts the ones that are gone, so a restart never
leaves dead buttons behind.

### Why a refusal reads the way it does

`src/systems/tempVoiceDiag.js` turns a failure into one Arabic line that names the
real cause: a translated Discord code (50013 missing permissions, 50001 missing
access, 10003 gone, 429 throttled), the permission the bot is missing in that
category or channel, or the role sitting at or above the bot's top role when
Discord answers 50013 anyway. A preflight runs before a room is created and before
a channel edit; it only blocks on something it can prove, so it can never refuse a
room that would have worked. The role-position finding rides along with the error
instead: if the create really fails, the line names the role that is in the way.

### Tests

`tests/tempvoice-spec.js` covers the panel:

- every control is on the card with its label, the four group headings, the
  bitrate menu, no banner image, and both cards inside the 40-component cap;
- a stranger pressing every button, every select menu and every modal submit is
  refused and the room record does not change;
- the owner drives every control from the card (lock, hide, invite, rename, limit
  +/-, set limit, bitrate, trust, untrust, block, unblock, kick, transfer, claim);
- INVITE answers with the link and still pulls members out of the waiting room;
- the card is a real message in the room, follows every state change on that same
  message, and is re-posted after a restart;
- a failure names the real cause instead of "check my permissions";
- the temp voice panel is his reference shape in English — the system name and its
  emoji, the bold invite line, the grey trigger line naming the channel as a
  mention, the banner file, four full-width menus labelled with what they hold,
  the eleven controls inside them and no option label left in Arabic;
- the panel is a real message inside the room too, and a press from anyone but
  the room owner is refused with the same line the buttons use.

### The temp voice panel

`buildControlPanel` builds the panel once and it is posted twice: in the panel
channel and inside every room's own chat. It follows the shape of the owner's
reference screenshot — the system name with its emoji, the bold line that invites
the member in, the small grey line that explains the trigger channel (named as a
real mention, `<#id>`), the banner filling the card, then one full-width select
menu per group and the one button that opens a room:

| Menu                  | Controls                      |
| --------------------- | ----------------------------- |
| Access & privacy      | lock, hide, room link         |
| Channel settings      | rename, member limit, bitrate |
| People & access       | trust, block, kick            |
| Moderation & ownership| transfer, claim               |

The wording is English, like the rest of the bot; only the commands keep their
own language. Every option carries its application emoji, resolved by name, and a
one-line description. The type menu is not on the panel: it lives in the room,
owner only, and picking a type applies that preset to the room it is in (limit,
lock, chat mode, join-muted, and its waiting room when the preset wants one).
Typed rooms still open from a type's own creation room, as before.

Each menu carries its own prefix, `tvp:<group>`, and no room id: `panelRoomId`
resolves the room from where the press came from — the room whose chat the panel
sits in, then the room the presser owns, then the room the presser is sitting in
(which is what makes CLAIM work from the panel channel). A member with none of
those is told where a room comes from and nothing is created.

The owner-only gate is unchanged and sits in front of every option: a press from
anyone but the room owner is refused with the same line the buttons use, and the
room record does not change. Rename, limit, trust, block and kick open their
existing modals; bitrate opens the existing quality list; transfer opens the
existing picker and its confirm step; claim keeps its owner-left checks.

### Create Room moves the presser in

`CREATE VOICE` (labelled Create Room on the panel) opens a room of the default
type and carries the presser into it: `createForMember` creates the channel,
saves the record, then moves the member's voice state into the new channel with
`setChannel` — the same press, no second click, no link to follow. Discord can
only move a member who is connected to voice, so a press from outside voice
builds the room and answers with the room link, saying plainly that the move did
not happen. A refused move (missing Move Members, say) is reported the same way
and never described as success: `createForMember` marks the record with the real
outcome and the handler answers from it. The room's own card, its settings card
and its actions card are unchanged.

### The room name

`roomNameFor` in `src/systems/tempVoiceTypes.js` is the one place the pattern
lives: the server name, then `Temp vc sys` — a room in a server called Glory is
`Glory Temp vc sys`. A numbered or per-member variant keeps that shape
(`Glory Temp vc sys 2`, `Glory Temp vc sys فهد`). It names every new room and it
is the placeholder the rename modal suggests. A name nobody chose — the build's
own default or the generated pattern — is not remembered for the next room; a name
the owner typed is.
