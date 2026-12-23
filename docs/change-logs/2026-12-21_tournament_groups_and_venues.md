# 2026-12-21 — Tournament groups on create, best third-placed teams, fields / courts

Three changes for league and league + knockout tournaments:

1. **Set the format when you create the tournament.** `POST /tournaments`
   now takes the same `league`, `qualification`, `knockout` settings as
   `PUT /tournaments/:id/format`, so the organizer can say "8 teams, groups of
   4, top 2 go through" in one step.
2. **Best third-placed teams.** New `qualification.bestThirdPlaced` flag: the
   best teams just below the cut also go to the knockout.
3. **Fields and courts.** New `venues` setting: how many fields (football,
   futsal) or courts (tennis, badminton, padel…) are played on at the same
   time. Every match gets a field / court and a time slot.

## Endpoints

| Method | Path | Change |
| --- | --- | --- |
| `POST` | `/tournaments` | Optional `league`, `qualification`, `knockout`, `venues` |
| `PUT` | `/tournaments/:id/format` | New `qualification.bestThirdPlaced` and `venues`; `teamsPerGroup` alone sets the group count |
| `POST` | `/tournaments/:id/league/fixtures` | Matches get `venue`, `venueName`, `timeSlot` |
| `POST` | `/tournaments/:id/knockout/bracket` | Matches get `venue`, `venueName`, `timeSlot` |

## `POST /tournaments`

New optional fields (same shapes and rules as `PUT /tournaments/:id/format`):

| Field | Type | Notes |
| --- | --- | --- |
| `league` | object | `groupCount`, `teamsPerGroup`, `roundRobin`, `points`, `playDays`… |
| `qualification` | object | `qualifyPerGroup`, `bestOfRest`, `bestThirdPlaced`, `seeding` |
| `knockout` | object | `legs`, `thirdPlaceMatch`, `drawResolution`… |
| `venues` | int | 1–20, default `1` |

Settings are checked against `maxTeams`. Anything not sent starts at its
default, as before. `400 INVALID_FORMAT_SETTINGS` (nothing is created) when the
settings don't fit, e.g. `groupCount: 5` with `maxTeams: 8`.

Example: 8 teams, 2 groups of 4, top 2 plus the 2 best thirds, 3 fields:

```json
{
  "title": "Summer Cup",
  "groupId": "665f1a2b3c4d5e6f7a8b9c0d",
  "maxTeams": 8,
  "format": "LEAGUE_KNOCKOUT",
  "league": { "teamsPerGroup": 4 },
  "qualification": { "qualifyPerGroup": 2, "bestThirdPlaced": true },
  "venues": 3
}
```

The tournament now also stores:

| Field | Type | Notes |
| --- | --- | --- |
| `sportType` | string \| null | The group's sport at creation |
| `venueType` | `FIELD` \| `COURT` | `FIELD` for football / futsal, `COURT` for every other sport. Older tournaments: treat missing as `FIELD` |

## Groups from `teamsPerGroup`

When `league.teamsPerGroup` is sent **without** `groupCount`, the group count
is `maxTeams ÷ teamsPerGroup`, rounded up:

| maxTeams | teamsPerGroup | Groups |
| --- | --- | --- |
| 8 | 4 | 2 |
| 10 | 4 | 3 |
| 16 | 4 | 4 |

An explicit `groupCount` always wins. Applies to create and to
`PUT /tournaments/:id/format`.

## `qualification.bestThirdPlaced`

| Field | Type | Rules |
| --- | --- | --- |
| `bestThirdPlaced` | bool | Default `false` (or `true` when `bestOfRest` > 0) |

"Third" means the place just below the cut: third when `qualifyPerGroup` is 2,
second when it is 1.

- With `bestOfRest` also sent, exactly that many go through.
- Without `bestOfRest`, enough go through to reach the next bracket size, at
  most one per group:

| Groups × qualifyPerGroup | Extra teams | Qualifiers |
| --- | --- | --- |
| 2 × 2 | 2 | 6 (2 byes) |
| 3 × 2 | 2 | 8 |
| 4 × 2 | 4 | 12 (4 byes) |
| 6 × 2 | 4 | 16 |

`400 INVALID_FORMAT_SETTINGS` when `bestThirdPlaced` is on with only one group,
or `bestThirdPlaced: false` is sent together with `bestOfRest` > 0.

Responses echo both `bestOfRest` and `bestThirdPlaced`. Qualification and
seeding work as before (best-of-rest teams are the last tier).

## `venues` (fields / courts)

| Field | Type | Rules |
| --- | --- | --- |
| `venues` | int | 1–20, default `1` |

`PUT /tournaments/:id/format` replaces all settings, so send `venues` again
there or it goes back to 1. The response includes `venues` and `venueType`.

**League fixtures**: within each play day, matches are put into time slots of
up to `venues` matches played side by side. A team never plays twice in one
slot, and teams that just played are rested for the next slot where possible.
A match never moves to another play day. With 1 venue the order is the same as
before.

**Knockout**: each round (and each leg) is spread over the venues in bracket
order. Byes get no venue.

Each match now has:

| Field | Type | Notes |
| --- | --- | --- |
| `venue` | int \| null | 1-based field / court number |
| `venueName` | string \| null | `"Field 2"` or `"Court 1"`, from `venueType` |
| `timeSlot` | int \| null | Matches with the same slot are played at once. League: within the play day. Knockout: within the round |

All three are `null` on byes and on matches generated before this change.
Regenerate fixtures / the bracket to fill them in.

## App

- Create tournament form: for League / League + Knockout, add "Teams per
  group", "Teams going through per group" and a "Best third-placed teams also
  go through" toggle; for all formats, a "Fields" (football) or "Courts"
  (other sports) count.
- Schedule tab: under each day header, group matches by `timeSlot`
  (e.g. **Round 1** → Field 1: A v B, Field 2: C v D, Field 3: E v F) and show
  `venueName` on each match card.

## Not covered

- `kickoffAt` is still per day only; time slots carry no clock time (there is
  no match duration on tournaments yet).
- Venue names are numbered only; custom names ("Centre court") aren't
  supported.
