# 2026-12-21 — Tournament play days (league in 1–3 days)

The organizer can now choose how many days the league is played over: **1, 2 or
3**. Matchdays are split across those days, and every league match says which
day it is on.

## Endpoints

| Method | Path | Change |
| --- | --- | --- |
| `PUT` | `/tournaments/:id/format` | New `league.playDays` setting |
| `POST` | `/tournaments/:id/league/fixtures` | Matches get `playDay` (and `kickoffAt`) |

## `PUT /tournaments/:id/format`

New optional field in `league`:

| Field | Type | Rules |
| --- | --- | --- |
| `playDays` | int | 1–3, default `1` (all matchdays on one day) |

`400 INVALID_FORMAT_SETTINGS` when:

- `playDays` is outside 1–3, or
- the tournament has both `startDate` and `endDate` and `playDays` is longer
  than that span (e.g. `playDays: 3` on a 2-day tournament).

The response echoes `league.playDays`. Like any league setting, changing it
before the league starts resets the draw and fixtures; regenerate fixtures
afterwards.

## `POST /tournaments/:id/league/fixtures`

Matchdays are split over `playDays` days in order, as evenly as possible, with
earlier days taking the extra matchday:

| Matchdays | playDays | Day 1 | Day 2 | Day 3 |
| --- | --- | --- | --- | --- |
| 7 | 1 | 1–7 | | |
| 7 | 2 | 1–4 | 5–7 | |
| 7 | 3 | 1–3 | 4–5 | 6–7 |
| 2 | 3 | 1 | 2 | |

There are never more days than matchdays.

Each league match now has:

| Field | Type | Notes |
| --- | --- | --- |
| `playDay` | int \| null | 1-based day of the league. `null` on fixtures generated before this change |
| `kickoffAt` | date \| null | `startDate` + (`playDay` − 1) days, same time of day as `startDate`; `null` when the tournament has no `startDate` |

`sequence` (play order) still avoids a team playing twice in a row, but only
within a day: a match is never moved to an earlier day for that.

## App

In the Schedule tab, group matchdays under a day header using `playDay`
(e.g. **Day 1 · 31 Dec** → Matchday 1, Matchday 2, …), with the date from
`kickoffAt`. Add a "Play days" picker (1 / 2 / 3) to the league format settings.

## Not covered

Knockout matches are not assigned play days yet.
