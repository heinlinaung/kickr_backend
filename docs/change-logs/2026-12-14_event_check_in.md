# 2026-12-14 — Event check-in & attendance

When creating (or editing) an event, the organizer can turn on **check-in &
attendance**. Players are then marked as arrived, either by the organizer
ticking them or by scanning a QR code at the venue. This records no-shows and
makes payments accurate: **only checked-in players are charged, and prepaid is
only deducted for them.**

Challenge events never use it (each side settles its own squad). All rules live
in `src/events/check-in.ts`.

Responses are wrapped as `{ "data": … }` like everywhere else.

## Endpoints

| Method | Path | Change |
| --- | --- | --- |
| `POST` | `/events` | **New body field** `checkInEnabled` (bool, default `false`) |
| `PATCH` | `/events/:id` | **New body field** `checkInEnabled` |
| `GET` | `/events/:id` | **New field** `checkInEnabled` |
| `GET` | `/events/:id/players` | Rows carry `checkInTime` (null until arrived) and `checkedInBy` |
| `POST` | `/events/:id/check-in` | **New**: the caller checks themselves in (QR scan) |
| `PUT` | `/events/:id/players/:playerId/check-in` | **New**: organizer marks a player arrived |
| `DELETE` | `/events/:id/players/:playerId/check-in` | **New**: organizer undoes it |
| `GET` | `/events/:id/payments` | Check-in events list only checked-in players (plus anyone with a payment row) |
| `POST` | `/events/:id/payments` | `400` for a player who did not check in |
| `GET` | `/events/:eventId/finance` | `players` / `expected` / `outstanding` count checked-in players only |
| `POST` | `/groups/:groupId/prepaid/events/:eventId/deduct` | Non-checked-in members are `skipped` with code `NOT_CHECKED_IN` |

## When check-in is open

| Event status | Player self check-in | Organizer tick / untick |
| --- | --- | --- |
| `join` before kick-off − 2 h | no | no |
| `join` from kick-off − 2 h | yes | yes |
| `preparation`, `ready_to_play`, `playing` | yes | yes |
| `after_match` | no | yes (fix the list before charging) |
| `done`, `cancelled` | no | no |

## `POST /events/:id/check-in`

No body. The caller must be on the roster (`joined`, playable). Idempotent: a
second scan keeps the first time.

```json
{
  "playerId": "6760…row id",
  "userId": "6750…",
  "type": "registered",
  "guestName": null,
  "checkedIn": true,
  "checkInTime": "2026-12-20T17:42:10.000Z",
  "checkedInBy": "6750…"
}
```

Errors: `400 Check-in is not enabled for this event`,
`400 Check-in opens 2 hours before kick-off`, `400 Check-in is closed for this event`,
`403 You have not joined this event`, `404 Event not found`.

## `PUT | DELETE /events/:id/players/:playerId/check-in`

Owner/admin of the group (or the event creator). No body. `playerId` is the
player's **user id**, or the **roster row `_id`** for a guest/anonymous player
(no user). Same response shape as above. Idempotent.

Errors: as above, plus `403` (not the organizer), `400 Invalid player id`,
`404 That player is not on this event`.

## Data

- `Event.checkInEnabled: boolean` (default `false`).
- `EventPlayer.checkInTime: Date | null` (existed, unused until now) and new
  `EventPlayer.checkedInBy: ObjectId | null`.

A player who leaves and rejoins (or rejoins via the waitlist) starts with
`checkInTime: null` again; an arrival recorded before they left does not carry over.

No migration: existing events default to `checkInEnabled: false` and behave
exactly as before.
