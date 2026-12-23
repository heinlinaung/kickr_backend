import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';
import { TournamentPermissionsService } from './tournament-permissions.service';
import { TournamentAccessService } from './tournament-access.service';
import { TournamentPermissionRequest } from './schemas/tournament-permission-request.schema';
import { Group } from '../groups/schemas/group.schema';
import { GroupMember } from '../groups/schemas/group-member.schema';
import { User } from '../users/schemas/user.schema';
import { NotificationsService } from '../notifications/notifications.service';

function q<T>(value: T): any {
  const chain: any = {
    select: () => chain,
    sort: () => chain,
    skip: () => chain,
    limit: () => chain,
    populate: () => chain,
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

describe('TournamentPermissionsService', () => {
  let service: TournamentPermissionsService;
  const requestModel: any = {};
  const groupModel: any = {};
  const memberModel: any = {};
  const userModel: any = {};
  const notifications = { notifyUsers: jest.fn() };
  const access: any = {};

  const G = new Types.ObjectId();
  const ADMIN = new Types.ObjectId().toString();
  const SUPER = new Types.ObjectId();
  const REQ = new Types.ObjectId();
  const group = (over: Record<string, unknown> = {}) => ({
    _id: G,
    name: 'Lions FC',
    tournamentEnabled: false,
    ...over,
  });
  const pendingRequest = {
    _id: REQ,
    groupId: G,
    requestedBy: new Types.ObjectId(ADMIN),
    status: 'APPROVED',
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    Object.assign(requestModel, {
      create: jest.fn(async (doc: any) => ({ _id: REQ, ...doc })),
      findOne: jest.fn(() => q(null)),
      find: jest.fn(() => q([])),
      countDocuments: jest.fn().mockResolvedValue(0),
      findOneAndUpdate: jest.fn().mockResolvedValue(pendingRequest),
      exists: jest.fn().mockResolvedValue(null),
    });
    Object.assign(groupModel, { updateOne: jest.fn() });
    Object.assign(memberModel, {
      distinct: jest.fn().mockResolvedValue([new Types.ObjectId(ADMIN)]),
    });
    Object.assign(userModel, { find: jest.fn(() => q([{ _id: SUPER }])) });
    Object.assign(access, {
      assertGroupAdmin: jest.fn(async () => group()),
      loadGroup: jest.fn(async () => group({ tournamentEnabled: true })),
    });

    const m = await Test.createTestingModule({
      providers: [
        TournamentPermissionsService,
        {
          provide: getModelToken(TournamentPermissionRequest.name),
          useValue: requestModel,
        },
        { provide: getModelToken(Group.name), useValue: groupModel },
        { provide: getModelToken(GroupMember.name), useValue: memberModel },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: TournamentAccessService, useValue: access },
        { provide: NotificationsService, useValue: notifications },
      ],
    }).compile();
    service = m.get(TournamentPermissionsService);
  });

  describe('request', () => {
    it('files a PENDING request and notifies superadmins', async () => {
      const res = await service.request(ADMIN, G.toString(), {
        message: 'Monthly cup',
      });
      expect(res).toMatchObject({ groupId: G, message: 'Monthly cup' });
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        [String(SUPER)],
        expect.objectContaining({ type: 'group', refId: String(G) }),
      );
    });

    it('refuses a group that already has permission', async () => {
      access.assertGroupAdmin.mockResolvedValue(
        group({ tournamentEnabled: true }),
      );
      expect(await codeOf(service.request(ADMIN, G.toString(), {}))).toBe(
        'PERMISSION_ALREADY_GRANTED',
      );
    });

    it('refuses a second pending request', async () => {
      requestModel.create.mockRejectedValue({ code: 11000 });
      expect(await codeOf(service.request(ADMIN, G.toString(), {}))).toBe(
        'PERMISSION_REQUEST_PENDING',
      );
    });
  });

  describe('review (approve / reject)', () => {
    it('approving turns the group on and notifies its admins', async () => {
      await service.review(String(SUPER), REQ.toString(), {
        action: 'APPROVE',
        note: 'ok',
      });
      expect(requestModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: REQ, status: 'PENDING' },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'APPROVED',
            reviewNote: 'ok',
          }),
        }),
        { new: true },
      );
      expect(groupModel.updateOne).toHaveBeenCalledWith(
        { _id: G },
        {
          $set: expect.objectContaining({ tournamentEnabled: true }),
        },
      );
      expect(notifications.notifyUsers).toHaveBeenCalled();
    });

    it('rejecting leaves the group off', async () => {
      await service.review(String(SUPER), REQ.toString(), { action: 'REJECT' });
      expect(groupModel.updateOne).not.toHaveBeenCalled();
    });

    it('refuses an already decided request', async () => {
      requestModel.findOneAndUpdate.mockResolvedValue(null);
      requestModel.exists.mockResolvedValue({ _id: REQ });
      expect(
        await codeOf(
          service.review(String(SUPER), REQ.toString(), { action: 'APPROVE' }),
        ),
      ).toBe('PERMISSION_REQUEST_NOT_PENDING');
    });

    it('404s an unknown request', async () => {
      requestModel.findOneAndUpdate.mockResolvedValue(null);
      expect(
        await codeOf(
          service.review(String(SUPER), REQ.toString(), { action: 'APPROVE' }),
        ),
      ).toBe('PERMISSION_REQUEST_NOT_FOUND');
      expect(
        await codeOf(
          service.review(String(SUPER), 'bad', { action: 'REJECT' }),
        ),
      ).toBe('PERMISSION_REQUEST_NOT_FOUND');
    });
  });

  describe('revoke', () => {
    it('turns the group off and marks the approval REVOKED', async () => {
      const res = await service.revoke(String(SUPER), G.toString(), {});
      expect(res.tournamentEnabled).toBe(false);
      expect(groupModel.updateOne).toHaveBeenCalledWith(
        { _id: G },
        { $set: expect.objectContaining({ tournamentEnabled: false }) },
      );
      expect(requestModel.findOneAndUpdate).toHaveBeenCalledWith(
        { groupId: G, status: 'APPROVED' },
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'REVOKED' }),
        }),
        expect.anything(),
      );
    });

    it('refuses a group without permission', async () => {
      access.loadGroup.mockResolvedValue(group());
      expect(
        await codeOf(service.revoke(String(SUPER), G.toString(), {})),
      ).toBe('PERMISSION_NOT_GRANTED');
    });
  });

  it('list rejects an unknown status', async () => {
    expect(await codeOf(service.list('nope'))).toBe('INVALID_REQUEST');
  });
});
