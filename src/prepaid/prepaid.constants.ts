// src/prepaid/prepaid.constants.ts
/**
 * Prepaid top-up (spec 2026-12-10). Shared enums and limits.
 *
 * KickR never holds or moves money: a member pays the owner or cashier
 * outside the app, and these records only say what was asked for, what was
 * approved and what is left.
 */

export const TOPUP_METHODS = ['cash', 'bank_transfer'] as const;
export type TopupMethod = (typeof TOPUP_METHODS)[number];

export const TOPUP_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'cancelled',
] as const;
export type TopupStatus = (typeof TOPUP_STATUSES)[number];

export const TOPUP_REJECT_REASONS = [
  'not_received',
  'wrong_amount',
  'screenshot_unclear',
  'other',
] as const;
export type TopupRejectReason = (typeof TOPUP_REJECT_REASONS)[number];

/** What a member sees when a request is rejected. */
export const REJECT_REASON_LABELS: Record<TopupRejectReason, string> = {
  not_received: 'Payment not received',
  wrong_amount: 'Wrong amount',
  screenshot_unclear: 'Screenshot unclear',
  other: 'Other',
};

/**
 * top_up     + an approved request, or money the approver received directly
 * event_fee  − an event's fee, taken by `POST …/events/:eventId/deduct`
 * refund     ± money given back to the member (−) or a fee returned (+)
 * adjust     ± any other correction
 */
export const LEDGER_TYPES = [
  'top_up',
  'event_fee',
  'refund',
  'adjust',
] as const;
export type LedgerType = (typeof LEDGER_TYPES)[number];

/** Types an approver may post by hand (`POST …/wallets/:userId/entries`). */
export const MANUAL_ENTRY_TYPES = ['top_up', 'refund', 'adjust'] as const;
export type ManualEntryType = (typeof MANUAL_ENTRY_TYPES)[number];

/** Defaults for the per-request top-up limits, in whole baht. */
export const DEFAULT_TOPUP_MIN_BAHT = 100;
export const DEFAULT_TOPUP_MAX_BAHT = 10_000;

/** Screenshot upload rules: jpg / png / heic, 5 MB. */
export const SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
export const SCREENSHOT_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/heic',
  'image/heif',
];

/** How long an Idempotency-Key is remembered. */
export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;
