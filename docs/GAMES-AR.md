# الألعاب — Arabic `!` games

Batch 1 of the games suite: the shared engine, five group games and four solo
race games. Everything runs off the `!` prefix and shares one points system.

## Commands

| Command                       | What it does                                                                                                          |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `!روليت` / `!roulette`        | Wheel picks a player, that player eliminates someone or withdraws, until two remain, then the wheel picks the winner. |
| `!كراسي` / `!chairs`          | Musical chairs: one chair fewer than players, the ones left standing are out.                                         |
| `!قنبلة` / `!bomb`            | Answer correctly to pass the bomb; a wrong answer or a timeout explodes on the holder.                                |
| `!xo`                         | Knock-out XO tournament, two players per match.                                                                       |
| `!حجر` / `!rps`               | Rock-paper-scissors tournament, best of three, hidden picks.                                                          |
| `!رتب` / `!scramble`          | Scrambled Arabic word, first correct answer wins.                                                                     |
| `!عواصم` / `!capitals`        | Guess the capital, first correct answer wins.                                                                         |
| `!اعلام` / `!flags`           | Guess the country from its flag.                                                                                      |
| `!رياضيات` / `!math`          | Fast arithmetic.                                                                                                      |
| `!نقاطي` / `!mypoints`        | Your rank, points, wins, streak and fastest answer.                                                                   |
| `!المتصدرين` / `!leaderboard` | Top ten by game points.                                                                                               |
| `!الغاء` / `!cancel`          | Host (or an admin) cancels the game in this channel.                                                                  |
| `!تصفير [@member]`            | Admin: reset one player's game stats, or the whole server.                                                            |
| `!الالعاب` / `!اوامر`         | The games help card.                                                                                                  |

The games never take a name the bot already owns (`help`, `top`, `games`,
`العاب`, …): those keep working exactly as before.

## One game per channel

- A game holds a channel lock in the store (`games.ar.locks`), not only in
  memory, so a second `!` game in the same channel is refused until the first
  ends, is cancelled, or times out.
- Every game phase has its own timeout, and each timeout ends or advances the
  game, so a channel is never left locked by an idle game.
- On boot the lock table and any stored session are cleared: a crash or a
  restart cannot leave a channel stuck.
- A lock older than two hours is treated as stale and freed automatically.

## Points

- The wallet is the existing economy (`app.coins` → `coins.<guild>.<user>`);
  there is no second balance.
- A win pays `winPoints` (default 10) plus a streak bonus (`streakStep` per
  consecutive win, capped at `streakCap`) multiplied by the happy-hour
  multiplier (default ×2 between 21:00 and 23:00, local time).
- Game counters live next to the existing game stats
  (`games.stats.<guild>.<user>`), so `/games profile` and the leaderboard still
  work and the two game systems share one record.
- Tuning lives in `games.ar.config.<guild>`:
  `{ winPoints, streakStep, streakCap, happyHour: { enabled, from, to, multiplier } }`.

## Layout

```
src/games/ar/index.js    facade: ! commands, lobby, channel lock, points wiring
src/games/ar/group.js    roulette, chairs, bomb, xo, rps
src/games/ar/solo.js     scramble, capitals, flags, math
src/games/ar/session.js  live sessions + timers + restart cleanup
src/games/ar/locks.js    persisted per-channel lock
src/games/ar/points.js   shared points, streaks, happy hour, leaderboard
src/games/ar/text.js     Arabic answer matching
src/games/ar/data.js     Arabic word / capital / flag banks
tests/games-ar.js        17 tests (lock, recovery, points, every game)
```

Hooks: `src/app.js` (`app.gamesAr`), `src/events/messageCreate.js` (runs before
the other command handlers), `src/events/interactionCreate.js` (`ga:` buttons),
`index.js` (timers cleared on shutdown).
