# 2026-12-07 — Tournament permission per group

Tournaments now belong to groups, and a group may run them only once a
**superadmin approves** it. A group owner or admin requests the permission;
a superadmin approves, rejects or later revokes it.

While a group has the permission, **every approved owner/admin of the group**
is an organizer of all the group's tournaments. Before, only the creator
(`createdBy`) was. When the permission is revoked, nobody can change the
group's tournaments; they stay readable.

All responses are the payload inside the standard `{ "data": … }` envelope.
Errors carry a `code`, like the other tournament endpoints.

---

## Endpoints

| Method | Path                                             | Who               | Purpose                                   |
| ------ | ------------------------------------------------ | ----------------- | ----------------------------------------- |
| POST   | `/groups/:groupId/tournament-permission`         | Group owner/admin | Request permission (`message` optional)   |
| GET    | `/groups/:groupId/tournament-permission`         | Group owner/admin | `tournamentEnabled` + latest request      |
| GET    | `/tournament-permission-requests?status=&page=&limit=` | Superadmin  | Review queue (paginated)                  |
| POST   | `/tournament-permission-requests/:id/review`     | Superadmin        | Body `{ action: APPROVE\|REJECT, note? }` |
| DELETE | `/groups/:groupId/tournament-permission`         | Superadmin        | Revoke (`note` optional)                  |

Request `status`: `PENDING`, `APPROVED`, `REJECTED`, `REVOKED`. One request
can be `PENDING` per group at a time; after a rejection or revocation the
group can ask again.

### GET /groups/:groupId/tournament-permission

```json
{
  "groupId": "665f…",
  "tournamentEnabled": false,
  "tournamentEnabledAt": null,
  "latestRequest": {
    "_id": "6760…",
    "groupId": "665f…",
    "requestedBy": "6650…",
    "message": "Monthly 8-team cup",
    "status": "REJECTED",
    "reviewedBy": "6651…",
    "reviewedAt": "2026-12-07T09:00:00.000Z",
    "reviewNote": "Please add a venue first",
    "createdAt": "2026-12-06T12:00:00.000Z"
  }
}
```

`latestRequest` is `null` if the group never asked. Suggested UI:
`null` / `REJECTED` / `REVOKED` → "Request tournaments" button (show
`reviewNote`); `PENDING` → "Waiting for approval"; `tournamentEnabled` →
show "Create tournament".

### Changed

- **`POST /tournaments` now requires `groupId`** (a valid id). The caller
  must be an approved owner/admin of the group (`403 NOT_GROUP_ADMIN`) and
  the group must have permission (`403 TOURNAMENT_PERMISSION_REQUIRED`, with
  `groupId` in the body).
- **Organizer-only endpoints** (format, draw, fixtures, results, status, tie
  resolution, invitations) now accept any approved owner/admin of the
  tournament's group, as long as the group has permission. Otherwise
  `403 NOT_ORGANIZER`, or `403 TOURNAMENT_PERMISSION_REQUIRED` once revoked.
  Older tournaments without a group still answer to their creator only.
- `Group` documents gain `tournamentEnabled` (default `false`),
  `tournamentEnabledAt`, `tournamentEnabledBy`. No group endpoint can set them.
- **`GET /groups/:id` (group detail)** now always returns:
  - `tournamentEnabled`: `true` once a superadmin approved the group's request.
  - `canCreateTournament`: `tournamentEnabled` AND the caller is an approved
    owner/admin. **Show the "Create tournament" button when this is `true`.**
    For owners/admins with `tournamentEnabled: false`, show "Request
    tournaments" (state from `GET /groups/:groupId/tournament-permission`).
- Notifications (`type: "group"`, `refId` = group id): superadmins on a new
  request; the requester and the group's owners/admins on approve, reject or
  revoke.

### New error codes

| Code                             | HTTP | When                                          |
| -------------------------------- | ---- | --------------------------------------------- |
| `TOURNAMENT_PERMISSION_REQUIRED` | 403  | Group has no (or revoked) permission          |
| `PERMISSION_ALREADY_GRANTED`     | 409  | Requesting while already enabled              |
| `PERMISSION_REQUEST_PENDING`     | 409  | A request is already waiting                  |
| `PERMISSION_NOT_GRANTED`         | 409  | Revoking a group that has no permission       |
| `PERMISSION_REQUEST_NOT_FOUND`   | 404  | Unknown request id                            |
| `PERMISSION_REQUEST_NOT_PENDING` | 409  | Approving/rejecting an already decided request|

---

## Deploy

Run once, so groups that already run tournaments aren't locked out:

```bash
npx ts-node scripts/grant-tournament-permission-existing.ts           # dry run
npx ts-node scripts/grant-tournament-permission-existing.ts --apply
```

It turns `tournamentEnabled` on for every group with at least one tournament
and records an `APPROVED` request with note "Granted by migration".
