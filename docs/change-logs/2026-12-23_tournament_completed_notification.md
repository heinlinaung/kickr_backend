# 2026-12-23 — Notification when a tournament finishes

When the result that completes a tournament is saved, everyone who joined gets
a notification: in-app list, live socket and push.

- **When:** the tournament moves to `COMPLETED`. Knockout: the final is decided,
  and the third-place match too if there is one. League: the last match is
  saved, or the tie at the top is resolved.
- **Who:** captains and players of approved teams, once each. Pending, rejected
  and withdrawn teams are left out.
- **Not repeated** when a result is corrected while the tournament stays
  `COMPLETED`. If a league correction reopens a tie at the top, the tournament
  is running again, and finishing it again notifies again.
- A notification failure never fails saving the result.

```json
{
  "title": "Tournament finished",
  "body": "Winter Cup is over. Reds won! See the final results.",
  "type": "tournament",
  "refId": "<tournamentId>"
}
```

The push `data` carries `type` and `refId`; open the tournament's detail screen.
No endpoint changed.
