// src/racket/racket.schedule.ts
/**
 * Scheduling for court sports: who plays whom, on which court, in which
 * round — for the three rotation modes. Pure functions over team names, no
 * I/O, so every mode is unit-testable without a database.
 *
 * Deliberately separate from `events/events.fixtures.ts`: that module is the
 * football schedule (double round-robin, one pitch, time-boxed) and stays
 * exactly as it is.
 *
 * Vocabulary: a "round" is one time slot in which every active court plays
 * one match at the same time. `court` is 1-based; court 1 is the "top" court
 * in king of the court.
 */

export interface PlannedMatch {
  round: number;
  court: number;
  teamA: string;
  teamB: string;
}

/** Pair names: A..Z, then AA, AB, … */
export function pairLetter(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/**
 * Single round-robin pairings (every pair meets every other ONCE), via the
 * circle method, round by round. n teams -> n(n-1)/2 matches.
 */
export function singleRoundRobin(teams: string[]): [string, string][] {
  const n = teams.length;
  if (n < 2) return [];
  const slots = n % 2 === 0 ? n : n + 1;
  const order = Array.from({ length: slots }, (_, i) => i);
  const pairs: [string, string][] = [];

  for (let round = 0; round < slots - 1; round++) {
    for (let k = 0; k < slots / 2; k++) {
      const a = order[k];
      const b = order[slots - 1 - k];
      if (a < n && b < n) {
        // Alternate sides so nobody is always "A".
        pairs.push(round % 2 === 0 ? [teams[a], teams[b]] : [teams[b], teams[a]]);
      }
    }
    order.splice(1, 0, order.pop()!);
  }
  return pairs;
}

/**
 * Lays a round-robin out on `courts` courts.
 *
 * Greedy, round by round: each round takes up to `courts` matches whose teams
 * are not already on court in that round. Teams that played in the previous
 * round are picked last, so rest is spread evenly — with 10 pairs on 3
 * courts, 6 pairs play and 4 rest each round, and the 45 matches fill 15-16
 * rounds instead of the 18 a naive chunking would need.
 */
export function roundRobinOnCourts(
  teams: string[],
  courts: number,
): PlannedMatch[] {
  const remaining = singleRoundRobin(teams);
  const usable = Math.max(1, Math.min(courts, Math.floor(teams.length / 2)));
  const planned: PlannedMatch[] = [];
  let lastRound = new Set<string>();
  let round = 0;

  while (remaining.length) {
    round++;
    const busy = new Set<string>();
    const picked: [string, string][] = [];

    // Pass 1 prefers fully rested pairs; pass 2 fills any court still empty.
    for (const preferRested of [true, false]) {
      for (let i = 0; i < remaining.length && picked.length < usable; i++) {
        const [a, b] = remaining[i];
        if (busy.has(a) || busy.has(b)) continue;
        if (preferRested && (lastRound.has(a) || lastRound.has(b))) continue;
        picked.push(remaining[i]);
        busy.add(a);
        busy.add(b);
        remaining.splice(i, 1);
        i--;
      }
    }

    picked.forEach(([teamA, teamB], index) =>
      planned.push({ round, court: index + 1, teamA, teamB }),
    );
    lastRound = busy;
  }
  return planned;
}

/**
 * Winner stays on — the opening round and the waiting queue.
 *
 * The first 2×courts pairs take the courts; everyone else queues in order.
 */
export function winnerStaysStart(
  teams: string[],
  courts: number,
): { matches: PlannedMatch[]; queue: string[] } {
  const usable = Math.max(1, Math.min(courts, Math.floor(teams.length / 2)));
  const matches: PlannedMatch[] = [];
  for (let c = 0; c < usable; c++) {
    matches.push({
      round: 1,
      court: c + 1,
      teamA: teams[c * 2],
      teamB: teams[c * 2 + 1],
    });
  }
  return { matches, queue: teams.slice(usable * 2) };
}

/**
 * Winner stays on — after one court's result.
 *
 * The winner keeps the court and meets the head of the queue; the loser goes
 * to the back. With an empty queue (exactly 2 pairs per court) the loser
 * comes straight back on.
 */
export function winnerStaysNext(
  winner: string,
  loser: string,
  queue: string[],
): { challenger: string; queue: string[] } {
  const line = [...queue, loser];
  const challenger = line.shift()!;
  return { challenger, queue: line };
}

/**
 * King of the court — the opening round. Teams are given in seeding order
 * (strongest first), so the strongest start on court 1. Pairs beyond
 * 2×courts wait and come on at the bottom court.
 */
export function kingOfCourtStart(
  teams: string[],
  courts: number,
): { matches: PlannedMatch[]; waiting: string[] } {
  const { matches, queue } = winnerStaysStart(teams, courts);
  return { matches, waiting: queue };
}

export interface CourtResult {
  court: number;
  winner: string;
  loser: string;
}

/**
 * King of the court — the next round from the finished one.
 *
 * Winners move UP one court (court 1's winner stays), losers move DOWN one
 * (the bottom loser stays — or, with pairs waiting, goes to the back of the
 * waiting line while the first waiting pair comes on).
 */
export function kingOfCourtNext(
  results: CourtResult[],
  waiting: string[],
  round: number,
): { matches: PlannedMatch[]; waiting: string[] } {
  const sorted = [...results].sort((x, y) => x.court - y.court);
  const courts = sorted.length;
  const slots: string[][] = Array.from({ length: courts }, () => []);
  const line = [...waiting];

  sorted.forEach(({ court, winner, loser }) => {
    const index = court - 1;
    slots[Math.max(0, index - 1)].push(winner);
    if (index === courts - 1 && line.length) {
      line.push(loser);
      slots[index].push(line.shift()!);
    } else {
      slots[Math.min(courts - 1, index + 1)].push(loser);
    }
  });

  return {
    matches: slots.map(([teamA, teamB], index) => ({
      round,
      court: index + 1,
      teamA,
      teamB,
    })),
    waiting: line,
  };
}

/** How many rounds fit in the booked time — the cap for the open-ended modes. */
export function roundsThatFit(
  eventMinutes: number,
  matchMinutes: number,
  bufferMinutes = 10,
): number {
  if (!(matchMinutes > 0)) return 0;
  return Math.max(1, Math.floor((eventMinutes - bufferMinutes) / matchMinutes));
}

/** Evenly-matched pairs: strongest with weakest, second with second-weakest… */
export function balancedPairs<T extends { level: number }>(
  people: T[],
  perSide: number,
): T[][] {
  const sorted = [...people].sort((x, y) => y.level - x.level);
  const sideCount = Math.floor(sorted.length / perSide);
  const sides: T[][] = Array.from({ length: sideCount }, () => []);
  // Snake draft: 0..n-1, then n-1..0, so every side gets one strong and one
  // weaker player and the totals come out close.
  let i = 0;
  for (let pick = 0; pick < perSide; pick++) {
    const order = [...sides.keys()];
    if (pick % 2 === 1) order.reverse();
    for (const s of order) sides[s].push(sorted[i++]);
  }
  return sides;
}

export interface RacketMatchRow {
  teamA: string;
  teamB: string;
  scoreA?: number | null;
  scoreB?: number | null;
  games?: { a: number; b: number }[] | null;
}

export interface RacketStandingRow {
  team: string;
  played: number;
  won: number;
  lost: number;
  gamesWon: number;
  gamesLost: number;
  gameDifference: number;
  pointsFor: number;
  pointsAgainst: number;
  pointDifference: number;
}

/**
 * Racket-sport standings: no draws, no 3/1/0. Ordered by wins, then game
 * difference, then point difference, then name.
 *
 * `scoreA`/`scoreB` hold GAMES won (written by the racket score endpoint);
 * `games` holds the points of each game. A match without both scores is
 * unplayed and skipped.
 */
export function racketStandings(
  matches: readonly RacketMatchRow[],
  teamNames: readonly string[] = [],
): RacketStandingRow[] {
  const table = new Map<string, RacketStandingRow>();
  const row = (team: string) => {
    let r = table.get(team);
    if (!r) {
      r = {
        team,
        played: 0,
        won: 0,
        lost: 0,
        gamesWon: 0,
        gamesLost: 0,
        gameDifference: 0,
        pointsFor: 0,
        pointsAgainst: 0,
        pointDifference: 0,
      };
      table.set(team, r);
    }
    return r;
  };
  teamNames.forEach(row);

  for (const m of matches) {
    if (m.scoreA == null || m.scoreB == null || m.scoreA === m.scoreB) continue;
    const a = row(m.teamA);
    const b = row(m.teamB);
    a.played++;
    b.played++;
    a.gamesWon += m.scoreA;
    a.gamesLost += m.scoreB;
    b.gamesWon += m.scoreB;
    b.gamesLost += m.scoreA;
    for (const g of m.games ?? []) {
      a.pointsFor += g.a;
      a.pointsAgainst += g.b;
      b.pointsFor += g.b;
      b.pointsAgainst += g.a;
    }
    if (m.scoreA > m.scoreB) {
      a.won++;
      b.lost++;
    } else {
      b.won++;
      a.lost++;
    }
  }

  for (const r of table.values()) {
    r.gameDifference = r.gamesWon - r.gamesLost;
    r.pointDifference = r.pointsFor - r.pointsAgainst;
  }
  return [...table.values()].sort(
    (x, y) =>
      y.won - x.won ||
      y.gameDifference - x.gameDifference ||
      y.pointDifference - x.pointDifference ||
      x.team.localeCompare(y.team),
  );
}
