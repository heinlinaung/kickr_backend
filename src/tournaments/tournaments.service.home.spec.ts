import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { TournamentsService } from './tournaments.service';
import { TournamentPhasesService } from './tournament-phases.service';
import { TournamentAccessService } from './tournament-access.service';
import { Tournament } from './schemas/tournament.schema';
import { TournamentTeam } from './schemas/tournament-team.schema';
import { TournamentMatch } from './schemas/tournament-match.schema';
import { Group } from '../groups/schemas/group.schema';
import { GroupMember } from '../groups/schemas/group-member.schema';

/** A thenable query stub: chain methods return itself, await yields `value`. */
function q<T>(value: T): any {
  const chain: any = {
    select: () => chain,
    sort: jest.fn(() => chain),
    limit: jest.fn(() => chain),
    lean: () => chain,
    then: (res: any, rej: any) => Promise.resolve(value).then(res, rej),
  };
  return chain;
}

describe('TournamentsService — listForHome', () => {
  let service: TournamentsService;
  const tournamentModel: any = {};
  const teamModel: any = {};
  const memberModel: any = {};
  const USER = new Types.ObjectId();
  const OTHER = new Types.ObjectId();
  const GROUP = new Types.ObjectId();
  const T_OWN = new Types.ObjectId();
  const T_PLAY = new Types.ObjectId();
  const T_GROUP = new Types.ObjectId();
  const TEAM = new Types.ObjectId();
  let tQuery: any;

  beforeEach(async () => {
    jest.clearAllMocks();
    tQuery = q([
      { _id: T_OWN, createdBy: USER },
      { _id: T_PLAY, createdBy: OTHER },
      { _id: T_GROUP, createdBy: OTHER, groupId: GROUP },
    ]);
    Object.assign(tournamentModel, { find: jest.fn(() => tQuery) });
    Object.assign(teamModel, {
      find: jest.fn(() =>
        q([
          { _id: TEAM, tournamentId: T_PLAY, name: 'Lions', captainId: USER },
        ]),
      ),
    });
    Object.assign(memberModel, {
      find: jest.fn(() => q([{ groupId: GROUP }])),
    });

    const m = await Test.createTestingModule({
      providers: [
        TournamentsService,
        { provide: getModelToken(Tournament.name), useValue: tournamentModel },
        { provide: getModelToken(TournamentTeam.name), useValue: teamModel },
        { provide: getModelToken(TournamentMatch.name), useValue: {} },
        { provide: getModelToken(GroupMember.name), useValue: memberModel },
        { provide: getModelToken(Group.name), useValue: {} },
        { provide: TournamentPhasesService, useValue: {} },
        { provide: ConfigService, useValue: { get: () => '' } },
        { provide: TournamentAccessService, useValue: {} },
      ],
    }).compile();
    service = m.get(TournamentsService);
  });

  it('matches organized, played-in and group tournaments, running only', async () => {
    await service.listForHome(USER.toString());
    const filter = tournamentModel.find.mock.calls[0][0];
    const [, active, reach] = filter.$and;
    expect(active.status.$nin).toEqual(
      expect.arrayContaining(['COMPLETED', 'CANCELLED']),
    );
    expect(reach.$or).toEqual([
      { createdBy: USER },
      { _id: { $in: [T_PLAY] } },
      { groupId: { $in: [GROUP] } },
    ]);
    expect(teamModel.find.mock.calls[0][0].status).toEqual({
      $nin: ['WITHDRAWN', 'REJECTED'],
    });
    expect(memberModel.find.mock.calls[0][0]).toEqual({
      userId: USER,
      status: 'approved',
    });
    expect(tQuery.sort).toHaveBeenCalledWith({ createdAt: -1 });
    expect(tQuery.limit).toHaveBeenCalledWith(20);
  });

  it('labels rows with createdByMe and myTeam', async () => {
    const rows = await service.listForHome(USER.toString());
    expect(rows.map((r) => r.createdByMe)).toEqual([true, false, false]);
    expect(rows[1].myTeam).toEqual({
      _id: TEAM,
      name: 'Lions',
      isCaptain: true,
    });
    expect(rows[0].myTeam).toBeNull();
    expect(rows[2].myTeam).toBeNull();
  });

  it('only checks createdBy when the user has no teams or groups', async () => {
    teamModel.find.mockReturnValue(q([]));
    memberModel.find.mockReturnValue(q([]));
    await service.listForHome(USER.toString());
    const reach = tournamentModel.find.mock.calls[0][0].$and[2];
    expect(reach.$or).toEqual([{ createdBy: USER }]);
  });

  it('caps the limit at 50 and falls back to 20 for junk', async () => {
    await service.listForHome(USER.toString(), undefined, 500);
    expect(tQuery.limit).toHaveBeenLastCalledWith(50);
    await service.listForHome(USER.toString(), undefined, NaN);
    expect(tQuery.limit).toHaveBeenLastCalledWith(20);
  });

  it('applies a status filter and rejects unknown ones', async () => {
    await service.listForHome(USER.toString(), 'REGISTRATION_OPEN');
    expect(tournamentModel.find.mock.calls[0][0].$and[0]).toEqual({
      status: 'REGISTRATION_OPEN',
    });
    await expect(
      service.listForHome(USER.toString(), 'NOPE'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
