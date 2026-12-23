# 2026-12-11 — Event player limit + waitlist

An event's `maxPlayers` (e.g. 20) was already a hard cap: once full, `POST
/events/:id/join` answered `400 Event is full`. Now a full event **queues** the
joiner on a waitlist, and when a spot frees up the first person in the queue is
moved onto the roster automatically and gets a notification. Organizers no
longer need to manage the queue by hand in chat.

Responses are wrapped as `{ "data": … }` like everywhere else.

## Endpoints

| Method | Path | Change |
| --- | --- | --- |
| `POST` | `/events/:id/join` | Full event → caller is waitlisted instead of refused |
| `DELETE` | `/events/:id/join` | Also leaves the waitlist (allowed in any status) |
| `GET` | `/events/:id/waitlist` | **New** — the queue in order + the caller's position |
| `GET` | `/events/:id` | **New fields** `waitlistCount`, `waitlistedByMe`, `waitlistPosition` |

### `POST /events/:id/join` responses

Room available (unchanged):

```json
{ "message": "Joined event successfully" }
```

Event full:

```json
{
  "message": "Event is full — you have been added to the waitlist",
  "waitlisted": true,
  "waitlistPosition": 3
}
```

Errors: `409 Already joined`, `409 Already on the waitlist`,
`400 Event is not open for joining` (registration closed: no waitlist either).

### `DELETE /events/:id/join`

A waitlisted caller gets `{ "message": "Left the waitlist", "guestsRemoved": 0 }`.
This works even after registration closed, because a waitlist entry does not
hold a spot. Leaving the roster is still gated on `join` as before.

### `GET /events/:id/waitlist`

```json
{
  "count": 2,
  "myPosition": 1,
  "items": [
    { "position": 1, "waitlistedAt": "…", "user": { "_id": "…", "name": "…", "profileImage": "…" } },
    { "position": 2, "waitlistedAt": "…", "user": { "_id": "…", "name": "…", "profileImage": "…" } }
  ]
}
```

## Automatic promotion

The oldest waitlisted player (FIFO by `waitlistedAt`) is promoted whenever a
spot opens **while the event is in `join`**:

- a player leaves, or an organizer removes a player
- a guest is withdrawn or un-approved, or a sponsor's guests leave with them
- an organizer removes an anonymous player
- an organizer raises `maxPlayers` (`PATCH /events/:id`), which can promote several at once
- registration is reopened (`preparation → join`)

The promoted player gets an in-app notification, a socket emit and an FCM push
(`type: "event"`, `refId: <eventId>`, title "You're in! A spot opened up").

## Notes

- New `EventPlayer.status` value `waitlisted` plus a `waitlistedAt` field. Waitlisted
  rows are **not** on the roster: they don't count toward `joinedCount` and
  never appear in `/players`, teams or payments.
- Not on challenge events (curated rosters) or anonymous joins (no account to
  notify): those still answer `Event is full`.
- No migration needed. Existing rows have no `waitlisted` status.
