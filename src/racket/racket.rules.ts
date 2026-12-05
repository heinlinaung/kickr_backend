// src/racket/racket.rules.ts
/**
 * Per-sport rules for court sports scored by POINTS (race to N, best of X)
 * rather than by time — badminton, padel, table tennis, tennis, volleyball,
 * sepak takraw.
 *
 * Pure data + pure functions: no Mongoose, no Nest. Kept in code (not on the
 * `sporttypes` collection) on purpose, so this feature ships without touching
 * the sport-types schema, DTOs or service that football already depends on.
 * A sport absent from this table simply cannot use the racket endpoints —
 * football, futsal, basketball and every no-match sport keep today's flow.
 *
 * If these ever need to be superadmin-editable, move the table onto the
 * sport-type row as an optional `rules` object; the shape below is that shape.
 */

export const ROTATION_MODES = [
  'round_robin',
  'winner_stays',
  'king_of_court',
] as const;
export type RotationMode = (typeof ROTATION_MODES)[number];

export interface RacketFormat {
  /** Stored on the event's setup, e.g. 'singles'. */
  value: string;
  name: string;
  /** Players on ONE side of the net: 1 for singles, 2 for doubles. */
  playersPerSide: number;
}

export interface RacketSportRules {
  sport: string;
  formats: RacketFormat[];
  /** "Race to" options the organizer may pick, e.g. 11 / 15 / 21. */
  raceToOptions: number[];
  defaultRaceTo: number;
  /** "Best of" options: 1 game, best of 3, … */
  bestOfOptions: number[];
  defaultBestOf: number;
  /** 2 = a game must be won by two clear points; 1 = first to N wins. */
  winBy: 1 | 2;
  /**
   * Hard ceiling where "win by two" stops, as a function of raceTo:
   * badminton 21 -> 30, tennis set 6 -> 7 (tie-break). null = no ceiling.
   */
  capFor: (raceTo: number) => number | null;
  /** Rough minutes one GAME takes at a given raceTo — for scheduling only. */
  minutesPerGame: (raceTo: number) => number;
  /** Minutes between matches on the same court (players swap, warm-up). */
  changeoverMinutes: number;
  maxCourts: number;
  /** What one "game" is called in this sport, for clients: game, set. */
  gameLabel: string;
}

const linearMinutes =
  (perPoint: number, floor: number) =>
  (raceTo: number): number =>
    Math.max(floor, Math.round(raceTo * perPoint));

export const RACKET_SPORT_RULES: Record<string, RacketSportRules> = {
  badminton: {
    sport: 'badminton',
    formats: [
      { value: 'singles', name: 'Singles', playersPerSide: 1 },
      { value: 'doubles', name: 'Doubles', playersPerSide: 2 },
    ],
    raceToOptions: [11, 15, 21],
    defaultRaceTo: 21,
    bestOfOptions: [1, 3],
    defaultBestOf: 1,
    winBy: 2,
    // BWF: 21 caps at 30. Shorter races cap proportionally.
    capFor: (raceTo) => (raceTo === 21 ? 30 : raceTo === 15 ? 21 : 15),
    // 21 points ≈ 10 minutes, so a 1-game match + changeover ≈ 12 minutes.
    minutesPerGame: linearMinutes(0.48, 5),
    changeoverMinutes: 2,
    maxCourts: 5,
    gameLabel: 'game',
  },
  padel: {
    sport: 'padel',
    formats: [{ value: 'doubles', name: 'Doubles', playersPerSide: 2 }],
    // Social padel is usually played to a points total (Americano style).
    raceToOptions: [11, 15, 21, 24, 32],
    defaultRaceTo: 21,
    bestOfOptions: [1, 3],
    defaultBestOf: 1,
    winBy: 1,
    capFor: () => null,
    minutesPerGame: linearMinutes(0.6, 6),
    changeoverMinutes: 2,
    maxCourts: 5,
    gameLabel: 'game',
  },
  'table-tennis': {
    sport: 'table-tennis',
    formats: [
      { value: 'singles', name: 'Singles', playersPerSide: 1 },
      { value: 'doubles', name: 'Doubles', playersPerSide: 2 },
    ],
    raceToOptions: [11, 21],
    defaultRaceTo: 11,
    bestOfOptions: [1, 3, 5, 7],
    defaultBestOf: 3,
    winBy: 2,
    capFor: () => null,
    minutesPerGame: linearMinutes(0.4, 4),
    changeoverMinutes: 1,
    maxCourts: 5,
    gameLabel: 'game',
  },
  tennis: {
    sport: 'tennis',
    formats: [
      { value: 'singles', name: 'Singles', playersPerSide: 1 },
      { value: 'doubles', name: 'Doubles', playersPerSide: 2 },
    ],
    // raceTo = games per set; the 6-6 tie-break makes 7-6 the ceiling.
    raceToOptions: [4, 6],
    defaultRaceTo: 6,
    bestOfOptions: [1, 3],
    defaultBestOf: 1,
    winBy: 2,
    capFor: (raceTo) => raceTo + 1,
    minutesPerGame: linearMinutes(6, 20),
    changeoverMinutes: 3,
    maxCourts: 5,
    gameLabel: 'set',
  },
  volleyball: {
    sport: 'volleyball',
    formats: [
      { value: 'indoor', name: 'Indoor 6v6', playersPerSide: 6 },
      { value: 'beach', name: 'Beach 2v2', playersPerSide: 2 },
    ],
    raceToOptions: [15, 21, 25],
    defaultRaceTo: 25,
    bestOfOptions: [1, 3, 5],
    defaultBestOf: 3,
    winBy: 2,
    capFor: () => null,
    minutesPerGame: linearMinutes(0.8, 10),
    changeoverMinutes: 3,
    maxCourts: 5,
    gameLabel: 'set',
  },
  'sepak-takraw': {
    sport: 'sepak-takraw',
    formats: [
      { value: 'regu', name: 'Regu 3v3', playersPerSide: 3 },
      { value: 'doubles', name: 'Doubles 2v2', playersPerSide: 2 },
    ],
    raceToOptions: [15, 21],
    defaultRaceTo: 21,
    bestOfOptions: [1, 3],
    defaultBestOf: 3,
    winBy: 2,
    capFor: (raceTo) => (raceTo === 21 ? 25 : 17),
    minutesPerGame: linearMinutes(0.6, 6),
    changeoverMinutes: 2,
    maxCourts: 5,
    gameLabel: 'set',
  },
};

/** The rules for a sport, or null when it is not a racket/court sport. */
export function rulesFor(sport: string | null | undefined) {
  return RACKET_SPORT_RULES[sport ?? ''] ?? null;
}

/** Client-facing copy of the rules (functions resolved to plain values). */
export function describeRules(rules: RacketSportRules) {
  return {
    sport: rules.sport,
    formats: rules.formats,
    raceToOptions: rules.raceToOptions.map((raceTo) => ({
      raceTo,
      cap: rules.capFor(raceTo),
      minutesPerGame: rules.minutesPerGame(raceTo),
    })),
    defaultRaceTo: rules.defaultRaceTo,
    bestOfOptions: rules.bestOfOptions,
    defaultBestOf: rules.defaultBestOf,
    winBy: rules.winBy,
    changeoverMinutes: rules.changeoverMinutes,
    maxCourts: rules.maxCourts,
    rotationModes: [...ROTATION_MODES],
    gameLabel: rules.gameLabel,
  };
}

/**
 * Estimated minutes one MATCH occupies a court, changeover included.
 *
 * A best-of-3 is not always 3 games — on average about 2.5 — so the estimate
 * uses the midpoint between the minimum and maximum number of games.
 */
export function estimatedMatchMinutes(
  rules: RacketSportRules,
  raceTo: number,
  bestOf: number,
): number {
  const minGames = Math.ceil(bestOf / 2);
  const expectedGames = (minGames + bestOf) / 2;
  return (
    Math.ceil(expectedGames * rules.minutesPerGame(raceTo)) +
    rules.changeoverMinutes
  );
}

export interface GameScore {
  a: number;
  b: number;
}

/**
 * Why one game's score is impossible under the rules, or null when valid.
 *
 *   race to 21, win by 2, cap 30:
 *     21-15 ok · 23-21 ok · 30-29 ok · 21-20 no · 31-29 no · 25-20 no
 */
export function invalidGameReason(
  game: GameScore,
  raceTo: number,
  winBy: 1 | 2,
  cap: number | null,
): string | null {
  const { a, b } = game;
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) {
    return 'scores must be whole numbers, 0 or more';
  }
  if (a === b) return 'a game cannot end level';

  const w = Math.max(a, b);
  const l = Math.min(a, b);

  if (winBy === 1) {
    return w === raceTo ? null : `the winner must finish on exactly ${raceTo}`;
  }

  if (cap !== null && w > cap) return `no game goes past ${cap}`;
  // Not yet at deuce: the winner stops exactly on raceTo.
  if (l <= raceTo - 2) {
    return w === raceTo ? null : `the winner must finish on exactly ${raceTo}`;
  }
  // Deuce: two clear, or the ceiling breaks it.
  if (w === l + 2) return null;
  if (cap !== null && w === cap && l === cap - 1) return null;
  return 'after deuce a game is won by two clear points' +
    (cap !== null ? ` (or ${cap}-${cap - 1})` : '');
}

export interface MatchOutcome {
  /** Games won by side A / side B. */
  gamesA: number;
  gamesB: number;
  winner: 'A' | 'B';
}

/**
 * Validates every game of a match and decides it, or throws an Error whose
 * message is safe to show the organizer.
 *
 * A match ends the moment one side reaches the majority of `bestOf`, so a
 * game recorded after that point is rejected, as is a match nobody has won.
 */
export function decideMatch(
  games: GameScore[],
  raceTo: number,
  bestOf: number,
  winBy: 1 | 2,
  cap: number | null,
): MatchOutcome {
  if (!games.length) throw new Error('Enter at least one game');
  if (games.length > bestOf) {
    throw new Error(`A best of ${bestOf} has at most ${bestOf} games`);
  }

  const need = Math.ceil(bestOf / 2);
  let gamesA = 0;
  let gamesB = 0;
  games.forEach((game, index) => {
    if (gamesA === need || gamesB === need) {
      throw new Error(
        `Game ${index + 1} was played after the match was already decided`,
      );
    }
    const reason = invalidGameReason(game, raceTo, winBy, cap);
    if (reason) throw new Error(`Game ${index + 1} (${game.a}-${game.b}): ${reason}`);
    if (game.a > game.b) gamesA++;
    else gamesB++;
  });

  if (gamesA < need && gamesB < need) {
    throw new Error(
      `The match is not finished: a side needs ${need} game(s) to win`,
    );
  }
  return { gamesA, gamesB, winner: gamesA > gamesB ? 'A' : 'B' };
}
