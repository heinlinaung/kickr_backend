import {
  balancedPairs,
  kingOfCourtNext,
  kingOfCourtStart,
  pairLetter,
  racketStandings,
  roundRobinOnCourts,
  roundsThatFit,
  singleRoundRobin,
  winnerStaysNext,
  winnerStaysStart,
} from './racket.schedule';
import {
  RACKET_SPORT_RULES,
  decideMatch,
  estimatedMatchMinutes,
  invalidGameReason,
} from './racket.rules';

const teams = (n: number) =>
  Array.from({ length: n }, (_, i) => `Pair ${pairLetter(i)}`);

describe('pairLetter', () => {
  it('runs A..Z then AA', () => {
    expect(pairLetter(0)).toBe('A');
    expect(pairLetter(25)).toBe('Z');
    expect(pairLetter(26)).toBe('AA');
    expect(pairLetter(27)).toBe('AB');
  });
});

describe('singleRoundRobin', () => {
  it.each([2, 3, 4, 7, 10])('%i teams meet every other team exactly once', (n) => {
    const pairs = singleRoundRobin(teams(n));
    expect(pairs).toHaveLength((n * (n - 1)) / 2);
    const keys = pairs.map(([a, b]) => [a, b].sort().join('|'));
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('roundRobinOnCourts', () => {
  it('10 pairs on 3 courts: 45 matches, no pair twice in a round', () => {
    const plan = roundRobinOnCourts(teams(10), 3);
    expect(plan).toHaveLength(45);
    const rounds = new Map<number, string[]>();
    for (const m of plan) {
      expect(m.court).toBeGreaterThanOrEqual(1);
      expect(m.court).toBeLessThanOrEqual(3);
      rounds.set(m.round, [...(rounds.get(m.round) ?? []), m.teamA, m.teamB]);
    }
    for (const sides of rounds.values()) {
      expect(new Set(sides).size).toBe(sides.length);
    }
    // 45 / 3 = 15 is the floor; greedy packing stays close to it.
    expect(rounds.size).toBeLessThanOrEqual(17);
  });

  it('never uses more courts than half the pairs', () => {
    const plan = roundRobinOnCourts(teams(4), 5);
    expect(Math.max(...plan.map((m) => m.court))).toBe(2);
  });
});

describe('winner stays on', () => {
  it('fills the courts and queues the rest', () => {
    const { matches, queue } = winnerStaysStart(teams(7), 2);
    expect(matches.map((m) => [m.teamA, m.teamB])).toEqual([
      ['Pair A', 'Pair B'],
      ['Pair C', 'Pair D'],
    ]);
    expect(queue).toEqual(['Pair E', 'Pair F', 'Pair G']);
  });

  it('winner meets the head of the queue, loser goes to the back', () => {
    const next = winnerStaysNext('Pair A', 'Pair B', ['Pair E', 'Pair F']);
    expect(next).toEqual({ challenger: 'Pair E', queue: ['Pair F', 'Pair B'] });
  });

  it('with nobody waiting the loser comes straight back', () => {
    expect(winnerStaysNext('Pair A', 'Pair B', []).challenger).toBe('Pair B');
  });
});

describe('king of the court', () => {
  it('winners move up, losers move down', () => {
    const { matches } = kingOfCourtStart(teams(6), 3);
    expect(matches).toHaveLength(3);
    const next = kingOfCourtNext(
      [
        { court: 1, winner: 'Pair A', loser: 'Pair B' },
        { court: 2, winner: 'Pair C', loser: 'Pair D' },
        { court: 3, winner: 'Pair E', loser: 'Pair F' },
      ],
      [],
      2,
    );
    expect(next.matches.map((m) => [m.court, m.teamA, m.teamB])).toEqual([
      [1, 'Pair A', 'Pair C'],
      [2, 'Pair B', 'Pair E'],
      [3, 'Pair D', 'Pair F'],
    ]);
  });

  it('a waiting pair replaces the bottom-court loser', () => {
    const next = kingOfCourtNext(
      [
        { court: 1, winner: 'Pair A', loser: 'Pair B' },
        { court: 2, winner: 'Pair C', loser: 'Pair D' },
      ],
      ['Pair E'],
      2,
    );
    expect(next.matches.map((m) => [m.teamA, m.teamB])).toEqual([
      ['Pair A', 'Pair C'],
      ['Pair B', 'Pair E'],
    ]);
    expect(next.waiting).toEqual(['Pair D']);
  });

  it('every side is on court or waiting exactly once', () => {
    const next = kingOfCourtNext(
      [
        { court: 1, winner: 'A', loser: 'B' },
        { court: 2, winner: 'C', loser: 'D' },
        { court: 3, winner: 'E', loser: 'F' },
      ],
      ['G', 'H'],
      2,
    );
    const all = [
      ...next.matches.flatMap((m) => [m.teamA, m.teamB]),
      ...next.waiting,
    ].sort();
    expect(all).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
  });
});

describe('balancedPairs', () => {
  it('pairs strongest with weakest', () => {
    const people = [5, 4, 3, 2, 1, 0].map((level) => ({ level }));
    const pairs = balancedPairs(people, 2).map((p) =>
      p.map((x) => x.level).sort(),
    );
    expect(pairs).toEqual([
      [0, 5],
      [1, 4],
      [2, 3],
    ]);
  });

  it('leaves the odd player out', () => {
    expect(balancedPairs([1, 2, 3].map((level) => ({ level })), 2)).toHaveLength(1);
  });
});

describe('scoring rules', () => {
  const badminton = RACKET_SPORT_RULES.badminton;
  const valid = (a: number, b: number, raceTo = 21) =>
    invalidGameReason({ a, b }, raceTo, 2, badminton.capFor(raceTo));

  it.each([
    [21, 15],
    [21, 19],
    [23, 21],
    [30, 28],
    [30, 29],
    [0, 21],
  ])('badminton %i-%i is valid', (a, b) => expect(valid(a, b)).toBeNull());

  it.each([
    [21, 20],
    [22, 19],
    [31, 29],
    [25, 20],
    [21, 21],
    [15, 10],
  ])('badminton %i-%i is rejected', (a, b) => expect(valid(a, b)).not.toBeNull());

  it('tennis set 7-6 and 7-5 are valid, 6-5 and 8-6 are not', () => {
    const t = RACKET_SPORT_RULES.tennis;
    const check = (a: number, b: number) =>
      invalidGameReason({ a, b }, 6, t.winBy, t.capFor(6));
    expect(check(6, 4)).toBeNull();
    expect(check(7, 5)).toBeNull();
    expect(check(7, 6)).toBeNull();
    expect(check(6, 5)).not.toBeNull();
    expect(check(8, 6)).not.toBeNull();
  });

  it('padel race to 24 is first to 24', () => {
    expect(invalidGameReason({ a: 24, b: 23 }, 24, 1, null)).toBeNull();
    expect(invalidGameReason({ a: 25, b: 23 }, 24, 1, null)).not.toBeNull();
  });

  it('decides a best of 3', () => {
    expect(
      decideMatch(
        [
          { a: 21, b: 18 },
          { a: 19, b: 21 },
          { a: 21, b: 15 },
        ],
        21,
        3,
        2,
        30,
      ),
    ).toEqual({ gamesA: 2, gamesB: 1, winner: 'A' });
  });

  it('rejects an unfinished match and a game after it was decided', () => {
    expect(() => decideMatch([{ a: 21, b: 18 }], 21, 3, 2, 30)).toThrow(
      /not finished/,
    );
    expect(() =>
      decideMatch(
        [
          { a: 21, b: 18 },
          { a: 21, b: 18 },
          { a: 21, b: 18 },
        ],
        21,
        3,
        2,
        30,
      ),
    ).toThrow(/already decided/);
  });

  it('badminton race to 21, 1 game ≈ 12 minutes a match', () => {
    expect(estimatedMatchMinutes(badminton, 21, 1)).toBe(12);
  });
});

describe('roundsThatFit', () => {
  it('a 3h booking of 12-minute matches holds 14 rounds', () => {
    expect(roundsThatFit(180, 12)).toBe(14);
  });
});

describe('racketStandings', () => {
  it('ranks by wins, then game diff, then point diff; skips unplayed', () => {
    const table = racketStandings(
      [
        { teamA: 'A', teamB: 'B', scoreA: 2, scoreB: 0, games: [{ a: 21, b: 10 }, { a: 21, b: 10 }] },
        { teamA: 'C', teamB: 'B', scoreA: 2, scoreB: 1, games: [{ a: 21, b: 19 }, { a: 19, b: 21 }, { a: 21, b: 19 }] },
        { teamA: 'A', teamB: 'C', scoreA: null, scoreB: null },
      ],
      ['A', 'B', 'C', 'D'],
    );
    expect(table.map((r) => r.team)).toEqual(['A', 'C', 'D', 'B']);
    expect(table[0]).toMatchObject({ won: 1, gamesWon: 2, pointDifference: 22 });
    expect(table.find((r) => r.team === 'D')!.played).toBe(0);
  });
});
