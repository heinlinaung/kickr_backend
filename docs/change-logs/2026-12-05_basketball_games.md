# 2026-12-05 — Basketball pickup games

New routes under **`/events/:id/basketball/*`** (see `src/basketball/`), for
events with `sportType: basketball`. Any other sport gets `400`. Football and
the court-sport (`/racket`) routes are unchanged. Responses are wrapped as
`{ "data": … }` like everywhere else.

Basketball has `matchProvided: false`, so its build stage is
**`ready_to_play`** (there is no `preparation`).

## Flow

| Screen | Call |
| --- | --- |
| Open "Set up games" | `GET /basketball/rules` (options + saved setup) |
| Tap format / game end / next game | `GET /basketball/preview?format=5v5&endMode=points&nextGame=winner_stays` |
| "Start games" | `PUT /basketball/setup` → `POST /basketball/teams` → `POST /basketball/games/start` → existing `PATCH /events/:id/status` → `playing` |
| "Shuffle" (on the sheet) | `POST /basketball/teams` `{ "mode": "random" }` (default `balanced`) |
| Swap two players | `POST /basketball/teams/swap` `{ playerA, playerB }` |
| Live tab | `GET /basketball/games/live` |
| +1 / +2 / +3 | `POST /basketball/games/:n/plays` `{ side: "A", type: "score", points: 3, playerId? }` |
| + Foul A / B | `POST /basketball/games/:n/plays` `{ side: "B", type: "foul", playerId? }` |
| Undo last | `POST /basketball/games/:n/undo` |
| End game | `POST /basketball/games/:n/end` |
| Next quarter / half | `POST /basketball/games/:n/next-period` (timed games only) |
| Results tab | `GET /basketball/games` |
| Standings | `GET /basketball/standings` |

`plays`, `undo`, `end` and `games/start` all return the same body as
`GET games/live`, so the screen can redraw from the response.

## Setup options

| Field | Values | Default |
| --- | --- | --- |
| `format` | `5v5` (full court), `4v4` (full court), `3v3` (half court) | `5v5` |
| `endMode` | `points` (first to N, win by 2), `quarters` (4 × 10), `halves` (2 × 12) | `points` |
| `target` | 11 / 15 / 21, only for `points` | 21 |
| `periodMinutes` | 1–30, only for timed modes | 10 / 12 |
| `nextGame` | `winner_stays`, `both_out` | `winner_stays` |
| `maxWins` | 1–10 or `null` (no limit), only for `winner_stays` | 3 |

Preview / setup return the footer numbers, for example
`{ teams: 3, teamSizes: [6, 6, 5], extraPlayers: 2, summary: "3 teams of 5", subsNote: "2 extra players join the first teams as subs", canStart: true }`.

## Rules the backend applies

- **Teams**: full teams of the format size. Extra players join the first
  teams as subs. Teams are named `Team A`, `Team B`, …
- **Game 1**: Team A vs Team B. Every other team waits in order (`upNext`).
- **First to N**: the basket that reaches the target with a 2-point lead ends
  the game on its own (`ended: true`) and creates the next game.
- **Timed games**: the clock runs on the device. Call `end` when time is up.
  A tied game can't end (`400`).
- **Winner stays**: the winner stays on and plays the next waiting team; the
  loser goes to the back of the line. After `maxWins` wins in a row the
  winner goes off too.
- **Both out**: both teams go to the back and the next two teams come in.
- **Fouls**: team fouls per game (per period in timed games). `inBonus` is
  true once the other team has 5.
- **Undo last**: removes the last play. On a new game that has no plays yet,
  it reopens the previous game: the line and win streak are restored, and if
  that game ended on its winning basket, the basket is taken back too.
- **Who can score**: owner, admin, or the group referee. Scoring only works
  while the event is `playing` or `after_match`.

## `GET games/live`

```json
{ "data": {
  "game": {
    "matchNumber": 3, "gameNumber": 3, "court": "Main court", "status": "live",
    "rulesLabel": "First to 21 · win by 2", "period": 1, "periods": 1,
    "teamA": { "name": "Team A", "letter": "A", "score": 17, "fouls": 2,
               "foulLimit": 5, "inBonus": false, "winsInRow": 2,
               "label": "2 wins in a row", "players": [ … ] },
    "teamB": { "name": "Team B", "letter": "B", "score": 15, "fouls": 3,
               "foulLimit": 5, "inBonus": false, "winsInRow": 0,
               "label": "Challenger", "players": [ … ] },
    "plays": [ { "_id": "…", "side": "A", "team": "Team A", "type": "score",
                 "points": 3, "playerName": "Gabriel", "scoreA": 17, "scoreB": 15 } ]
  },
  "upNext": { "label": "Plays the winner",
              "teams": [ { "name": "Team C", "letter": "C", "players": ["Thant 13", "Thant 6", "…"] } ] },
  "results": 2
} }
```

`plays` is newest first. Each play carries the score after it (`17–15`).
