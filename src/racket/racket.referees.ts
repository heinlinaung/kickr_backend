// src/racket/racket.referees.ts
/**
 * Court referees — who may score a court-sport match besides the organizer.
 *
 * Pure functions, no Mongoose or Nest, so the rules are unit-testable.
 *
 * The model: when `useReferees` is on, each court may have ONE referee (any
 * registered player who joined the event). The owner/admin can always score
 * every court; a referee only scores matches on their own court, and never a
 * match they are playing in. A court with no referee is scored by the
 * owner/admin only. The group `referee` role plays no part here.
 */

export interface CourtReferee {
  court: number;
  userId: string;
}

/** The referee assigned to `court`, or null when it has none / referees are off. */
export function refereeForCourt(
  setup: { useReferees?: boolean; courtReferees?: { court: number; userId: unknown }[] },
  court: number | null | undefined,
): string | null {
  if (!setup.useReferees || court == null) return null;
  const entry = (setup.courtReferees ?? []).find((r) => r.court === court);
  return entry ? String(entry.userId) : null;
}

/**
 * Why `userId` (who is NOT an owner/admin) may not score this match, or null
 * when they may. `playersInMatch` = registered user ids on both sides.
 */
export function refereeScoringDenial(
  setup: { useReferees?: boolean; courtReferees?: { court: number; userId: unknown }[] },
  court: number | null | undefined,
  userId: string,
  playersInMatch: string[],
): string | null {
  const referee = refereeForCourt(setup, court);
  if (!referee || referee !== userId) {
    return (
      'Only the owner/admin, or the referee assigned to this court, can ' +
      'enter this score'
    );
  }
  if (playersInMatch.includes(userId)) {
    return 'You are playing in this match, so you cannot referee it';
  }
  return null;
}

/**
 * Checks a full court→referee list from the setup sheet: courts within
 * 1..courtCount, one referee per court, and every referee eligible.
 * Returns an error message, or null when valid.
 */
export function invalidCourtReferees(
  referees: CourtReferee[],
  courtCount: number,
  eligibleUserIds: Set<string>,
): string | null {
  const courts = new Set<number>();
  for (const { court, userId } of referees) {
    if (court < 1 || court > courtCount) {
      return `Court ${court} does not exist — there are ${courtCount} court(s)`;
    }
    if (courts.has(court)) return `Court ${court} has more than one referee`;
    courts.add(court);
    if (!eligibleUserIds.has(userId)) {
      return 'A referee must be a registered player who joined this event';
    }
  }
  return null;
}
