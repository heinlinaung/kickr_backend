# 2026-12-16 — Quick edit: event player count & duration

A small endpoint for the two event fields organizers change most often, so the
client doesn't have to send the full edit form.

Responses are wrapped as `{ "data": … }` like everywhere else.

## Endpoint

| Method | Path | Change |
| --- | --- | --- |
| `PATCH` | `/events/:id/players-duration` | **New**: change `maxPlayers` and/or `duration` |

`PATCH /events/:id` still accepts both fields; nothing there changed.

## `PATCH /events/:id/players-duration`

Auth: Bearer. Organizer only (event creator, or a group owner/admin).

### Body

Send one field or both; an empty body is a `400`.

| Field | Type | Rules |
| --- | --- | --- |
| `maxPlayers` | int | ≥ 1, and not lower than the players already joined |
| `duration` | int | Minutes, 60–1440 |

```json
{ "maxPlayers": 24, "duration": 120 }
```

### Response

`200` with the updated event (same shape as `PATCH /events/:id`).

### Behaviour

- Raising `maxPlayers` promotes waitlisted players into the new spots right
  away; the response already shows them.
- Changing `duration` does **not** rebuild existing matches. Regenerate matches
  to use the new length.

### Errors

| Status | When |
| --- | --- |
| `400` | Empty body, a value out of range, `maxPlayers` below the joined count, or the event is `done` |
| `403` | Caller is not an organizer |
| `404` | Event not found |
