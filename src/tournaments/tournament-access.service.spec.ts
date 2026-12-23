import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';
import { TournamentAccessService } from './tournament-access.service';
import { Group } from '../groups/schemas/group.schema';
import { GroupMember } from '../groups/schemas/group-member.schema';

function q<T>(value: T): any {
  const chain: any = {
    select: () => chain,
    lean: () => chain,
    then: (res: any, rej: any) => Promise.resolve(value).then(res, rej),
  };
  return chain;
}

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return ((e as HttpException).getResponse() as { code?: string }).code;
  }
  return undefined;
}

describe('TournamentAccessService', () => {
  let service: TournamentAccessService;
  const groupModel: any = {};
  const memberModel: any = {};

  const G = new Types.ObjectId();
  const CREATOR = new Types.ObjectId().toString();
  const ADMIN = new Types.ObjectId().toString();

  beforeEach(async () => {
    jest.clearAllMocks();
    Object.assign(groupModel, {
      findById: jest.fn(() => q({ _id: G, tournamentEnabled: true })),
    });
    Object.assign(memberModel, {
      exists: jest.fn().mockResolvedValue({ _id: 'row' }),
    });
    const m = await Test.createTestingModule({
      providers: [
        TournamentAccessService,
        { provide: getModelToken(Group.name), useValue: groupModel },
        { provide: getModelToken(GroupMember.name), useValue: memberModel },
      ],
    }).compile();
    service = m.get(TournamentAccessService);
  });

  describe('assertCanCreate', () => {
    it('lets a group admin create once the group is approved', async () => {
      await expect(
        service.assertCanCreate(G.toString(), ADMIN),
      ).resolves.toBeTruthy();
      expect(memberModel.exists).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'approved',
          role: { $in: ['owner', 'admin'] },
        }),
      );
    });

    it('refuses a group without permission', async () => {
      groupModel.findById.mockReturnValue(
        q({ _id: G, tournamentEnabled: false }),
      );
      expect(await codeOf(service.assertCanCreate(G.toString(), ADMIN))).toBe(
        'TOURNAMENT_PERMISSION_REQUIRED',
      );
    });

    it('refuses a non-admin', async () => {
      memberModel.exists.mockResolvedValue(null);
      expect(await codeOf(service.assertCanCreate(G.toString(), ADMIN))).toBe(
        'NOT_GROUP_ADMIN',
      );
    });

    it('404s an unknown or invalid group', async () => {
      groupModel.findById.mockReturnValue(q(null));
      expect(await codeOf(service.assertCanCreate(G.toString(), ADMIN))).toBe(
        'GROUP_NOT_FOUND',
      );
      expect(await codeOf(service.assertCanCreate('nope', ADMIN))).toBe(
        'GROUP_NOT_FOUND',
      );
    });
  });

  describe('assertCanManage', () => {
    const groupTournament = { createdBy: CREATOR, groupId: G };

    it('lets any group admin manage, not only the creator', async () => {
      await expect(
        service.assertCanManage(groupTournament, ADMIN),
      ).resolves.toBeUndefined();
    });

    it('refuses the creator once they are no longer a group admin', async () => {
      memberModel.exists.mockResolvedValue(null);
      expect(
        await codeOf(service.assertCanManage(groupTournament, CREATOR)),
      ).toBe('NOT_ORGANIZER');
    });

    it('refuses everyone once the permission is revoked', async () => {
      groupModel.findById.mockReturnValue(
        q({ _id: G, tournamentEnabled: false }),
      );
      expect(
        await codeOf(service.assertCanManage(groupTournament, ADMIN)),
      ).toBe('TOURNAMENT_PERMISSION_REQUIRED');
    });

    it('keeps legacy tournaments without a group with their creator', async () => {
      const legacy = { createdBy: CREATOR, groupId: null };
      await expect(
        service.assertCanManage(legacy, CREATOR),
      ).resolves.toBeUndefined();
      expect(await codeOf(service.assertCanManage(legacy, ADMIN))).toBe(
        'NOT_ORGANIZER',
      );
      expect(memberModel.exists).not.toHaveBeenCalled();
    });
  });
});
