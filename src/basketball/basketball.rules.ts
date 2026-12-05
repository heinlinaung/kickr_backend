// src/basketball/basketball.rules.ts
/**
 * Basketball pickup games: formats, how a game ends, who plays next.
 *
 * Pure data + pure functions — no Mongoose, no Nest — so every rule here is
 * unit-testable. Kept in code (like `racket.rules.ts`) so the feature ships
 * without touching the sport-types collection.
 */

export const BASKETBALL_SPORT = 'basketball';

export function isBasketball(sport: string | null | undefined): boolean {
  return (sport ?? '').toLowerCase() === BASKETBALL_SPORT;
}

export const FORMATS = [
  { value: '5v5', name: '5 v 5', subtitle: 'Full court', playersPerSide: 5 },
  { value: '4v4', name: '4 v 4', subtitle: 'Full court', playersPerSide: 4 },
  { value: '3v3', name: '3 v 3', subtitle: 'Half court', playersPerSide: 3 },
] as const;
export type BasketballFormat = (typeof FORMATS)[number]['value'];

/**
 * How a game ends.
 *  points   — first to `target`, won by `winBy` clear ("First to 21, pickup")
 *  quarters — 4 × `periodMinutes`; the clock lives on the device
 *  halves   — 2 × `periodMinutes`
 */
export const END_MODES = [
  {
    value: 'points',
    name: 'First to 21',
    subtitle: 'Pickup',
    periods: 1,
    defaultTarget: 21,
    targetOptions: [11, 15, 21],
    winBy: 2,
    periodMinutes: null,
  },
  {
    value: 'quarters',
    name: '4 x 10 min',
    subtitle: 'Quarters',
    periods: 4,
    defaultTarget: null,
    targetOptions: [],
    winBy: 1,
    periodMinutes: 10,
  },
  {
    value: 'halves',
    name: '2 x 12 min',
    subtitle: 'Halves',
    periods: 2,
    defaultTarget: null,
    targetOptions: [],
    winBy: 1,
    periodMinutes: 12,
  },
] as const;
export type EndMode = (typeof END_MODES)[number]['value'];

/**
 * Who plays the next game. The waiting team always plays.
 *  winner_stays — the winner keeps the court, at most `maxWins` in a row
 *  both_out     — both teams go off; the next two teams come in
 */
export const NEXT_GAME_MODES = [
  {
    value: 'winner_stays',
    name: 'Winner stays',
    subtitle: 'Max 3 wins in a row',
    defaultMaxWins: 3,
  },
  {
    value: 'both_out',
    name: 'Both out',
    subtitle: 'Next 2 teams in',
    defaultMaxWins: null,
  },
] as const;
export type NextGameMode = (typeof NEXT_GAME_MODES)[number]['value'];

/** Team fouls shown as dots; at this many the other team is in the bonus. */
export const TEAM_FOUL_LIMIT = 5;

/** Most teams one event can hold (Team A … Team AF). */
export const MAX_TEAMS = 32;

export const DEFAULTS = {
  format: '5v5' as BasketballFormat,
  endMode: 'points' as EndMode,
  nextGame: 'winner_stays' as NextGameMode,
};

/** Client-facing options for the setup sheet. */
export function describeRules() {
  return {
    sport: BASKETBALL_SPORT,
    formats: FORMATS,
    endModes: END_MODES,
    nextGameModes: NEXT_GAME_MODES,
    pointValues: [1, 2, 3],
    teamFoulLimit: TEAM_FOUL_LIMIT,
    defaults: DEFAULTS,
  };
}

export interface ResolvedSetup {
  format: BasketballFormat;
  playersPerSide: number;
  endMode: EndMode;
  target: number | null;
  winBy: number;
  periods: number;
  periodMinutes: number | null;
  nextGame: NextGameMode;
  maxWins: number | null;
  gameMinutes: number;
}

export interface SetupInput {
  format?: string;
  endMode?: string;
  target?: number;
  periodMinutes?: number;
  nextGame?: string;
  maxWins?: number | null;
}

/**
 * Fills in defaults and checks every option. Throws an Error whose message
 * is safe to show the organizer.
 */
export function resolveSetup(input: SetupInput): ResolvedSetup {
  const format = FORMATS.find(
    (f) => f.value === (input.format ?? DEFAULTS.format),
  );
  if (!format) {
    throw new Error(
      `format must be one of: ${FORMATS.map((f) => f.value).join(', ')}`,
    );
  }
  const end = END_MODES.find(
    (m) => m.value === (input.endMode ?? DEFAULTS.endMode),
  );
  if (!end) {
    throw new Error(
      `endMode must be one of: ${END_MODES.map((m) => m.value).join(', ')}`,
    );
  }
  const next = NEXT_GAME_MODES.find(
    (m) => m.value === (input.nextGame ?? DEFAULTS.nextGame),
  );
  if (!next) {
    throw new Error(
      `nextGame must be one of: ${NEXT_GAME_MODES.map((m) => m.value).join(', ')}`,
    );
  }

  let target: number | null = null;
  let periodMinutes: number | null = null;
  if (end.value === 'points') {
    target = input.target ?? end.defaultTarget;
    if (!(end.targetOptions as readonly number[]).includes(target)) {
      throw new Error(`target must be one of: ${end.targetOptions.join(', ')}`);
    }
  } else {
    periodMinutes = input.periodMinutes ?? end.periodMinutes;
    if (
      !Number.isInteger(periodMinutes) ||
      periodMinutes < 1 ||
      periodMinutes > 30
    ) {
      throw new Error('periodMinutes must be a whole number from 1 to 30');
    }
  }

  let maxWins: number | null = null;
  if (next.value === 'winner_stays') {
    maxWins = input.maxWins === undefined ? next.defaultMaxWins : input.maxWins;
    if (
      maxWins !== null &&
      (!Number.isInteger(maxWins) || maxWins < 1 || maxWins > 10)
    ) {
      throw new Error('maxWins must be 1 to 10, or null for no limit');
    }
  }

  return {
    format: format.value,
    playersPerSide: format.playersPerSide,
    endMode: end.value,
    target,
    winBy: end.winBy,
    periods: end.periods,
    periodMinutes,
    nextGame: next.value,
    maxWins,
    gameMinutes: estimatedGameMinutes(
      end.value,
      target,
      end.periods,
      periodMinutes,
    ),
  };
}

/**
 * Minutes one game occupies the court — for the footer estimate and the
 * match's `duration`. Timed games: running clock plus breaks. First to 21:
 * roughly 0.7 minutes a point, plus a short changeover.
 */
export function estimatedGameMinutes(
  endMode: EndMode,
  target: number | null,
  periods: number,
  periodMinutes: number | null,
): number {
  if (endMode === 'points')
    return Math.max(8, Math.round((target ?? 21) * 0.7)) + 2;
  return periods * (periodMinutes ?? 10) + (periods - 1) * 2 + 3;
}

/** Team names: A..Z, then AA, AB, … */
export function teamLetter(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/**
 * How the joined players split into teams: full teams of `perSide`, the
 * extras join the first teams as subs (17 players, 5 a side → 3 teams,
 * Team A and Team B get one sub each).
 */
export function teamPlan(players: number, perSide: number) {
  const teams = Math.floor(players / perSide);
  const extra = teams > 0 ? players - teams * perSide : players;
  const sizes = Array.from(
    { length: teams },
    (_, i) => perSide + Math.floor(extra / teams) + (i < extra % teams ? 1 : 0),
  );
  return { teams, extraPlayers: extra, sizes };
}

/**
 * Splits people into teams of the given sizes.
 *  balanced: snake draft by level (strongest players spread out)
 *  random:   people are expected pre-shuffled; filled in order
 */
export function buildTeams<T extends { level: number }>(
  people: T[],
  sizes: number[],
  mode: 'balanced' | 'random',
): T[][] {
  const teams: T[][] = sizes.map(() => []);
  if (mode === 'random') {
    let i = 0;
    sizes.forEach((size, t) => {
      teams[t] = people.slice(i, i + size);
      i += size;
    });
    return teams;
  }
  const sorted = [...people].sort((x, y) => y.level - x.level);
  let forward = true;
  let i = 0;
  while (i < sorted.length) {
    const order = [...sizes.keys()];
    if (!forward) order.reverse();
    for (const t of order) {
      if (i >= sorted.length) break;
      if (teams[t].length < sizes[t]) teams[t].push(sorted[i++]);
    }
    forward = !forward;
  }
  return teams;
}

// ------------------------------------------------------------------ scoring

export interface PlayLike {
  side: 'A' | 'B';
  type: 'score' | 'foul';
  points: number;
  period: number;
}

/** Live score and fouls from the play log. Fouls count for `period`. */
export function tally(plays: readonly PlayLike[], period: number) {
  let scoreA = 0;
  let scoreB = 0;
  let foulsA = 0;
  let foulsB = 0;
  for (const p of plays) {
    if (p.type === 'score') {
      if (p.side === 'A') scoreA += p.points;
      else scoreB += p.points;
    } else if (p.period === period) {
      if (p.side === 'A') foulsA++;
      else foulsB++;
    }
  }
  return { scoreA, scoreB, foulsA, foulsB };
}

/**
 * True once a first-to-N game is won: a side has reached the target and
 * leads by `winBy`. Timed games never end on their own.
 */
export function reachedTarget(
  setup: Pick<ResolvedSetup, 'endMode' | 'target' | 'winBy'>,
  scoreA: number,
  scoreB: number,
): boolean {
  if (setup.endMode !== 'points' || setup.target == null) return false;
  const high = Math.max(scoreA, scoreB);
  return high >= setup.target && Math.abs(scoreA - scoreB) >= setup.winBy;
}

// ----------------------------------------------------------------- rotation

export interface RotationState {
  queue: string[];
  streakTeam: string | null;
  streakWins: number;
}

/**
 * Who plays next after a game, and the new waiting line.
 *
 * winner_stays: the winner stays on and meets the head of the line; the
 * loser goes to the back. After `maxWins` in a row the winner goes off
 * too (loser first, then winner), and the next two come in.
 * both_out: both go to the back (winner first) and the next two come in.
 * With only two teams the same two simply play again.
 */
export function nextGame(
  mode: NextGameMode,
  maxWins: number | null,
  state: RotationState,
  winner: string,
  loser: string,
): { teamA: string; teamB: string; state: RotationState } {
  const wins = state.streakTeam === winner ? state.streakWins + 1 : 1;

  if (mode === 'winner_stays' && (maxWins === null || wins < maxWins)) {
    const line = [...state.queue, loser];
    const challenger = line.shift()!;
    return {
      teamA: winner,
      teamB: challenger,
      state: { queue: line, streakTeam: winner, streakWins: wins },
    };
  }

  const line =
    mode === 'winner_stays'
      ? [...state.queue, loser, winner]
      : [...state.queue, winner, loser];
  const teamA = line.shift()!;
  const teamB = line.shift()!;
  return {
    teamA,
    teamB,
    state: { queue: line, streakTeam: null, streakWins: 0 },
  };
}

// ---------------------------------------------------------------- standings

export interface GameRow {
  teamA: string;
  teamB: string;
  scoreA?: number | null;
  scoreB?: number | null;
  gameStatus?: string;
  round?: number;
  matchNumber?: number;
}

export interface BasketballStandingRow {
  team: string;
  played: number;
  won: number;
  lost: number;
  pointsFor: number;
  pointsAgainst: number;
  pointDifference: number;
  /** Longest run of consecutive wins. */
  bestStreak: number;
}

/** Wins, then point difference, then points scored, then name. */
export function basketballStandings(
  games: readonly GameRow[],
  teamNames: readonly string[] = [],
): BasketballStandingRow[] {
  const table = new Map<string, BasketballStandingRow & { run: number }>();
  const row = (team: string) => {
    let r = table.get(team);
    if (!r) {
      r = {
        team,
        played: 0,
        won: 0,
        lost: 0,
        pointsFor: 0,
        pointsAgainst: 0,
        pointDifference: 0,
        bestStreak: 0,
        run: 0,
      };
      table.set(team, r);
    }
    return r;
  };
  teamNames.forEach(row);

  const finals = games
    .filter(
      (g) => g.gameStatus === 'final' && g.scoreA != null && g.scoreB != null,
    )
    .sort((x, y) => (x.matchNumber ?? 0) - (y.matchNumber ?? 0));
  for (const g of finals) {
    const a = row(g.teamA);
    const b = row(g.teamB);
    a.played++;
    b.played++;
    a.pointsFor += g.scoreA!;
    a.pointsAgainst += g.scoreB!;
    b.pointsFor += g.scoreB!;
    b.pointsAgainst += g.scoreA!;
    const [w, l] = g.scoreA! > g.scoreB! ? [a, b] : [b, a];
    w.won++;
    w.run++;
    w.bestStreak = Math.max(w.bestStreak, w.run);
    l.lost++;
    l.run = 0;
  }

  return [...table.values()]
    .map(({ run, ...r }) => ({
      ...r,
      bestStreak: Math.max(r.bestStreak, run),
      pointDifference: r.pointsFor - r.pointsAgainst,
    }))
    .sort(
      (x, y) =>
        y.won - x.won ||
        y.pointDifference - x.pointDifference ||
        y.pointsFor - x.pointsFor ||
        x.team.localeCompare(y.team),
    );
}
