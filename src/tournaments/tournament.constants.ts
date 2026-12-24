// src/tournaments/tournament.constants.ts
/**
 * Vocabulary and default settings for tournament formats and phases.
 * Shared by the schemas, DTOs and the pure engine, so it imports nothing.
 */

export const TOURNAMENT_FORMATS = [
  'LEAGUE',
  'KNOCKOUT',
  'LEAGUE_KNOCKOUT',
] as const;
export type TournamentFormat = (typeof TOURNAMENT_FORMATS)[number];

/** Lifecycle, in order. Phases a format doesn't use are skipped. */
export const TOURNAMENT_STATUSES = [
  'DRAFT',
  'REGISTRATION_OPEN',
  'REGISTRATION_CLOSED',
  'LEAGUE_IN_PROGRESS',
  'QUALIFICATION_REVIEW',
  'KNOCKOUT_IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
] as const;
export type TournamentStatus = (typeof TOURNAMENT_STATUSES)[number];

/** Statuses that end a tournament for good. */
export const FINISHED_STATUSES: readonly TournamentStatus[] = [
  'COMPLETED',
  'CANCELLED',
];

/** Bounds of `totalDays` on create. */
export const MIN_TOTAL_DAYS = 1;
export const MAX_TOTAL_DAYS = 365;

export const DAY_MS = 24 * 60 * 60 * 1000;

/** The moment a tournament of `totalDays` days starting at `start` expires. */
export function computeEndDate(start: Date, totalDays: number): Date {
  return new Date(start.getTime() + totalDays * DAY_MS);
}

/** Bounds of `registerCloseDuration` (days) on create. */
export const MIN_REGISTER_CLOSE_DAYS = 1;
export const MAX_REGISTER_CLOSE_DAYS = 365;

/** When registration closes: `days` days after it opened (`openedAt`). */
export function computeRegistrationCloseAt(openedAt: Date, days: number): Date {
  return new Date(openedAt.getTime() + days * DAY_MS);
}

/**
 * Mongo filter for tournaments whose registration deadline has not passed.
 * No `registrationCloseAt` means no deadline.
 */
export function registrationDeadlineFilter(now: Date = new Date()) {
  return {
    $or: [{ registrationCloseAt: null }, { registrationCloseAt: { $gt: now } }],
  };
}

/** Whether a tournament takes new teams right now (status and deadline). */
export function isRegistrationOpen(
  t: { status: string; registrationCloseAt?: Date | null },
  now: Date = new Date(),
): boolean {
  return (
    t.status === 'REGISTRATION_OPEN' &&
    (!t.registrationCloseAt || t.registrationCloseAt > now)
  );
}

/**
 * Mongo filter for tournaments still running: not COMPLETED / CANCELLED and
 * not past their `endDate`. Tournaments created before `totalDays` existed
 * have no `endDate` and never expire by date.
 */
export function activeTournamentFilter(now: Date = new Date()) {
  return {
    status: { $nin: [...FINISHED_STATUSES] },
    $or: [{ endDate: null }, { endDate: { $gt: now } }],
  };
}

/** The complement of `activeTournamentFilter`: finished or expired. */
export function historyTournamentFilter(now: Date = new Date()) {
  return {
    $or: [
      { status: { $in: [...FINISHED_STATUSES] } },
      { endDate: { $lte: now } },
    ],
  };
}

/** Statuses in which the format can still be changed freely. */
export const PRE_START_STATUSES: readonly TournamentStatus[] = [
  'DRAFT',
  'REGISTRATION_OPEN',
  'REGISTRATION_CLOSED',
];

export const REGISTRATION_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'WITHDRAWN',
] as const;
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];

/**
 * Registrations that count as approved. Rows created before registration
 * statuses existed have no `status`, and were always treated as joined.
 */
export const APPROVED_REGISTRATION = {
  status: {
    $nin: ['PENDING', 'REJECTED', 'WITHDRAWN'] as RegistrationStatus[],
  },
};

export const PHASE_TYPES = ['LEAGUE', 'KNOCKOUT'] as const;
export type PhaseType = (typeof PHASE_TYPES)[number];

export const PHASE_STATUSES = ['PENDING', 'IN_PROGRESS', 'COMPLETED'] as const;
export type PhaseStatus = (typeof PHASE_STATUSES)[number];

export const MATCH_STATUSES = ['SCHEDULED', 'COMPLETED', 'VOID'] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];

export const MATCH_SIDES = ['HOME', 'AWAY'] as const;
export type MatchSide = (typeof MATCH_SIDES)[number];

export const TIEBREAKERS = [
  'H2H_POINTS',
  'H2H_GOAL_DIFF',
  'GOAL_DIFF',
  'GOALS_FOR',
  'FAIR_PLAY',
  'LOTS',
] as const;
export type Tiebreaker = (typeof TIEBREAKERS)[number];

export const ROUND_ROBINS = ['SINGLE', 'DOUBLE'] as const;
export const GROUP_DRAWS = ['MANUAL', 'RANDOM', 'SEEDED'] as const;
export type GroupDraw = (typeof GROUP_DRAWS)[number];
export const SEEDINGS = [
  'CROSS_GROUP',
  'RANKED',
  'RANDOM_DRAW',
  'MANUAL',
] as const;
export type Seeding = (typeof SEEDINGS)[number];
export const DRAW_RESOLUTIONS = [
  'PENALTIES',
  'EXTRA_TIME_THEN_PENALTIES',
] as const;
export const BRACKET_SEEDINGS = ['RANDOM_DRAW', 'MANUAL'] as const;

export interface PointsSettings {
  win: number;
  draw: number;
  loss: number;
}

export interface LeagueSettings {
  groupCount: number;
  /** Upper bound per group; null means "team count ÷ groups". */
  teamsPerGroup: number | null;
  roundRobin: (typeof ROUND_ROBINS)[number];
  points: PointsSettings;
  groupDraw: GroupDraw;
  separateSameClub: boolean;
  tiebreakers: Tiebreaker[];
  /**
   * Calendar days the league is played over (MIN_PLAY_DAYS–MAX_PLAY_DAYS).
   * Matchdays are split across them in order; see `playDayOf`.
   */
  playDays: number;
}

export interface QualificationSettings {
  qualifyPerGroup: number;
  /** Extra places for the best teams just below the cut, across groups. */
  bestOfRest: number;
  /**
   * The best teams ranked just below the cut also go through (the best
   * third-placed teams when 2 qualify per group). On without `bestOfRest`,
   * that many are taken as fill the bracket; see `fillBestOfRest`.
   */
  bestThirdPlaced: boolean;
  seeding: Seeding;
}

export interface KnockoutSettings {
  legs: 1 | 2;
  drawResolution: (typeof DRAW_RESOLUTIONS)[number];
  thirdPlaceMatch: boolean;
  /** Knockout-only tournaments; mixed ones seed from qualification. */
  bracketSeeding: (typeof BRACKET_SEEDINGS)[number];
  /**
   * Set sports in LEAGUE_KNOCKOUT only: best of 1, 3 or 5 for knockout
   * matches, while `TournamentSettings.bestOf` covers the league. Absent
   * otherwise, and on tournaments saved before it existed: `bestOf` applies.
   */
  bestOf?: KnockoutBestOf;
}

export interface TournamentSettings {
  league?: LeagueSettings;
  qualification?: QualificationSettings;
  knockout?: KnockoutSettings;
  /**
   * Fields (football, futsal) or courts (racket sports and the rest) played
   * on at the same time. Matches are spread over them; see `assignVenues`.
   * Absent on tournaments created before venues existed: treat as 1.
   */
  venues?: number;
  /**
   * Set sports only (see `SET_SPORTS`): every match is best of 1 or 3, and
   * scores are sets won. `knockout.bestOf` overrides it for the knockout
   * phase of a LEAGUE_KNOCKOUT tournament. Absent for other sports; absent on an older set-sport
   * tournament means `DEFAULT_BEST_OF`.
   */
  bestOf?: BestOf;
}

/** Bounds of `venues`. */
export const MIN_VENUES = 1;
export const MAX_VENUES = 20;

/** What a tournament's venues are called, from its group's sport. */
export const VENUE_TYPES = ['FIELD', 'COURT'] as const;
export type VenueType = (typeof VENUE_TYPES)[number];

/** Sports played on a field; every other sport is played on courts. */
export const FIELD_SPORTS: readonly string[] = ['football', 'futsal'];

export function venueTypeForSport(sportType?: string | null): VenueType {
  return FIELD_SPORTS.includes(String(sportType ?? 'football').toLowerCase())
    ? 'FIELD'
    : 'COURT';
}

/**
 * Sports played in sets or games (tennis, badminton, padel). They have no
 * home and away and no draws: a match is best of 1 or 3 (or 5 in the
 * knockout phase after a league), and a result is the sets (games) each side won. Playing each other twice in the
 * league stays possible but is off by default; knockout ties are one match.
 */
export const SET_SPORTS: readonly string[] = ['tennis', 'badminton', 'padel'];

export function isSetSport(sportType?: string | null): boolean {
  return SET_SPORTS.includes(
    String(sportType ?? '')
      .trim()
      .toLowerCase(),
  );
}

/** `settings.bestOf` choices for set sports. */
export const BEST_OF_OPTIONS = [1, 3] as const;
export type BestOf = (typeof BEST_OF_OPTIONS)[number];
export const DEFAULT_BEST_OF: BestOf = 1;

/** `settings.knockout.bestOf` choices (set sports, LEAGUE_KNOCKOUT). */
export const KNOCKOUT_BEST_OF_OPTIONS = [1, 3, 5] as const;
export type KnockoutBestOf = (typeof KNOCKOUT_BEST_OF_OPTIONS)[number];

/** Sets (games) a side needs to win a best-of-`bestOf` match: 1, 2 of 3, 3 of 5. */
export function setsToWin(bestOf: number): number {
  return Math.floor(bestOf / 2) + 1;
}

/** How one set (a badminton game) is won. */
export interface SetRules {
  raceTo: number;
  winBy: 1 | 2;
  /** No set goes past this: 30–29 in badminton, 7–6 in tennis and padel. */
  cap: number;
}

/**
 * Set rules per set sport in tournaments: points in badminton, games in
 * tennis and padel. Social padel events (`src/racket`) race to points instead.
 */
const SET_RULES: Record<string, SetRules> = {
  badminton: { raceTo: 21, winBy: 2, cap: 30 },
  tennis: { raceTo: 6, winBy: 2, cap: 7 },
  padel: { raceTo: 6, winBy: 2, cap: 7 },
};

/** The set rules of a set sport, null for every other sport. */
export function setRulesFor(sportType?: string | null): SetRules | null {
  return (
    SET_RULES[
      String(sportType ?? '')
        .trim()
        .toLowerCase()
    ] ?? null
  );
}

/** "Field 2", "Court 1". */
export function venueName(type: VenueType, venue: number): string {
  return `${type === 'FIELD' ? 'Field' : 'Court'} ${venue}`;
}

export const DEFAULT_LEAGUE: LeagueSettings = {
  groupCount: 1,
  teamsPerGroup: null,
  roundRobin: 'SINGLE',
  points: { win: 3, draw: 1, loss: 0 },
  groupDraw: 'RANDOM',
  separateSameClub: false,
  tiebreakers: [...TIEBREAKERS],
  playDays: 1,
};

/** Bounds of `league.playDays`: the league is played in 1 to 3 days. */
export const MIN_PLAY_DAYS = 1;
export const MAX_PLAY_DAYS = 3;

export const DEFAULT_QUALIFICATION: QualificationSettings = {
  qualifyPerGroup: 2,
  bestOfRest: 0,
  bestThirdPlaced: false,
  seeding: 'CROSS_GROUP',
};

export const DEFAULT_KNOCKOUT: KnockoutSettings = {
  legs: 1,
  drawResolution: 'PENALTIES',
  thirdPlaceMatch: false,
  bracketSeeding: 'RANDOM_DRAW',
};

/** Fair-play weight per card; fewer points ranks higher. */
export const YELLOW_CARD_POINTS = 1;
export const RED_CARD_POINTS = 3;

/** Score recorded for a forfeit or walkover, from the winner's side. */
export const FORFEIT_SCORE = 3;
