# 2026-12-01 — public user profile APIs

Like event and group detail (`2026-10-14_public_detail_apis.md`), the user
profile reads no longer require a token:

- `GET /users/:id/profile`
- `GET /users/:id/summary`

Access is decided by the target user's `privacy.profileVisibility`:

| Visibility | No token | With token |
|---|---|---|
| `public` (or unset) | ✅ | ✅ |
| `members` | `404` | ✅ |
| `private` | `404` | `404` (summary: your own still works) |

An invalid or missing token is treated as anonymous, never a 401. Response
shape is unchanged.

## Implementation note

The two routes moved from the class-guarded `UsersController` to a new
`PublicUsersController` using `OptionalJwtAuthGuard`, registered after
`UsersController` so its routes never shadow the guarded ones. Every other
`/users/*` route (including `/users/me`) still requires a token.
