# 2026-12-10 — Prepaid top-up

A member pays the group owner or cashier **outside KickR**, then files a
top-up request in the app. The member's prepaid balance in that group goes
up only when the owner or cashier approves it. The balance pays event fees
in that group. KickR never holds or moves money. It only records requests,
approvals and balances.

## Conventions

- All routes are under **`/groups/:groupId/prepaid`**. The spec said
  `/v1/groups/…`, but this API has no `/v1` prefix anywhere, so the prefix
  was dropped to match.
- Field names are **camelCase** like the rest of the API (`useForEvents`,
  `approverId`, `userIds`, `balanceAfter`), not the spec's snake_case.
- **Amounts** are stored as integer **satang**. Responses send them as
  2-place THB strings (`"500.00"`), the same as Event Funds. Requests accept
  `"500"`, `"500.00"`, `"-120.50"` (where a sign is allowed), or a
  whole-baht JSON integer (`500`).
- **Approvers** are the group owner and the group's cashier
  (`group.cashierId`; a group has at most one cashier). Either can handle
  any request, not only the one the member picked.
- Errors are `{ statusCode, code, message, … }`.

## Endpoints

### Member

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| GET | `/me?limit=&cursor=` | — | `{ balance, useForEvents, pendingRequests[], ledger: { items, hasMore, nextCursor } }` |
| PATCH | `/me` | `{ useForEvents }` | wallet |
| GET | `/approvers` | — | `{ approvers[], limits: { min, max } }`. The cashier's entry carries `promptPayQrUrl` and `bankDetails` when set. |
| POST | `/topup-requests` | multipart `amount, method, approverId, file` or JSON with `screenshotUrl` | request (`status: "pending"`), 201 |
| GET | `/topup-requests/:id` | — | request (its member, or an approver) |
| POST | `/topup-requests/:id/cancel` | — | request (own, pending only) |

### Owner / cashier

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| GET | `/topup-requests?status=pending&limit=&cursor=` | — | `{ items[], hasMore, nextCursor }`. Each item has `member`, `screenshotUrl` and `currentBalance`. |
| POST | `/topup-requests/:id/approve` | — | `{ request, balanceAfter, entry }` |
| POST | `/topup-requests/:id/reject` | `{ reason, note? }` | request |
| GET | `/wallets` | — | `{ total, items[] }`, lowest balance first, with `frozen` |
| POST | `/wallets/:userId/entries` | `{ type, amount, method?, eventId?, note }` | `{ userId, balanceAfter, entry }`, 201 |
| POST | `/events/:eventId/deduct` | `{ userIds[] }` | `{ fee, deducted, skipped, failed, results[] }` |

`approve`, `reject`, `entries` and `deduct` accept an **`Idempotency-Key`**
header. A repeat with the same key returns the first response and does not
run again (or sends a notification again). The same key used for a
different action → `422 IDEMPOTENCY_KEY_REUSED`. A repeat that arrives while
the first call is still running → `409 IDEMPOTENCY_IN_PROGRESS`. Keys
expire after 24 h.

### Request shape

```json
{
  "id": "…", "groupId": "…", "userId": "…",
  "amount": "500.00", "currency": "THB", "method": "bank_transfer",
  "screenshotUrl": "https://ik.imagekit.io/…", "approverId": "…",
  "status": "rejected", "rejectReason": "wrong_amount",
  "rejectReasonLabel": "Wrong amount", "rejectNote": null,
  "handledBy": "…", "handledAt": "…", "createdAt": "…", "updatedAt": "…"
}
```

### Deduct result lines

```json
{ "userId": "…", "status": "deducted", "amount": "-120.00", "balanceAfter": "260.00", "entryId": "…" }
{ "userId": "…", "status": "failed",  "code": "INSUFFICIENT_BALANCE", "balance": "50.00", "required": "120.00" }
{ "userId": "…", "status": "skipped", "code": "USE_FOR_EVENTS_OFF" | "ALREADY_DEDUCTED" | "NOT_GROUP_MEMBER" }
```

The fee is the event's current price per player: `updatedPrice` if the
cashier set one, otherwise `price` plus `additionalPrice` when it is taken.
A member is charged **at most once per event**. If deduct is called again,
it only charges the members who were missed.

## Rules

- Top-up amount: whole baht, **฿100–฿10,000** by default. Change the limits
  with the env vars `PREPAID_TOPUP_MIN_BAHT` and `PREPAID_TOPUP_MAX_BAHT`.
- Screenshot: required for `bank_transfer` and ignored for `cash`. JPG, PNG
  or HEIC, 5 MB at most. HEIC uploads are served through ImageKit's
  `tr=f-jpg` conversion.
- Approve runs in one transaction. The request flips from pending to
  approved with a conditional update, which acts as the lock. The wallet is
  then credited and a `top_up` ledger row is appended.
- A balance can never go below 0. Every debit is a conditional `$inc`
  (`balance >= amount`).
- The ledger is append-only. A wallet's `balance` is a cache of the sum of
  its ledger amounts.
- Manual entries: `top_up` must be positive. `refund` and `adjust` are signed.
- **Member left the group:** the wallet is kept and shown as `frozen` in
  `/wallets`. Only entries that lower the balance are accepted
  (`409 WALLET_FROZEN` otherwise), so a refund can zero it.
- **Event cancelled after deduction:** add a `refund` entry with a positive
  amount and the `eventId`.

## Errors

| Code | Status | When |
| --- | --- | --- |
| NOT_GROUP_MEMBER | 403 | Caller is not an approved member |
| NOT_APPROVER | 403 | A non-owner/cashier calls an approver route |
| SCREENSHOT_REQUIRED | 422 | bank_transfer without a screenshot |
| INVALID_SCREENSHOT | 422 | Wrong image type |
| INVALID_AMOUNT | 422 | Outside min/max, not whole baht, zero, or wrong sign |
| INVALID_APPROVER | 422 | `approverId` is not the owner or cashier |
| REQUEST_NOT_PENDING | 409 | Approve, reject or cancel on a request that was already handled |
| INSUFFICIENT_BALANCE | 409 | A manual debit larger than the balance; per member in deduct results |
| WALLET_FROZEN | 409 | A credit to someone who left the group |
| EVENT_CANCELLED | 409 | Deduct on a cancelled event |
| EVENT_HAS_NO_FEE | 422 | Deduct on a free event |
| TOPUP_REQUEST_NOT_FOUND / WALLET_NOT_FOUND / EVENT_NOT_IN_GROUP | 404 | |

## Notifications (`type: "group"`, `refId: groupId`)

| When | To | Text |
| --- | --- | --- |
| Request created | Chosen approver (push); the other approver (in-app only) | "Gabriel sent a ฿500 top-up (bank transfer)" |
| Approved (or a manual `top_up`) | Member | "฿500 added to your prepaid in testing Bkk" |
| Rejected | Member | "Top-up rejected: Wrong amount" |
| Fee deducted | Member | "฿120 used for Aura Bangkok Thursday · ฿260 left" |
| Balance below one event fee | Member | "Low prepaid — top up to cover your next event" |

## Collections

`prepaid_wallets`, `topup_requests`, `prepaid_ledger` and
`prepaid_idempotency_keys` (TTL). Mongoose creates the indexes on boot, so
no migration script is needed.
