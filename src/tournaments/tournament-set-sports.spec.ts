import { normalizeSettings, validateSettings } from './tournament-engine';
import {
  setScoreError,
  setsError,
  TournamentPhasesService,
} from './tournament-phases.service';
import { Types } from 'mongoose';
import { isSetSport, setsToWin } from './tournament.constants';

describe('set sports (tennis, badminton, padel)', () => {
  it('recognises set sports, case-insensitively', () => {
    expect(isSetSport('tennis')).toBe(true);
    expect(isSetSport('Badminton ')).toBe(true);
    expect(isSetSport('padel')).toBe(true);
    expect(isSetSport('football')).toBe(false);
    expect(isSetSport('basketball')).toBe(false);
    expect(isSetSport(null)).toBe(false);
  });

  it('sets to win a best-of match', () => {
    expect(setsToWin(1)).toBe(1);
    expect(setsToWin(3)).toBe(2);
    expect(setsToWin(5)).toBe(3);
  });

  describe('normalizeSettings', () => {
    it('defaults a set sport to best of 1, single round robin, one leg', () => {
      const s = normalizeSettings('LEAGUE_KNOCKOUT', {}, 8, 'tennis');
      expect(s.bestOf).toBe(1);
      expect(s.league!.roundRobin).toBe('SINGLE');
      expect(s.knockout!.legs).toBe(1);
    });

    it('keeps best of 3 and an optional home & away league', () => {
      const s = normalizeSettings(
        'LEAGUE',
        { bestOf: 3, league: { roundRobin: 'DOUBLE' } },
        8,
        'badminton',
      );
      expect(s.bestOf).toBe(3);
      expect(s.league!.roundRobin).toBe('DOUBLE');
      expect(validateSettings('LEAGUE', s, 8)).toBeNull();
    });

    it('drops bestOf for other sports', () => {
      const s = normalizeSettings('LEAGUE', { bestOf: 3 }, 8, 'football');
      expect(s.bestOf).toBeUndefined();
    });
  });

  describe('knockout.bestOf', () => {
    const mixed = (input: object, sport = 'badminton') =>
      normalizeSettings('LEAGUE_KNOCKOUT', input, 8, sport);

    it('is kept apart from the league best of', () => {
      const s = mixed({ bestOf: 1, knockout: { bestOf: 5 } });
      expect(s.bestOf).toBe(1);
      expect(s.knockout!.bestOf).toBe(5);
      expect(validateSettings('LEAGUE_KNOCKOUT', s, 8)).toBeNull();
    });

    it('defaults to bestOf', () => {
      expect(mixed({ bestOf: 3 }).knockout!.bestOf).toBe(3);
      expect(mixed({}).knockout!.bestOf).toBe(1);
    });

    it('is dropped for other sports and knockout-only', () => {
      const input = { knockout: { bestOf: 5 as const } };
      expect(mixed(input, 'football').knockout).not.toHaveProperty('bestOf');
      expect(
        normalizeSettings('KNOCKOUT', input, 8, 'tennis').knockout,
      ).not.toHaveProperty('bestOf');
    });

    it('rejects anything but 1, 3 and 5', () => {
      const s = mixed({ knockout: { bestOf: 4 } });
      expect(validateSettings('LEAGUE_KNOCKOUT', s, 8)).toMatch(
        /knockout\.bestOf/,
      );
    });
  });

  describe('validateSettings', () => {
    it('rejects bestOf other than 1 or 3', () => {
      const s = normalizeSettings('LEAGUE', { bestOf: 5 }, 8, 'padel');
      expect(validateSettings('LEAGUE', s, 8)).toMatch(/bestOf/);
    });

    it('rejects two-legged knockout ties', () => {
      const s = normalizeSettings(
        'KNOCKOUT',
        { knockout: { legs: 2 } },
        8,
        'tennis',
      );
      expect(validateSettings('KNOCKOUT', s, 8)).toMatch(/legs must be 1/);
    });

    it('still allows two legs for football', () => {
      const s = normalizeSettings(
        'KNOCKOUT',
        { knockout: { legs: 2 } },
        8,
        'football',
      );
      expect(validateSettings('KNOCKOUT', s, 8)).toBeNull();
    });
  });

  describe('setScoreError', () => {
    it.each([
      [1, 0, 1],
      [0, 1, 1],
      [2, 0, 3],
      [2, 1, 3],
      [1, 2, 3],
      [3, 0, 5],
      [2, 3, 5],
    ])('%i–%i is a valid best-of-%i result', (h, a, bestOf) => {
      expect(setScoreError(h, a, bestOf)).toBeNull();
    });

    it.each([
      [0, 0, 1],
      [1, 1, 1],
      [2, 0, 1],
      [1, 0, 3],
      [2, 2, 3],
      [3, 0, 3],
      [1, 1, 3],
      [2, 1, 5],
      [4, 1, 5],
    ])('%i–%i is not a best-of-%i result', (h, a, bestOf) => {
      expect(setScoreError(h, a, bestOf)).not.toBeNull();
    });
  });

  const sets = (...pairs: [number, number][]) =>
    pairs.map(([home, away]) => ({ home, away }));

  describe('setsError', () => {
    it.each([
      ['badminton', 21, 19],
      ['badminton', 22, 20],
      ['badminton', 30, 29],
      ['badminton', 19, 21],
      ['tennis', 6, 4],
      ['tennis', 7, 5],
      ['tennis', 7, 6],
      ['padel', 6, 4],
      ['Padel ', 6, 7],
    ])('%s %i–%i is a valid set', (sport, h, a) => {
      expect(setsError(sets([h, a]), sport, 1)).toBeNull();
    });

    it.each([
      ['badminton', 21, 20],
      ['badminton', 25, 20],
      ['badminton', 31, 29],
      ['tennis', 6, 5],
      ['tennis', 7, 4],
      ['tennis', 8, 6],
      ['padel', 6, 5],
      ['padel', 21, 15],
      ['tennis', 6, 6],
    ])('%s %i–%i is rejected', (sport, h, a) => {
      expect(setsError(sets([h, a]), sport, 1)).toMatch(/Set 1 can't end/);
    });

    it('checks the match as a whole', () => {
      const ok = sets([6, 4], [4, 6], [7, 6]);
      expect(setsError(ok, 'tennis', 3)).toBeNull();
      expect(setsError(sets([6, 4]), 'tennis', 3)).toMatch(/Best of 3/);
      expect(setsError(sets([6, 4], [4, 6]), 'tennis', 3)).toMatch(/Best of 3/);
      expect(setsError(sets([6, 4], [6, 4], [6, 4]), 'tennis', 3)).toMatch(
        /already decided/,
      );
    });
  });

  describe('saveResult', () => {
    const setup = (
      sportType = 'badminton',
      saved: object = {},
      settings: object = { bestOf: 3 },
    ) => {
      const match: any = {
        _id: new Types.ObjectId(),
        tournamentId: new Types.ObjectId(),
        stage: 'LEAGUE',
        status: 'SCHEDULED',
        homeTeamId: new Types.ObjectId(),
        awayTeamId: new Types.ObjectId(),
        homeGoals: null,
        awayGoals: null,
        sets: null,
        save: jest.fn(),
        ...saved,
      };
      const service: any = Object.create(TournamentPhasesService.prototype);
      service.matchModel = { findById: jest.fn().mockResolvedValue(match) };
      service.loadOwned = jest.fn().mockResolvedValue({
        sportType,
        format: 'LEAGUE',
        status: 'LEAGUE_IN_PROGRESS',
        settings,
      });
      service.refreshGroup = jest.fn();
      service.afterLeagueResult = jest.fn();
      service.saveKnockoutResult = jest.fn((_t, _m, fields) => fields);
      return (dto: object) => service.saveResult(String(match._id), 'u', dto);
    };
    const played = sets([21, 19], [18, 21], [21, 15]);

    it('saves the sets and works out sets won', async () => {
      await expect(setup()({ sets: played })).resolves.toMatchObject({
        homeGoals: 2,
        awayGoals: 1,
        sets: played,
        status: 'COMPLETED',
      });
    });

    it('uses the best of the phase the match is in', async () => {
      const settings = { bestOf: 1, knockout: { bestOf: 5 } };
      const league = setup('badminton', {}, settings);
      const knockout = setup('badminton', { stage: 'KNOCKOUT' }, settings);
      const five = sets([21, 19], [18, 21], [21, 15], [10, 21], [21, 12]);

      await expect(knockout({ sets: five })).resolves.toMatchObject({
        homeGoals: 3,
        awayGoals: 2,
      });
      await expect(knockout({ homeGoals: 1, awayGoals: 0 })).rejects.toThrow(
        /Best of 5/,
      );
      await expect(knockout({ forfeit: 'HOME' })).resolves.toMatchObject({
        homeGoals: 0,
        awayGoals: 3,
      });
      await expect(league({ homeGoals: 3, awayGoals: 0 })).rejects.toThrow(
        /Best of 1/,
      );
      await expect(
        league({ homeGoals: 1, awayGoals: 0 }),
      ).resolves.toMatchObject({ homeGoals: 1, awayGoals: 0 });
    });

    it('uses bestOf for a knockout saved without its own', async () => {
      const save = setup('badminton', { stage: 'KNOCKOUT' });
      await expect(save({ sets: played })).resolves.toMatchObject({
        homeGoals: 2,
        awayGoals: 1,
      });
    });

    it('still takes sets won alone', async () => {
      await expect(
        setup()({ homeGoals: 2, awayGoals: 0 }),
      ).resolves.toMatchObject({ homeGoals: 2, awayGoals: 0, sets: null });
    });

    it('keeps saved sets only while the score is the same', async () => {
      const saved = { homeGoals: 2, awayGoals: 1, sets: played };
      await expect(
        setup('badminton', saved)({ homeGoals: 2, awayGoals: 1 }),
      ).resolves.toMatchObject({ sets: played });
      await expect(
        setup('badminton', saved)({ homeGoals: 2, awayGoals: 0 }),
      ).resolves.toMatchObject({ sets: null });
      await expect(
        setup('badminton', saved)({ forfeit: 'HOME' }),
      ).resolves.toMatchObject({ homeGoals: 0, awayGoals: 2, sets: null });
    });

    it('rejects sets that disagree, on a forfeit, or in football', async () => {
      await expect(
        setup()({ sets: played, homeGoals: 2, awayGoals: 0 }),
      ).rejects.toThrow(/don't match/);
      await expect(setup()({ sets: played, forfeit: 'HOME' })).rejects.toThrow(
        /forfeit/,
      );
      await expect(setup('football')({ sets: played })).rejects.toThrow(
        /only for tennis/,
      );
    });
  });
});
