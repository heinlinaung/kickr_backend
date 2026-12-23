// src/events/check-in.ts
/**
 * Check-in & attendance (2026-12-14).
 *
 * An organizer opts an event in with `checkInEnabled` at create/edit time.
 * From then on a roster row's `checkInTime` says the player actually turned
 * up — set by the player scanning the venue QR (`POST /events/:id/check-in`)
 * or by the organizer ticking them (`PUT /events/:id/players/:playerId/check-in`).
 *
 * The point is money: on such an event ONLY checked-in players are charged
 * (payments list, finance totals, payment submission) and only they can have
 * prepaid deducted. Every one of those reads goes through
 * `chargeablePlayerFilter` so the rule lives in one place.
 *
 * Challenge events never use it — each side settles its own squad.
 */

/** How long before `date` check-in opens while the event is still in `join`. */
export const CHECK_IN_OPENS_BEFORE_MS = 2 * 60 * 60 * 1000;

type CheckInEvent = {
  checkInEnabled?: boolean | null;
  type?: string | null;
  status?: string | null;
  date?: Date | string | null;
};

/** Whether attendance decides who is charged on this event. */
export function usesCheckIn(event: CheckInEvent | null | undefined): boolean {
  return !!event && event.checkInEnabled === true && event.type !== 'challenge';
}

/**
 * Extra roster filter for "who is charged": nothing when attendance is off,
 * otherwise only rows with a `checkInTime`.
 */
export function chargeablePlayerFilter(
  event: CheckInEvent | null | undefined,
): Record<string, unknown> {
  return usesCheckIn(event) ? { checkInTime: { $ne: null } } : {};
}

/**
 * Whether arrivals can be recorded now: from `CHECK_IN_OPENS_BEFORE_MS`
 * before kick-off while still taking sign-ups, through every later stage up
 * to `after_match` (the organizer can still fix the list before charging).
 * Closed once `done` or `cancelled`.
 */
export function checkInOpen(event: CheckInEvent, now = new Date()): boolean {
  if (!usesCheckIn(event)) return false;
  switch (event.status) {
    case 'preparation':
    case 'ready_to_play':
    case 'playing':
    case 'after_match':
      return true;
    case 'join': {
      if (!event.date) return false;
      const opensAt = new Date(event.date).getTime() - CHECK_IN_OPENS_BEFORE_MS;
      return now.getTime() >= opensAt;
    }
    default:
      return false;
  }
}

/** A player may scan themselves in while check-in is open and before the final whistle. */
export function selfCheckInOpen(
  event: CheckInEvent,
  now = new Date(),
): boolean {
  return checkInOpen(event, now) && event.status !== 'after_match';
}
