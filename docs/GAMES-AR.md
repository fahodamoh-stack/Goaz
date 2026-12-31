# الألعاب — Arabic `!` games

The full games suite: 27 games on one engine, one channel lock and one points
system, all driven by the `!` prefix.

## Group games (registration, then the bot runs the rounds)

| Command                | What it does                                                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `!روليت` / `!roulette` | Wheel picks a player, that player eliminates someone or withdraws, until two remain, then the wheel picks the winner. |
| `!مافيا` / `!mafia`    | Mafia, doctor and citizens: night kill and save, day vote, roles revealed at the end.                                 |
| `!كراسي` / `!chairs`   | Musical chairs: one chair fewer than players, whoever is standing is out.                                             |
| `!قنبلة` / `!bomb`     | Answer correctly to pass the bomb; a wrong answer or a timeout explodes on the holder.                                |
| `!جاسوس` / `!spy`      | Everyone knows the word except one; talk around it, then vote the spy out.                                            |
| `!محتال` / `!imposter` | One player got a different question; talk and vote the imposter out.                                                  |
| `!xo`                  | Knock-out XO tournament, two players per match.                                                                       |
| `!حجر` / `!rps`        | Rock-paper-scissors tournament, best of three, hidden picks.                                                          |
| `!مزاد` / `!auction`   | A box with treasure or a trap; raise or fold, the top bid opens it.                                                   |
| `!اختباء` / `!hide`    | Everyone hides behind a number; search a number and whoever is behind it is out.                                      |

## Games answered by typing in the channel

| Command               | What it does                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `!وودل` / `!woodle`   | Shared 5-letter word board, six tries: 🟩 right place, 🟨 in the word, ⬛ not there. Whoever solves it takes the points. |
| `!خمن-الرقم` / `!خمن` | The bot picked a number; every guess gets ⬆️ / ⬇️ / ✅, five tries each.                                                 |

## Solo race games (question posted, first correct answer wins)

| Command        | What it does                                                               |
| -------------- | -------------------------------------------------------------------------- |
| `!رتب`         | Scrambled letters.                                                         |
| `!اسرع`        | Fastest typist: copy the sentence exactly.                                 |
| `!عكس`         | Reversed word.                                                             |
| `!فكك`         | Letters spaced out, rebuild the word.                                      |
| `!الفراغ`      | Fill the missing word.                                                     |
| `!عواصم`       | Guess the capital.                                                         |
| `!اعلام`       | Guess the country from its flag.                                           |
| `!شعارات`      | Guess the brand from its clue.                                             |
| `!ايموجي`      | Guess the word from the emojis.                                            |
| `!رياضيات`     | Fast arithmetic.                                                           |
| `!متتاليه`     | Next number in the sequence.                                               |
| `!رتب-الارقام` | Sort five numbers ascending.                                               |
| `!صح`          | True or false.                                                             |
| `!من-هو`       | Three hints land 12 seconds apart; the earlier the guess, the more points. |
| `!الذاكرة`     | Memory board: sixteen buttons, eight pairs, one player.                    |

## Points and commands

| Command               | What it does                                               |
| --------------------- | ---------------------------------------------------------- |
| `!نقاطي`              | Your rank, points, wins, streak and fastest answer.        |
| `!المتصدرين`          | Top ten by game points.                                    |
| `!الغاء`              | Host (or an admin) cancels the game in this channel.       |
| `!تصفير [@member]`    | Admin: reset one player's game stats, or the whole server. |
| `!الالعاب` / `!اوامر` | The games card.                                            |

The games never take a name the bot already owns (`help`, `top`, `games`,
`العاب`, …): those keep working exactly as before.

## One game per channel

- A game holds a channel lock in the store (`games.ar.locks`), not only in
  memory, so a second `!` game in the same channel is refused until the first
  ends, is cancelled, or times out.
- Every phase owns a timeout (lobby 90s, votes 30s, picks 30-45s, bomb fuse
  8-12s, woodle and memory 180s), and each timeout advances or ends the game,
  so a channel is never left locked by an idle game.
- On boot the lock table and any stored session are cleared: a crash or a
  restart cannot leave a channel stuck. A game in progress at restart is
  cancelled and the channel freed rather than resumed.
- A lock older than two hours is treated as stale and freed automatically.

## Points

- The wallet is the existing economy (`app.coins` → `coins.<guild>.<user>`);
  there is no second balance.
- A win pays `winPoints` (default 10) plus a streak bonus (`streakStep` per
  consecutive win, capped at `streakCap`) multiplied by the happy-hour
  multiplier (default ×2 between 21:00 and 23:00, local time).
- Team games (mafia, spy, imposter) pay every winner; the rest of the players
  get a loss, which resets their streak.
- Game counters live next to the existing game stats
  (`games.stats.<guild>.<user>`), so `/games profile` and the leaderboard still
  work and the two game systems share one record.
- Tuning lives in `games.ar.config.<guild>`:
  `{ winPoints, streakStep, streakCap, happyHour: { enabled, from, to, multiplier } }`.

## Card style

Every message is one card: a bold lowercase title, one intro line, then a single
quoted body of bold sections. No footer, no timestamp. `src/games/ar/ui.js` is
the one place that builds it, so switching to a shared renderer later is a
single call site.

## Layout

```
src/games/ar/index.js    facade: commands, four game modes, lock, points wiring
src/games/ar/group.js    roulette, chairs, bomb, xo, rps
src/games/ar/group2.js   mafia, spy, imposter, auction, hide
src/games/ar/solo.js     the fourteen solo race games
src/games/ar/chat.js     woodle, guess number
src/games/ar/board.js    memory
src/games/ar/session.js  live sessions, keyed timers, restart cleanup
src/games/ar/locks.js    persisted per-channel lock
src/games/ar/points.js   shared points, streaks, happy hour, leaderboard
src/games/ar/text.js     Arabic answer matching
src/games/ar/data.js     Arabic word / capital / flag / brand / person banks
src/games/ar/ui.js       the card renderer
tests/games-ar.js        33 tests (lock, recovery, points, cards, every game)
```

Hooks: `src/app.js` (`app.gamesAr`), `src/events/messageCreate.js` (runs before
the other command handlers), `src/events/interactionCreate.js` (`ga:` buttons),
`index.js` (timers cleared on shutdown).
