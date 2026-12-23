# 2026-12-23 — Tennis, badminton and padel tournaments: set scores

A result only stored the sets each side won. It now also stores the score of
every set.

## `PATCH /matches/:id/result`: new `sets`

```json
{
  "sets": [
    { "home": 21, "away": 19 },
    { "home": 18, "away": 21 },
    { "home": 21, "away": 15 }
  ]
}
```

- In play order; `home` / `away` are the match's home and away teams.
- `homeGoals` / `awayGoals` (sets won, here `2–1`) are worked out by the server.
  They can be left out; if sent, they must match.
- Optional: sending only `homeGoals` / `awayGoals` still works. Set scores
  already saved are kept if the sets won stay the same, and cleared otherwise.
- A forfeit has no set scores (`sets` is `null`).

## Rules

| Sport | One set | Valid | Rejected |
| --- | --- | --- | --- |
| Badminton | First to 21, win by 2, max 30 | 21–19, 22–20, 30–29 | 21–20, 25–20, 31–29 |
| Tennis and padel | First to 6 games, win by 2, max 7 | 6–4, 7–5, 7–6 | 6–5, 7–4, 8–6 |

The match must be finished (1 set won in best of 1, 2 in best of 3), with no set
after it was decided. Otherwise `400 INVALID_REQUEST`, as for `sets` with
`forfeit` or on any other sport.

## Where it comes back

- Matches: `sets` (`[{ home, away }]` or `null`).
- Bracket: `score.sets`, present only when set scores were saved.

Results saved before this change have no `sets`. Standings are unchanged: they
still count sets won, not points.
