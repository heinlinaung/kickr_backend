import {
  basketballStandings,
  buildTeams,
  nextGame,
  reachedTarget,
  resolveSetup,
  tally,
  teamPlan,
} from './basketball.rules';

describe('resolveSetup', () => {
  it('defaults to 5v5, first to 21 win by 2, winner stays max 3', () => {
    expect(resolveSetup({})).toMatchObject({
      format: '5v5',
      playersPerSide: 5,
      endMode: 'points',
      target: 21,
      winBy: 2,
      periods: 1,
      nextGame: 'winner_stays',
      maxWins: 3,
    });
  });

  it('timed modes carry periods and minutes, no target', () => {
    expect(resolveSetup({ endMode: 'quarters' })).toMatchObject({
      target: null,
      periods: 4,
      periodMinutes: 10,
      winBy: 1,
    });
    expect(resolveSetup({ endMode: 'halves' })).toMatchObject({
      periods: 2,
      periodMinutes: 12,
    });
  });

  it('both out has no win limit', () => {
    expect(
      resolveSetup({ nextGame: 'both_out', maxWins: 5 }).maxWins,
    ).toBeNull();
  });

  it('rejects options that do not exist', () => {
    expect(() => resolveSetup({ format: '2v2' })).toThrow(/format/);
    expect(() => resolveSetup({ target: 30 })).toThrow(/target/);
    expect(() => resolveSetup({ maxWins: 0 })).toThrow(/maxWins/);
  });
});

describe('teamPlan', () => {
  it('17 players, 5 a side: 3 teams, 2 subs on the first teams', () => {
    expect(teamPlan(17, 5)).toEqual({
      teams: 3,
      extraPlayers: 2,
      sizes: [6, 6, 5],
    });
  });

  it('exact split has no subs', () => {
    expect(teamPlan(9, 3)).toEqual({
      teams: 3,
      extraPlayers: 0,
      sizes: [3, 3, 3],
    });
  });
});

describe('buildTeams', () => {
  const people = [5, 4, 3, 2, 1, 1].map((level, i) => ({ id: i, level }));

  it('balanced snake draft fills each team to its size', () => {
    const teams = buildTeams(people, [3, 3], 'balanced');
    expect(teams.map((t) => t.length)).toEqual([3, 3]);
    const sum = (t: { level: number }[]) => t.reduce((s, p) => s + p.level, 0);
    expect(Math.abs(sum(teams[0]) - sum(teams[1]))).toBeLessThanOrEqual(2);
  });

  it('random keeps the given order', () => {
    const teams = buildTeams(people, [4, 2], 'random');
    expect(teams[0].map((p) => p.id)).toEqual([0, 1, 2, 3]);
    expect(teams[1].map((p) => p.id)).toEqual([4, 5]);
  });
});

describe('tally / reachedTarget', () => {
  const points = { endMode: 'points' as const, target: 21, winBy: 2 };

  it('sums baskets and counts fouls for the current period only', () => {
    const t = tally(
      [
        { side: 'A', type: 'score', points: 3, period: 1 },
        { side: 'B', type: 'score', points: 2, period: 1 },
        { side: 'A', type: 'foul', points: 0, period: 1 },
        { side: 'A', type: 'foul', points: 0, period: 2 },
      ],
      2,
    );
    expect(t).toEqual({ scoreA: 3, scoreB: 2, foulsA: 1, foulsB: 0 });
  });

  it('first to 21 needs a two-point lead', () => {
    expect(reachedTarget(points, 21, 19)).toBe(true);
    expect(reachedTarget(points, 21, 20)).toBe(false);
    expect(reachedTarget(points, 23, 21)).toBe(true);
    expect(reachedTarget(points, 20, 10)).toBe(false);
  });

  it('timed games never end on their own', () => {
    expect(
      reachedTarget({ endMode: 'quarters', target: null, winBy: 1 }, 80, 2),
    ).toBe(false);
  });
});

describe('nextGame', () => {
  const start = { queue: ['C'], streakTeam: null, streakWins: 0 };

  it('winner stays and meets the waiting team; loser goes to the back', () => {
    const r = nextGame('winner_stays', 3, start, 'A', 'B');
    expect([r.teamA, r.teamB]).toEqual(['A', 'C']);
    expect(r.state).toEqual({ queue: ['B'], streakTeam: 'A', streakWins: 1 });
  });

  it('after max wins in a row the winner goes off too', () => {
    const r = nextGame(
      'winner_stays',
      3,
      { queue: ['C'], streakTeam: 'A', streakWins: 2 },
      'A',
      'B',
    );
    expect([r.teamA, r.teamB]).toEqual(['C', 'B']);
    expect(r.state).toEqual({ queue: ['A'], streakTeam: null, streakWins: 0 });
  });

  it('a new winner starts its streak at 1', () => {
    const r = nextGame(
      'winner_stays',
      3,
      { queue: ['C'], streakTeam: 'A', streakWins: 2 },
      'B',
      'A',
    );
    expect(r.state.streakTeam).toBe('B');
    expect(r.state.streakWins).toBe(1);
  });

  it('both out: next two teams come in', () => {
    const r = nextGame(
      'both_out',
      null,
      { queue: ['C', 'D'], streakTeam: null, streakWins: 0 },
      'A',
      'B',
    );
    expect([r.teamA, r.teamB]).toEqual(['C', 'D']);
    expect(r.state.queue).toEqual(['A', 'B']);
  });

  it('two teams just play again', () => {
    const r = nextGame('winner_stays', 3, { ...start, queue: [] }, 'A', 'B');
    expect([r.teamA, r.teamB]).toEqual(['A', 'B']);
  });
});

describe('basketballStandings', () => {
  it('orders by wins then point difference, tracks best streak, skips live games', () => {
    const table = basketballStandings(
      [
        {
          matchNumber: 1,
          teamA: 'A',
          teamB: 'B',
          scoreA: 21,
          scoreB: 15,
          gameStatus: 'final',
        },
        {
          matchNumber: 2,
          teamA: 'A',
          teamB: 'C',
          scoreA: 21,
          scoreB: 19,
          gameStatus: 'final',
        },
        {
          matchNumber: 3,
          teamA: 'A',
          teamB: 'B',
          scoreA: null,
          scoreB: null,
          gameStatus: 'live',
        },
      ],
      ['A', 'B', 'C'],
    );
    expect(table[0]).toMatchObject({
      team: 'A',
      won: 2,
      bestStreak: 2,
      pointDifference: 8,
    });
    expect(table.map((r) => r.team)).toEqual(['A', 'C', 'B']);
  });
});
