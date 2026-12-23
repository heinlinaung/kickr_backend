# 2026-12-21 — Tennis, badminton and padel tournaments: best of 1 / 3

Tennis, badminton and padel are played in sets (games), not home and away.
Tournaments of those sports (the tournament's `sportType`) now have a match
format instead.

## New setting: `bestOf`

`POST /tournaments` and `PUT /tournaments/:id/format` take a top-level `bestOf`:

| Field | Type | Notes |
| --- | --- | --- |
| `bestOf` | `1` \| `3` | Set sports only, default `1`. Ignored (dropped) for every other sport |

It comes back in `settings.bestOf`. A set-sport tournament saved before this
change has none: treat it as `1`.

## Rules for set sports

| | Set sports | Football and the rest |
| --- | --- | --- |
| League `roundRobin` | `SINGLE` by default; `DOUBLE` (play each other twice) stays **optional** | unchanged |
| Knockout `legs` | must be `1` — `400 INVALID_FORMAT_SETTINGS` for `2` | unchanged |
| Result `homeGoals` / `awayGoals` | **sets won**: winner has exactly 1 (best of 1) or 2 (best of 3), loser fewer — `1–0`, `2–0`, `2–1` | goals, as before |
| Draws | not allowed (`400 INVALID_REQUEST`) | unchanged |
| `penalties` | not allowed (`400 PENALTIES_NOT_ALLOWED`) | unchanged |
| Forfeit / walkover | recorded `1–0` (best of 1) or `2–0` (best of 3) | `3–0`, as before |

Standings are unchanged; goal difference / goals for count sets.

## Example

```json
PUT /tournaments/:id/format
{
  "format": "LEAGUE_KNOCKOUT",
  "bestOf": 3,
  "league": { "groupCount": 4 },
  "qualification": { "qualifyPerGroup": 2 }
}
```

```json
PATCH /matches/:id/result
{ "homeGoals": 2, "awayGoals": 1 }
```
