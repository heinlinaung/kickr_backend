// src/prepaid/prepaid.service.spec.ts
//
// Prepaid top-up (spec 2026-12-10): requests, approvals, ledger, deductions.
import { Test } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import { PrepaidService } from './prepaid.service';
import { PrepaidWallet } from './schemas/prepaid-wallet.schema';
import { TopupRequest } from './schemas/topup-request.schema';
import { PrepaidLedgerEntry } from './schemas/prepaid-ledger-entry.schema';
import { PrepaidIdempotencyKey } from './schemas/prepaid-idempotency-key.schema';
import { Group } from '../groups/schemas/group.schema';
import { GroupMember } from '../groups/schemas/group-member.schema';
import { Event } from '../events/schemas/event.schema';
import { EventPlayer } from '../events/schemas/event-player.schema';
import { User } from '../users/schemas/user.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { ImageKitService } from '../common/upload/imagekit.service';
import { formatThb, parseAmountToSatang } from './prepaid-money';

const GROUP_ID = '507f1f77bcf86cd799439021';
const OWNER = '507f191e810c19729de860f1';
const CASHIER = '507f191e810c19729de860f2';
const MEMBER = '507f191e810c19729de860f3';
const MEMBER2 = '507f191e810c19729de860f5';
const MEMBER3 = '507f191e810c19729de860f6';
const STRANGER = '507f191e810c19729de860f4';
const REQUEST_ID = '607f1f77bcf86cd799439099';
const EVENT_ID = '707f1f77bcf86cd799439088';
const WALLET_ID = '807f1f77bcf86cd799439077';

const oid = (id: string) => new Types.ObjectId(id);

/**
 * A chainable, awaitable query double: every builder method returns the
 * chain, and it resolves to `result` whether awaited directly or via lean().
 */
const q = (result: any) => {
  const chain: any = {};
  for (const m of ['select', 'sort', 'limit', 'session', 'populate']) {
    chain[m] = jest.fn().mockReturnValue(chain);
  }
  chain.lean = jest.fn().mockResolvedValue(result);
  chain.then = (res: any, rej: any) => Promise.resolve(result).then(res, rej);
  return chain;
};

/** A document double, as findOneAndUpdate/create return without lean(). */
const doc = (fields: Record<string, any>) => ({
  ...fields,
  toObject: () => fields,
});

describe('PrepaidService', () => {
  let service: PrepaidService;
  let walletModel: any;
  let requestModel: any;
  let ledgerModel: any;
  let idemModel: any;
  let groupModel: any;
  let memberModel: any;
  let eventModel: any;
  let userModel: any;
  let notifications: any;
  let imagekit: any;

  const group = {
    _id: oid(GROUP_ID),
    name: 'testing Bkk',
    ownerId: oid(OWNER),
    cashierId: oid(CASHIER),
    paymentDetails: { qrCodeUrl: 'https://ik/qr.png' },
  };

  /** Approved membership for everyone except STRANGER. */
  const memberFindOne = (filter: any) =>
    q(filter.userId?.toString() === STRANGER ? null : { _id: 'm' });

  const pendingRequest = (over: Record<string, any> = {}) => ({
    _id: oid(REQUEST_ID),
    groupId: oid(GROUP_ID),
    userId: oid(MEMBER),
    amount: 50000,
    method: 'bank_transfer',
    screenshotUrl: 'https://ik/shot.png',
    approverId: oid(CASHIER),
    status: 'pending',
    createdAt: new Date('2026-12-10T10:00:00Z'),
    ...over,
  });

  beforeEach(async () => {
    walletModel = {
      findOne: jest.fn().mockReturnValue(q(null)),
      find: jest.fn().mockReturnValue(q([])),
      findById: jest.fn().mockReturnValue(q(null)),
      findOneAndUpdate: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    requestModel = {
      create: jest.fn(async (d: any) => doc({ _id: oid(REQUEST_ID), ...d })),
      findOne: jest.fn().mockReturnValue(q(null)),
      find: jest.fn().mockReturnValue(q([])),
      findOneAndUpdate: jest.fn(),
    };
    ledgerModel = {
      create: jest.fn(async ([d]: any[]) => [
        { _id: new Types.ObjectId(), createdAt: new Date(), ...d },
      ]),
      find: jest.fn().mockReturnValue(q([])),
      exists: jest.fn().mockResolvedValue(null),
    };
    idemModel = {
      create: jest.fn().mockResolvedValue({}),
      findOne: jest.fn().mockReturnValue(q(null)),
      updateOne: jest.fn().mockResolvedValue({}),
      deleteOne: jest.fn().mockReturnValue(Promise.resolve({})),
    };
    groupModel = { findById: jest.fn().mockReturnValue(q(group)) };
    memberModel = {
      findOne: jest.fn(memberFindOne),
      find: jest.fn().mockReturnValue(q([])),
    };
    eventModel = { findOne: jest.fn().mockReturnValue(q(null)) };
    userModel = {
      find: jest
        .fn()
        .mockReturnValue(
          q([{ _id: oid(MEMBER), name: 'Gabriel', profileImage: null }]),
        ),
    };
    notifications = {
      notifyUsers: jest.fn().mockResolvedValue({ notified: 1, pushed: 1 }),
      create: jest.fn().mockResolvedValue({}),
    };
    imagekit = {
      upload: jest
        .fn()
        .mockResolvedValue({ url: 'https://ik/up.heic', fileId: 'f1' }),
    };
    const connection = {
      startSession: jest.fn().mockResolvedValue({
        withTransaction: async (fn: () => Promise<void>) => fn(),
        endSession: jest.fn(),
      }),
    };

    const m = await Test.createTestingModule({
      providers: [
        PrepaidService,
        { provide: getConnectionToken(), useValue: connection },
        { provide: getModelToken(PrepaidWallet.name), useValue: walletModel },
        { provide: getModelToken(TopupRequest.name), useValue: requestModel },
        {
          provide: getModelToken(PrepaidLedgerEntry.name),
          useValue: ledgerModel,
        },
        {
          provide: getModelToken(PrepaidIdempotencyKey.name),
          useValue: idemModel,
        },
        { provide: getModelToken(Group.name), useValue: groupModel },
        { provide: getModelToken(GroupMember.name), useValue: memberModel },
        { provide: getModelToken(Event.name), useValue: eventModel },
        {
          provide: getModelToken(EventPlayer.name),
          useValue: {
            find: jest.fn(() => ({
              select: jest.fn().mockReturnThis(),
              lean: jest.fn().mockResolvedValue([]),
            })),
          },
        },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: NotificationsService, useValue: notifications },
        { provide: ImageKitService, useValue: imagekit },
        { provide: ConfigService, useValue: { get: () => undefined } },
      ],
    }).compile();
    service = m.get(PrepaidService);
  });

  const expectCode = async (
    p: Promise<unknown>,
    status: number,
    code: string,
  ) => {
    await expect(p).rejects.toMatchObject({
      status,
      response: expect.objectContaining({ code }),
    });
  };

  // --- Money helpers ---------------------------------------------------------

  describe('amounts', () => {
    it('parses strings and whole-baht integers to satang', () => {
      expect(parseAmountToSatang('500')).toBe(50000);
      expect(parseAmountToSatang('500.00')).toBe(50000);
      expect(parseAmountToSatang('120.5')).toBe(12050);
      expect(parseAmountToSatang(500)).toBe(50000);
      expect(parseAmountToSatang('-260.00', { signed: true })).toBe(-26000);
    });

    it('refuses floats, zero, negatives and satang where not allowed', () => {
      for (const bad of [12.5, '0', 'abc', '', null, '1.234']) {
        expect(() => parseAmountToSatang(bad)).toThrow();
      }
      expect(() => parseAmountToSatang('-5')).toThrow();
      expect(() =>
        parseAmountToSatang('500.50', { wholeBaht: true }),
      ).toThrow();
    });

    it('formats notification amounts as ฿', () => {
      expect(formatThb(50000)).toBe('฿500');
      expect(formatThb(12050)).toBe('฿120.50');
      expect(formatThb(1000000)).toBe('฿10,000');
    });
  });

  // --- Create request --------------------------------------------------------

  describe('createTopupRequest', () => {
    const dto = (over: Record<string, any> = {}) =>
      ({
        amount: '500',
        method: 'cash',
        approverId: CASHIER,
        ...over,
      }) as any;

    it('creates a pending cash request and notifies the chosen approver', async () => {
      const res = await service.createTopupRequest(GROUP_ID, MEMBER, dto());

      expect(res).toMatchObject({
        status: 'pending',
        amount: '500.00',
        method: 'cash',
        screenshotUrl: null,
        approverId: CASHIER,
      });
      expect(requestModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 50000, status: 'pending' }),
      );
      // Push to the chosen approver…
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        [CASHIER],
        expect.objectContaining({
          body: 'Gabriel sent a ฿500 top-up (cash)',
          type: 'group',
          refId: GROUP_ID,
        }),
      );
      // …and in-app only to the other approver.
      expect(notifications.create).toHaveBeenCalledWith(
        expect.objectContaining({ userId: OWNER }),
      );
    });

    it('requires a screenshot for bank_transfer', async () => {
      await expectCode(
        service.createTopupRequest(
          GROUP_ID,
          MEMBER,
          dto({ method: 'bank_transfer' }),
        ),
        422,
        'SCREENSHOT_REQUIRED',
      );
    });

    it('accepts a screenshot URL, or uploads a file (HEIC served as JPEG)', async () => {
      const viaUrl = await service.createTopupRequest(
        GROUP_ID,
        MEMBER,
        dto({ method: 'bank_transfer', screenshotUrl: 'https://x/s.png' }),
      );
      expect(viaUrl.screenshotUrl).toBe('https://x/s.png');

      const file = {
        mimetype: 'image/heic',
        size: 1000,
        buffer: Buffer.from('x'),
      } as Express.Multer.File;
      const viaFile = await service.createTopupRequest(
        GROUP_ID,
        MEMBER,
        dto({ method: 'bank_transfer' }),
        file,
      );
      expect(imagekit.upload).toHaveBeenCalled();
      expect(viaFile.screenshotUrl).toBe('https://ik/up.heic?tr=f-jpg');
    });

    it.each([['50'], ['500.50'], ['10001'], [12.5]])(
      'rejects amount %p with INVALID_AMOUNT',
      async (amount) => {
        await expectCode(
          service.createTopupRequest(GROUP_ID, MEMBER, dto({ amount })),
          422,
          'INVALID_AMOUNT',
        );
      },
    );

    it('only lets the member pick the owner or cashier', async () => {
      await expectCode(
        service.createTopupRequest(
          GROUP_ID,
          MEMBER,
          dto({ approverId: MEMBER2 }),
        ),
        422,
        'INVALID_APPROVER',
      );
    });

    it('refuses non-members', async () => {
      await expectCode(
        service.createTopupRequest(GROUP_ID, STRANGER, dto()),
        403,
        'NOT_GROUP_MEMBER',
      );
    });
  });

  // --- Approve / reject / cancel ---------------------------------------------

  describe('approveTopupRequest', () => {
    it('flips the request, credits the wallet and appends a top_up row', async () => {
      requestModel.findOneAndUpdate.mockResolvedValue(
        doc(
          pendingRequest({
            status: 'approved',
            handledBy: oid(OWNER),
            handledAt: new Date(),
          }),
        ),
      );
      walletModel.findOneAndUpdate.mockResolvedValue({
        _id: oid(WALLET_ID),
        balance: 76000,
      });

      const res = await service.approveTopupRequest(
        GROUP_ID,
        REQUEST_ID,
        OWNER,
      );

      expect(requestModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'pending' }),
        expect.anything(),
        expect.anything(),
      );
      expect(walletModel.findOneAndUpdate).toHaveBeenCalledWith(
        { groupId: group._id, userId: oid(MEMBER) },
        { $inc: { balance: 50000 } },
        expect.objectContaining({ upsert: true }),
      );
      expect(ledgerModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            type: 'top_up',
            amount: 50000,
            balanceAfter: 76000,
            topupRequestId: oid(REQUEST_ID),
            createdBy: oid(OWNER),
          }),
        ],
        expect.anything(),
      );
      expect(res.balanceAfter).toBe('760.00');
      expect(res.request.status).toBe('approved');
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        [MEMBER],
        expect.objectContaining({
          body: '฿500 added to your prepaid in testing Bkk',
        }),
      );
    });

    it('returns REQUEST_NOT_PENDING to the second approver', async () => {
      requestModel.findOneAndUpdate.mockResolvedValue(null);
      requestModel.findOne.mockReturnValue(q({ status: 'approved' }));

      await expectCode(
        service.approveTopupRequest(GROUP_ID, REQUEST_ID, CASHIER),
        409,
        'REQUEST_NOT_PENDING',
      );
      expect(walletModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(ledgerModel.create).not.toHaveBeenCalled();
    });

    it('refuses members who are not owner or cashier', async () => {
      await expectCode(
        service.approveTopupRequest(GROUP_ID, REQUEST_ID, MEMBER),
        403,
        'NOT_APPROVER',
      );
    });

    it('replays a repeated Idempotency-Key without running again', async () => {
      const stored = { request: { userId: MEMBER, amount: '500.00' } };
      idemModel.create.mockRejectedValue({ code: 11000 });
      idemModel.findOne.mockReturnValue(
        q({ scope: `${GROUP_ID}:approve:${REQUEST_ID}`, response: stored }),
      );

      const res = await service.approveTopupRequest(
        GROUP_ID,
        REQUEST_ID,
        OWNER,
        'tap-1',
      );

      expect(res).toEqual(stored);
      expect(requestModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('refuses a key reused for a different action', async () => {
      idemModel.create.mockRejectedValue({ code: 11000 });
      idemModel.findOne.mockReturnValue(
        q({ scope: 'something-else', response: {} }),
      );
      await expectCode(
        service.approveTopupRequest(GROUP_ID, REQUEST_ID, OWNER, 'tap-1'),
        422,
        'IDEMPOTENCY_KEY_REUSED',
      );
    });

    it('releases the key when the call fails', async () => {
      requestModel.findOneAndUpdate.mockResolvedValue(null);
      requestModel.findOne.mockReturnValue(q({ status: 'rejected' }));
      await expect(
        service.approveTopupRequest(GROUP_ID, REQUEST_ID, OWNER, 'tap-2'),
      ).rejects.toBeDefined();
      expect(idemModel.deleteOne).toHaveBeenCalled();
    });
  });

  describe('rejectTopupRequest', () => {
    it('rejects with a reason, without touching the wallet', async () => {
      requestModel.findOneAndUpdate.mockReturnValue(
        q(
          pendingRequest({
            status: 'rejected',
            rejectReason: 'wrong_amount',
          }),
        ),
      );

      const res = await service.rejectTopupRequest(
        GROUP_ID,
        REQUEST_ID,
        CASHIER,
        {
          reason: 'wrong_amount',
        },
      );

      expect(res).toMatchObject({
        status: 'rejected',
        rejectReason: 'wrong_amount',
        rejectReasonLabel: 'Wrong amount',
      });
      expect(walletModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(ledgerModel.create).not.toHaveBeenCalled();
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        [MEMBER],
        expect.objectContaining({ body: 'Top-up rejected: Wrong amount' }),
      );
    });
  });

  describe('cancelTopupRequest', () => {
    it("hides someone else's request", async () => {
      requestModel.findOneAndUpdate.mockReturnValue(q(null));
      requestModel.findOne.mockReturnValue(q(pendingRequest()));
      await expectCode(
        service.cancelTopupRequest(GROUP_ID, REQUEST_ID, MEMBER2),
        404,
        'TOPUP_REQUEST_NOT_FOUND',
      );
    });

    it('refuses a handled request', async () => {
      requestModel.findOneAndUpdate.mockReturnValue(q(null));
      requestModel.findOne.mockReturnValue(
        q(pendingRequest({ status: 'approved' })),
      );
      await expectCode(
        service.cancelTopupRequest(GROUP_ID, REQUEST_ID, MEMBER),
        409,
        'REQUEST_NOT_PENDING',
      );
    });
  });

  // --- Manual entries --------------------------------------------------------

  describe('createManualEntry', () => {
    it('refuses to credit a member who left (frozen wallet)', async () => {
      walletModel.findOne.mockReturnValue(q({ _id: oid(WALLET_ID) }));
      await expectCode(
        service.createManualEntry(GROUP_ID, STRANGER, OWNER, {
          type: 'adjust',
          amount: '100',
          note: 'x',
        }),
        409,
        'WALLET_FROZEN',
      );
    });

    it('never takes a balance below 0', async () => {
      walletModel.findOneAndUpdate.mockResolvedValue(null);
      walletModel.findOne.mockReturnValue(q({ balance: 10000 }));
      await expectCode(
        service.createManualEntry(GROUP_ID, MEMBER, OWNER, {
          type: 'refund',
          amount: '-260.00',
          note: 'Returned in cash',
        }),
        409,
        'INSUFFICIENT_BALANCE',
      );
      expect(walletModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ balance: { $gte: 26000 } }),
        { $inc: { balance: -26000 } },
        expect.objectContaining({ upsert: false }),
      );
      expect(ledgerModel.create).not.toHaveBeenCalled();
    });
  });

  // --- Event deduction -------------------------------------------------------

  describe('deductEventFees', () => {
    const event = {
      _id: oid(EVENT_ID),
      title: 'Aura Bangkok Thursday',
      status: 'join',
      price: 120,
    };

    beforeEach(() => {
      eventModel.findOne.mockReturnValue(q(event));
      memberModel.find.mockReturnValue(
        q([
          { userId: oid(MEMBER) },
          { userId: oid(MEMBER2) },
          { userId: oid(MEMBER3) },
        ]),
      );
      walletModel.find.mockReturnValue(
        q([
          {
            _id: oid(WALLET_ID),
            userId: oid(MEMBER),
            balance: 38000,
            useForEvents: true,
          },
          {
            _id: new Types.ObjectId(),
            userId: oid(MEMBER2),
            balance: 5000,
            useForEvents: true,
          },
          {
            _id: new Types.ObjectId(),
            userId: oid(MEMBER3),
            balance: 90000,
            useForEvents: false,
          },
        ]),
      );
      walletModel.findOneAndUpdate.mockImplementation(async (filter: any) =>
        filter.userId.toString() === MEMBER
          ? { _id: oid(WALLET_ID), balance: 26000 }
          : null,
      );
      walletModel.findById.mockReturnValue(
        q({ balance: 5000, useForEvents: true }),
      );
    });

    it('deducts who can pay, reports the rest, never blocks the others', async () => {
      const res = await service.deductEventFees(GROUP_ID, EVENT_ID, CASHIER, {
        userIds: [MEMBER, MEMBER2, MEMBER3, STRANGER],
      });

      expect(res).toMatchObject({
        fee: '120.00',
        deducted: 1,
        skipped: 2,
        failed: 1,
      });
      const byUser = Object.fromEntries(res.results.map((r) => [r.userId, r]));
      expect(byUser[MEMBER]).toMatchObject({
        status: 'deducted',
        amount: '-120.00',
        balanceAfter: '260.00',
      });
      expect(byUser[MEMBER2]).toMatchObject({
        status: 'failed',
        code: 'INSUFFICIENT_BALANCE',
        balance: '50.00',
        required: '120.00',
      });
      expect(byUser[MEMBER3]).toMatchObject({ code: 'USE_FOR_EVENTS_OFF' });
      expect(byUser[STRANGER]).toMatchObject({ code: 'NOT_GROUP_MEMBER' });

      expect(walletModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          balance: { $gte: 12000 },
          useForEvents: true,
        }),
        { $inc: { balance: -12000 } },
        expect.objectContaining({ upsert: false }),
      );
      expect(ledgerModel.create).toHaveBeenCalledTimes(1);
      expect(ledgerModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            type: 'event_fee',
            amount: -12000,
            eventId: oid(EVENT_ID),
          }),
        ],
        expect.anything(),
      );

      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        [MEMBER],
        expect.objectContaining({
          body: '฿120 used for Aura Bangkok Thursday · ฿260 left',
        }),
      );
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        [MEMBER2],
        expect.objectContaining({
          body: 'Low prepaid — top up to cover your next event',
        }),
      );
    });

    it('skips members already charged for the event', async () => {
      ledgerModel.exists.mockResolvedValue({ _id: 'x' });
      const res = await service.deductEventFees(GROUP_ID, EVENT_ID, OWNER, {
        userIds: [MEMBER],
      });
      expect(res.results[0]).toMatchObject({
        status: 'skipped',
        code: 'ALREADY_DEDUCTED',
      });
      expect(walletModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('refuses cancelled events and non-approvers', async () => {
      eventModel.findOne.mockReturnValue(q({ ...event, status: 'cancelled' }));
      await expectCode(
        service.deductEventFees(GROUP_ID, EVENT_ID, OWNER, {
          userIds: [MEMBER],
        }),
        409,
        'EVENT_CANCELLED',
      );
      await expectCode(
        service.deductEventFees(GROUP_ID, EVENT_ID, MEMBER, {
          userIds: [MEMBER],
        }),
        403,
        'NOT_APPROVER',
      );
    });
  });

  // --- Reads -----------------------------------------------------------------

  describe('listWallets', () => {
    it('lists balances lowest first, marking members who left as frozen', async () => {
      memberModel.find.mockReturnValue(q([{ userId: oid(MEMBER) }]));
      walletModel.find.mockReturnValue(
        q([
          { userId: oid(MEMBER), balance: 26000, useForEvents: true },
          { userId: oid(STRANGER), balance: 10000, useForEvents: true },
        ]),
      );
      const res = await service.listWallets(GROUP_ID, CASHIER);
      expect(res.items.map((i) => [i.userId, i.balance, i.frozen])).toEqual([
        [OWNER, '0.00', false],
        [STRANGER, '100.00', true],
        [MEMBER, '260.00', false],
      ]);
      expect(res.total).toBe('360.00');
    });

    it('is closed to plain members', async () => {
      await expectCode(
        service.listWallets(GROUP_ID, MEMBER),
        403,
        'NOT_APPROVER',
      );
    });
  });
});
