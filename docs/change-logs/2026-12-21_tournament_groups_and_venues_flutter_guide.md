# 2026-12-21 — Tournament groups, best thirds, fields / courts: Flutter integration guide

Backend change log: `2026-12-21_tournament_groups_and_venues.md`.
No new routes. Existing tournament routes take new optional fields and return
new fields. Older tournaments and matches may not have the new fields, so
parse every new field as nullable and use the defaults below.

Every response is wrapped as `{ "data": … }` (use `unwrapData`). Errors come
back as `{ "message": "…" }` (use `guardApi`). Bad settings return
`400 INVALID_FORMAT_SETTINGS` with a readable `message`: show it as is.

---

## 1. The flow

| Step | Screen | Call |
| --- | --- | --- |
| 1 | Create tournament form | `POST /tournaments` (now with format settings) |
| 2 | Edit format later (optional) | `PUT /tournaments/:id/format` |
| 3 | Group draw | `POST /tournaments/:id/league/draw` (unchanged) |
| 4 | Generate league schedule | `POST /tournaments/:id/league/fixtures` → matches carry `venue`, `venueName`, `timeSlot` |
| 5 | Schedule tab | `GET /tournaments/:id` → `matches[]` |
| 6 | Knockout bracket | `POST /tournaments/:id/knockout/bracket`, `GET /tournaments/:id/bracket` → matches carry the same new fields |

---

## 2. Create tournament form (`POST /tournaments`)

Show these fields according to the chosen `format`:

| UI field | JSON | Show for | Default |
| --- | --- | --- | --- |
| Teams per group | `league.teamsPerGroup` (int 3–8) | LEAGUE, LEAGUE_KNOCKOUT | empty = one table |
| Teams going through per group | `qualification.qualifyPerGroup` (int ≥ 1) | LEAGUE_KNOCKOUT | 2 |
| "Best third-placed teams also go through" toggle | `qualification.bestThirdPlaced` (bool) | LEAGUE_KNOCKOUT, only when more than 1 group | off |
| How many best thirds (optional, advanced) | `qualification.bestOfRest` (int) | when the toggle is on | empty = server fills the bracket |
| Third place match toggle | `knockout.thirdPlaceMatch` (bool) | KNOCKOUT, LEAGUE_KNOCKOUT | off |
| Fields / Courts count | `venues` (int 1–20) | all formats | 1 |

- Number of groups shown in the UI = `ceil(maxTeams / teamsPerGroup)`.
  Don't send `league.groupCount` together with `teamsPerGroup` unless the
  user sets it; the server works it out from `maxTeams`.
- Label the venues field from the group's sport: **"Fields"** for `football`
  / `futsal`, **"Courts"** for every other sport (tennis, badminton, padel…).
- When the toggle is off, don't send `bestOfRest`.
- Leave out keys the user didn't touch.

Request example (8 teams, 2 groups of 4, top 2 plus best thirds, 3 fields):

```json
{
  "title": "Summer Cup",
  "groupId": "665f1a2b3c4d5e6f7a8b9c0d",
  "maxTeams": 8,
  "format": "LEAGUE_KNOCKOUT",
  "startDate": "2027-01-10T09:00:00.000Z",
  "league": { "teamsPerGroup": 4 },
  "qualification": { "qualifyPerGroup": 2, "bestThirdPlaced": true },
  "knockout": { "thirdPlaceMatch": true },
  "venues": 3
}
```

Tournament fields in the response (and in `GET /tournaments/:id` → `tournament`):

```json
{
  "_id": "…",
  "format": "LEAGUE_KNOCKOUT",
  "maxTeams": 8,
  "sportType": "football",
  "venueType": "FIELD",
  "settings": {
    "league": { "groupCount": 2, "teamsPerGroup": 4, "playDays": 1, "…": "…" },
    "qualification": {
      "qualifyPerGroup": 2,
      "bestOfRest": 2,
      "bestThirdPlaced": true,
      "seeding": "CROSS_GROUP"
    },
    "knockout": { "legs": 1, "thirdPlaceMatch": true, "…": "…" },
    "venues": 3
  }
}
```

| Field | Type | If missing |
| --- | --- | --- |
| `venueType` | `"FIELD"` \| `"COURT"` | `"FIELD"` |
| `sportType` | string? | — |
| `settings.venues` | int | `1` |
| `settings.qualification.bestThirdPlaced` | bool | `bestOfRest > 0` |

How many best thirds go through when the user doesn't pick a number
(for a summary line like "Top 2 + 2 best thirds → 6 teams"):

| Groups × per group | Best thirds | Knockout teams |
| --- | --- | --- |
| 2 × 2 | 2 | 6 |
| 3 × 2 | 2 | 8 |
| 4 × 2 | 4 | 12 |
| 6 × 2 | 4 | 16 |

Use `settings.qualification.bestOfRest` from the response; don't work it
out on the client.

---

## 3. Edit format (`PUT /tournaments/:id/format`)

Same `league` / `qualification` / `knockout` / `venues` body plus `format`.

⚠️ This replaces **all** settings: always send the full current settings
(including `venues`), or anything left out goes back to its default.

The response also has `venues`, `venueType` and `preview` (`groups`,
`teamsPerGroup[]`, `qualifiers`, `byes`, `matches`). Use `preview` for the
summary card.

---

## 4. Matches: new fields

On every match (league fixtures and knockout):

```json
{
  "_id": "…",
  "stage": "LEAGUE",
  "playDay": 1,
  "matchday": 1,
  "timeSlot": 1,
  "venue": 2,
  "venueName": "Field 2",
  "homeTeamId": "…",
  "awayTeamId": "…"
}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `venue` | int? | Field / court number, 1-based |
| `venueName` | string? | Ready to show: `"Field 2"`, `"Court 1"` |
| `timeSlot` | int? | Matches with the same slot are played at the same time. League: within a `playDay`. Knockout: within a round |

All three are `null` on byes and on matches made before this change.
When they are null, show the match as before (no venue chip, no slot grouping).

---

## 5. Schedule tab layout

Sort by `sequence` (already in play order), then group:

```
Day 1 · 10 Jan              ← playDay + kickoffAt
  Slot 1                    ← timeSlot
    Field 1   A1 vs A2
    Field 2   B1 vs B2
    Field 3   A3 vs A4
  Slot 2
    Field 1   …
```

- Knockout: group by round, then `timeSlot`, with `venueName` on each card.
- With `settings.venues == 1` you can skip the slot headers and only show the
  venue chip.

---

## 6. Dart models (add to the existing ones)

```dart
enum VenueType { field, court }

VenueType venueTypeFrom(String? v) =>
    v == 'COURT' ? VenueType.court : VenueType.field;

// Tournament
final String? sportType;          // json['sportType']
final VenueType venueType;        // venueTypeFrom(json['venueType'])
final int venues;                 // json['settings']?['venues'] ?? 1

// QualificationSettings
final int bestOfRest;             // json['bestOfRest'] ?? 0
final bool bestThirdPlaced;       // json['bestThirdPlaced'] ?? (bestOfRest > 0)

// TournamentMatch
final int? venue;                 // json['venue']
final String? venueName;          // json['venueName']
final int? timeSlot;              // json['timeSlot']
```

Client-side label for the form, before the tournament exists:

```dart
bool isFieldSport(String sport) =>
    const ['football', 'futsal'].contains(sport.toLowerCase());
String venuesLabel(String sport) => isFieldSport(sport) ? 'Fields' : 'Courts';
```

---

## 7. Not covered yet

- Time slots have no clock time (no match length on tournaments); only the day
  has a `kickoffAt`.
- Venue names are numbers only ("Field 1"); no custom names.
