# 2026-12-21 — Tournaments on the home screen

A new endpoint lists the tournaments linked to the signed-in user, for the home
screen. Swagger now shows every tournament endpoint under one **Tournaments**
tag.

Responses are wrapped as `{ "data": … }` like everywhere else.

## Endpoint

| Method | Path | Change |
| --- | --- | --- |
| `GET` | `/tournaments/home` | **New**: the caller's running tournaments |

## `GET /tournaments/home`

Auth: Bearer. The user id comes from the token; there is no `userId` parameter.

### Query

| Param | Type | Rules |
| --- | --- | --- |
| `status` | string | Optional. Same values as `GET /tournaments/group/:groupId` |
| `limit` | int | Optional, 1–50, default 20 |

### Which tournaments

A tournament is listed when the caller:

- organized it (`createdBy`), or
- is captain or player of a team in it (withdrawn or rejected teams don't count), or
- is an approved member of its group (`groupId`).

Only running tournaments: `COMPLETED` / `CANCELLED` ones and those past their
`endDate` are left out. Newest first.

### Response

`200` with an array of tournament documents, each with two extra fields:

| Field | Type | Meaning |
| --- | --- | --- |
| `createdByMe` | boolean | The caller is the organizer |
| `myTeam` | object \| null | `{ _id, name, isCaptain }` for the caller's team |

```json
[
  {
    "_id": "6766…",
    "title": "Winter Cup",
    "status": "REGISTRATION_OPEN",
    "maxTeams": 8,
    "currentTeams": 3,
    "createdByMe": false,
    "myTeam": { "_id": "6767…", "name": "Lions", "isCaptain": true }
  }
]
```

### Errors

| Status | When |
| --- | --- |
| `400` | Unknown `status` |

## Swagger

The `Tournament invitations` and `Tournament permission` tags are merged into
**Tournaments**. In that tag the order is: tournaments, phases, matches,
invitations, permission requests, then the share link page (`GET /t/{code}`).
