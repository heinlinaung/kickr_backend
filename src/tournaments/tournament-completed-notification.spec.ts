import { Types } from 'mongoose';
import { TournamentPhasesService } from './tournament-phases.service';

const id = () => new Types.ObjectId();
const query = (value: unknown) => {
  const q: any = { select: () => q, lean: () => Promise.resolve(value) };
  return q;
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('tournament completed notification', () => {
  const setup = (previousStatus: string, format = 'KNOCKOUT') => {
    const [captain, a, b] = [id(), id(), id()];
    const home = {
      _id: id(),
      name: 'Reds',
      captainId: captain,
      players: [captain, a],
    };
    const away = { _id: id(), name: 'Blues', captainId: b, players: [b] };
    const final = {
      homeTeamId: home._id,
      awayTeamId: away._id,
      winnerTeamId: home._id as Types.ObjectId | null,
    };
    const round = { _id: id(), teams: 2, isThirdPlace: false };
    const t: any = {
      _id: id(),
      title: 'Winter Cup',
      format,
      status: previousStatus,
    };
    const notifyUsers = jest.fn().mockResolvedValue({ notified: 3, pushed: 3 });
    const teamFind = jest.fn(() => query([home, away]));
    const service = new TournamentPhasesService(
      {
        findOneAndUpdate: jest.fn(() => query({ status: previousStatus })),
        updateOne: jest.fn(),
      } as any,
      { find: teamFind } as any,
      { findOne: () => query({ _id: id() }), updateOne: jest.fn() } as any,
      {} as any,
      {} as any,
      { find: () => query([round]) } as any,
      { findOne: () => query(final), exists: jest.fn() } as any,
      {} as any,
      {} as any,
      { notifyUsers } as any,
    ) as any;
    return {
      service,
      t,
      home,
      away,
      final,
      notifyUsers,
      teamFind,
      captain,
      a,
      b,
    };
  };

  it('notifies captains and players of approved teams after the final', async () => {
    const s = setup('KNOCKOUT_IN_PROGRESS');
    await s.service.afterKnockoutResult(s.t);
    await flush();

    expect(s.t.status).toBe('COMPLETED');
    expect(s.teamFind).toHaveBeenCalledWith({
      tournamentId: s.t._id,
      status: { $nin: ['PENDING', 'REJECTED', 'WITHDRAWN'] },
    });
    expect(s.notifyUsers).toHaveBeenCalledTimes(1);
    const [userIds, payload] = s.notifyUsers.mock.calls[0];
    expect(new Set(userIds)).toEqual(
      new Set([s.captain, s.a, s.b].map(String)),
    );
    expect(payload).toEqual({
      title: 'Tournament finished',
      body: 'Winter Cup is over. Reds won! See the final results.',
      type: 'tournament',
      refId: String(s.t._id),
    });
  });

  it('stays quiet while the final is undecided', async () => {
    const s = setup('KNOCKOUT_IN_PROGRESS');
    s.final.winnerTeamId = null;
    await s.service.afterKnockoutResult(s.t);
    await flush();
    expect(s.notifyUsers).not.toHaveBeenCalled();
  });

  it('does not notify again when a completed final is edited', async () => {
    const s = setup('COMPLETED');
    await s.service.afterKnockoutResult(s.t);
    await flush();
    expect(s.notifyUsers).not.toHaveBeenCalled();
  });

  it('notifies when the last league match completes a league', async () => {
    const s = setup('LEAGUE_IN_PROGRESS', 'LEAGUE');
    s.service.leagueOnlyState = jest.fn().mockResolvedValue({
      ties: [],
      qualifiers: [
        { teamId: String(s.away._id) },
        { teamId: String(s.home._id) },
      ],
    });
    await s.service.afterLeagueResult(s.t);
    await flush();
    expect(s.notifyUsers).toHaveBeenCalledTimes(1);
    expect(s.notifyUsers.mock.calls[0][1].body).toContain('Blues won!');
  });

  it('still completes when notifying fails', async () => {
    const s = setup('KNOCKOUT_IN_PROGRESS');
    s.service.logger = { error: jest.fn() };
    s.notifyUsers.mockRejectedValue(new Error('down'));
    await expect(s.service.afterKnockoutResult(s.t)).resolves.toBeUndefined();
    await flush();
    expect(s.notifyUsers).toHaveBeenCalled();
    expect(s.service.logger.error).toHaveBeenCalled();
    expect(s.t.status).toBe('COMPLETED');
  });
});
