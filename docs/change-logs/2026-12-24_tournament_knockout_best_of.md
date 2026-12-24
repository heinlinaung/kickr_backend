# 2026-12-24 — League + knockout: separate best of for the knockout phase

Tennis, badminton and padel tournaments had one `bestOf` for every match. A
`LEAGUE_KNOCKOUT` tournament can now play its league and knockout differently,
e.g. league best of 1 and knockout best of 3 or 5.

## New setting: `knockout.bestOf`

In `POST /tournaments` and `PUT /tournaments/:id/format`:

| Field | Type | Applies to |
| --- | --- | --- |
| `bestOf` (unchanged) | `1` \| `3` | League matches, and every match of `LEAGUE` / `KNOCKOUT` tournaments |
| `knockout.bestOf` (new, optional) | `1` \| `3` \| `5` | Knockout matches of `LEAGUE_KNOCKOUT` tournaments |

```json
{
  "format": "LEAGUE_KNOCKOUT",
  "bestOf": 1,
  "knockout": { "legs": 1, "bestOf": 5 }
}
```

- Left out, it defaults to `bestOf`. Older clients and tournaments saved before
  this change behave as before.
- Dropped for other sports and for `KNOCKOUT` tournaments, which use `bestOf`.
- Comes back in `settings.knockout.bestOf`.

## Results

`PATCH /matches/:id/result` checks a match against its own phase. Best of 5:
`3–0`, `3–1` or `3–2`, up to 5 entries in `sets`, and a forfeit is `3–0`.
