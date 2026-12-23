import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EventsService } from './events.service';
import { eventsProviders } from './events.test-providers';
import { EVENT_STATUSES } from './events.lifecycle';

const EVENT_ID = '507f1f77bcf86cd799439011';
const CREATOR = '507f191e810c19729de860ea';
const STRANGER = '507f191e810c19729de860eb';
const GROUP_ID = '507f191e810c19729de860ec';

/** A saveable event doc double: records what was persisted. */
const eventDoc = (over: Record<string, unknown> = {}) => {
  const doc: any = {
    _id: EVENT_ID,
    createdBy: new Types.ObjectId(CREATOR),
    groupId: null,
    status: 'join',
    joinedCount: 0,
    maxPlayers: 12,
    date: new Date('2026-09-01T10:00:00.000Z'),
    save: jest.fn().mockImplementation(function (this: any) {
      return Promise.resolve(this);
    }),
    toJSON: jest.fn().mockImplementation(function (this: any) {
      const { save, toJSON, ...rest } = this;
      return rest;
    }),
    ...over,
  };
  return doc;
};

describe('EventsService — lifecycle', () => {
  let service: EventsService;
  const eventModel: any = {};
  const playerModel: any = {};
  const memberModel: any = {};
  const groupModel: any = {};
  const teamChatModel: any = {};
  const matchModel: any = {};
  const likeModel: any = {};
  const locations: any = { assertOwnedBy: jest.fn(), assertCanEdit: jest.fn() };
  const notifications: any = { create: jest.fn(), notifyUsers: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    // setStatus archives team chats on the way into `done`.
    teamChatModel.updateMany = jest
      .fn()
      .mockResolvedValue({ modifiedCount: 0 });
    // remove() now cascades to the collections that reference the event.
    teamChatModel.deleteMany = jest.fn().mockResolvedValue({ deletedCount: 0 });
    matchModel.deleteMany = jest.fn().mockResolvedValue({ deletedCount: 0 });
    likeModel.deleteMany = jest.fn().mockResolvedValue({ deletedCount: 0 });
    eventModel.findById = jest.fn();
    eventModel.findOneAndUpdate = jest.fn().mockResolvedValue(null);
    eventModel.deleteOne = jest.fn().mockResolvedValue({ deletedCount: 1 });
    playerModel.findOne = jest.fn();
    playerModel.create = jest.fn();
    playerModel.deleteMany = jest.fn().mockResolvedValue({ deletedCount: 0 });
    // Both exits cascade to the departing member's guests.
    // Chainable by default: the real query is
    // playerModel.find(...).select(...).sort(...).lean(). A bare
    // mockResolvedValue has no `.select`, which made every status change to
    // ready_to_play log a swallowed TypeError instead of announcing.
    // Individual tests override this with their own roster.
    playerModel.find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
      then: (resolve: any) => resolve([]),
    });
    playerModel.updateMany = jest.fn().mockResolvedValue({ modifiedCount: 0 });
    memberModel.findOne = jest.fn().mockResolvedValue(null);

    const m = await Test.createTestingModule({
      providers: [
        EventsService,
        ...eventsProviders({
          eventModel,
          playerModel,
          memberModel,
          groupModel,
          teamChatModel,
          matchModel,
          likeModel,
          locations,
          notifications,
        }),
      ],
    }).compile();
    service = m.get(EventsService);
  });

  describe('assertOrganizer', () => {
    it('allows the creator of a personal event', async () => {
      eventModel.findById.mockResolvedValue(eventDoc());
      await expect(
        service.assertOrganizer(EVENT_ID, CREATOR),
      ).resolves.toBeDefined();
    });

    it('rejects a stranger on a personal event', async () => {
      eventModel.findById.mockResolvedValue(eventDoc());
      await expect(
        service.assertOrganizer(EVENT_ID, STRANGER),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('allows an approved group owner/admin who did not create it', async () => {
      eventModel.findById.mockResolvedValue(
        eventDoc({ groupId: new Types.ObjectId(GROUP_ID) }),
      );
      memberModel.findOne.mockResolvedValue({ role: 'admin' });

      await expect(
        service.assertOrganizer(EVENT_ID, STRANGER),
      ).resolves.toBeDefined();
      // must require approved owner/admin, not merely membership
      const q = memberModel.findOne.mock.calls[0][0];
      expect(q.status).toBe('approved');
      expect(q.role).toEqual({ $in: ['owner', 'admin'] });
    });

    it('still allows the creator of a group event who lost their role', async () => {
      eventModel.findById.mockResolvedValue(
        eventDoc({ groupId: new Types.ObjectId(GROUP_ID) }),
      );
      memberModel.findOne.mockResolvedValue(null);
      await expect(
        service.assertOrganizer(EVENT_ID, CREATOR),
      ).resolves.toBeDefined();
    });

    it('rejects a non-member stranger on a group event', async () => {
      eventModel.findById.mockResolvedValue(
        eventDoc({ groupId: new Types.ObjectId(GROUP_ID) }),
      );
      memberModel.findOne.mockResolvedValue(null);
      await expect(
        service.assertOrganizer(EVENT_ID, STRANGER),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('404s an unknown event', async () => {
      eventModel.findById.mockResolvedValue(null);
      await expect(
        service.assertOrganizer(EVENT_ID, CREATOR),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('setStatus', () => {
    it('advances through a legal transition and persists', async () => {
      const doc = eventDoc({ status: 'join' });
      eventModel.findById.mockResolvedValue(doc);

      await service.setStatus(EVENT_ID, CREATOR, 'preparation');

      expect(doc.status).toBe('preparation');
      expect(doc.save).toHaveBeenCalled();
    });

    it('409s an illegal transition and leaves the event untouched', async () => {
      const doc = eventDoc({ status: 'join' });
      eventModel.findById.mockResolvedValue(doc);

      await expect(
        service.setStatus(EVENT_ID, CREATOR, 'playing'),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(doc.status).toBe('join');
      expect(doc.save).not.toHaveBeenCalled();
    });

    it('409s any move out of done', async () => {
      for (const to of EVENT_STATUSES) {
        // 'cancelled' is refused even earlier — as a 400 redirecting to the
        // cancel endpoint, tested below — so it never reaches the table.
        if (to === 'cancelled') continue;
        const doc = eventDoc({ status: 'done' });
        eventModel.findById.mockResolvedValue(doc);
        await expect(
          service.setStatus(EVENT_ID, CREATOR, to),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(doc.save).not.toHaveBeenCalled();
      }
    });

    it('400s status=cancelled, pointing at the cancel endpoint', async () => {
      // The transition IS legal from join, but this body carries no reason —
      // cancellation must go through POST /events/:id/cancel.
      const doc = eventDoc({ status: 'join' });
      eventModel.findById.mockResolvedValue(doc);

      await expect(
        service.setStatus(EVENT_ID, CREATOR, 'cancelled'),
      ).rejects.toThrow(/POST \/events\/:id\/cancel/);
      expect(doc.save).not.toHaveBeenCalled();
    });
  });

  describe('cancel — POST /events/:id/cancel', () => {
    const REASON = 'Pitch flooded — venue closed for the day';

    it.each(['join', 'preparation', 'ready_to_play', 'playing'])(
      'cancels from %s, recording reason/at/by',
      async (status) => {
        const doc = eventDoc({ status });
        eventModel.findById.mockResolvedValue(doc);

        await service.cancel(EVENT_ID, CREATOR, { reason: REASON });

        expect(doc.status).toBe('cancelled');
        expect(doc.cancelReason).toBe(REASON);
        expect(doc.cancelledAt).toBeInstanceOf(Date);
        expect(doc.cancelledBy.toString()).toBe(CREATOR);
        expect(doc.save).toHaveBeenCalled();
      },
    );

    it.each(['after_match', 'done'])(
      'refuses to cancel a played match (%s)',
      async (status) => {
        const doc = eventDoc({ status });
        eventModel.findById.mockResolvedValue(doc);

        await expect(
          service.cancel(EVENT_ID, CREATOR, { reason: REASON }),
        ).rejects.toThrow(/can no longer be cancelled/);
        expect(doc.save).not.toHaveBeenCalled();
      },
    );

    it('rejects cancelling twice, saying so', async () => {
      const doc = eventDoc({ status: 'cancelled' });
      eventModel.findById.mockResolvedValue(doc);

      await expect(
        service.cancel(EVENT_ID, CREATOR, { reason: REASON }),
      ).rejects.toThrow(/already cancelled/);
    });

    it('is organizer-gated, like every lifecycle move', async () => {
      eventModel.findById.mockResolvedValue(eventDoc());

      await expect(
        service.cancel(EVENT_ID, STRANGER, { reason: REASON }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('respects the sport-aware table — a badminton join event cancels too', async () => {
      const doc = eventDoc({ sportType: 'badminton', status: 'join' });
      eventModel.findById.mockResolvedValue(doc);

      await service.cancel(EVENT_ID, CREATOR, { reason: REASON });

      expect(doc.status).toBe('cancelled');
    });

    it('archives the team chats, same closure as done', async () => {
      eventModel.findById.mockResolvedValue(eventDoc({ status: 'playing' }));

      await service.cancel(EVENT_ID, CREATOR, { reason: REASON });

      expect(teamChatModel.updateMany).toHaveBeenCalledWith(
        { eventId: EVENT_ID },
        { $set: { archived: true } },
      );
    });

    it('notifies the joined roster with the reason as the body', async () => {
      const doc = eventDoc({ title: 'Friday Night Football' });
      eventModel.findById.mockResolvedValue(doc);
      playerModel.find = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        lean: jest
          .fn()
          .mockResolvedValue([{ userId: new Types.ObjectId(STRANGER) }]),
      });

      await service.cancel(EVENT_ID, CREATOR, { reason: REASON });

      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        [STRANGER],
        expect.objectContaining({
          title: 'Friday Night Football is cancelled',
          body: REASON,
          refId: EVENT_ID,
        }),
      );
    });

    it('a failed notification does not fail the cancellation', async () => {
      // The event IS cancelled; reporting that as an error would be a lie.
      const doc = eventDoc();
      eventModel.findById.mockResolvedValue(doc);
      notifications.notifyUsers.mockRejectedValue(new Error('FCM down'));

      await expect(
        service.cancel(EVENT_ID, CREATOR, { reason: REASON }),
      ).resolves.toBeDefined();
      expect(doc.status).toBe('cancelled');
    });

    it('records the status it was cancelled from, for restore', async () => {
      const doc = eventDoc({ status: 'playing' });
      eventModel.findById.mockResolvedValue(doc);

      await service.cancel(EVENT_ID, CREATOR, { reason: REASON });

      expect(doc.statusBeforeCancel).toBe('playing');
    });
  });

  describe('restore — POST /events/:id/restore', () => {
    /** A cancelled doc as cancel() leaves it. */
    const cancelledDoc = (over: Record<string, unknown> = {}) =>
      eventDoc({
        status: 'cancelled',
        statusBeforeCancel: 'ready_to_play',
        cancelReason: 'wrong click',
        cancelledAt: new Date(),
        cancelledBy: new Types.ObjectId(CREATOR),
        ...over,
      });

    beforeEach(() => {
      // The weekly plan re-check: no other event holds the freed slot.
      eventModel.countDocuments = jest.fn().mockResolvedValue(0);
    });

    it('puts the event back where it was and clears the cancellation record', async () => {
      const doc = cancelledDoc();
      eventModel.findById.mockResolvedValue(doc);

      await service.restore(EVENT_ID, CREATOR);

      expect(doc.status).toBe('ready_to_play');
      expect(doc.statusBeforeCancel).toBeNull();
      expect(doc.cancelReason).toBeNull();
      expect(doc.cancelledAt).toBeNull();
      expect(doc.cancelledBy).toBeNull();
      expect(doc.save).toHaveBeenCalled();
    });

    it('falls back to join when no prior status was recorded', async () => {
      // Rows cancelled before statusBeforeCancel existed.
      const doc = cancelledDoc({ statusBeforeCancel: null });
      eventModel.findById.mockResolvedValue(doc);

      await service.restore(EVENT_ID, CREATOR);

      expect(doc.status).toBe('join');
    });

    it('rejects restoring an event that is not cancelled', async () => {
      eventModel.findById.mockResolvedValue(eventDoc({ status: 'join' }));

      await expect(service.restore(EVENT_ID, CREATOR)).rejects.toThrow(
        /Only a cancelled event/,
      );
    });

    it('is organizer-gated', async () => {
      eventModel.findById.mockResolvedValue(cancelledDoc());

      await expect(service.restore(EVENT_ID, STRANGER)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('refuses when another event has taken the freed weekly slot', async () => {
      // Cancelling freed the slot; the creator filled the whole weekly
      // allowance (10 on the default plan) with other events.
      const doc = cancelledDoc();
      eventModel.findById.mockResolvedValue(doc);
      eventModel.countDocuments.mockResolvedValue(10);

      await expect(service.restore(EVENT_ID, CREATOR)).rejects.toThrow(
        /freed slot/,
      );
      expect(doc.save).not.toHaveBeenCalled();
    });

    it('restores a challenge event even when the weekly cap is full', async () => {
      const doc = cancelledDoc();
      doc.type = 'challenge';
      eventModel.findById.mockResolvedValue(doc);
      eventModel.countDocuments.mockResolvedValue(10);

      await service.restore(EVENT_ID, CREATOR);

      expect(eventModel.countDocuments).not.toHaveBeenCalled();
      expect(doc.save).toHaveBeenCalled();
    });

    it('counts the week against the CREATOR, excluding cancelled rows', async () => {
      const doc = cancelledDoc();
      eventModel.findById.mockResolvedValue(doc);

      await service.restore(EVENT_ID, CREATOR);

      const filter = eventModel.countDocuments.mock.calls[0][0];
      expect(String(filter.createdBy)).toBe(CREATOR);
      // This event itself is still cancelled while counting, so the
      // exclusion keeps it from occupying the very slot it is reclaiming.
      expect(filter.status).toEqual({ $ne: 'cancelled' });
      expect(filter.date.$gte).toBeInstanceOf(Date);
      expect(filter.date.$lt).toBeInstanceOf(Date);
    });

    it('reopens the team chats', async () => {
      eventModel.findById.mockResolvedValue(cancelledDoc());

      await service.restore(EVENT_ID, CREATOR);

      expect(teamChatModel.updateMany).toHaveBeenCalledWith(
        { eventId: EVENT_ID },
        { $set: { archived: false } },
      );
    });

    it('tells the roster the event is back on', async () => {
      const doc = cancelledDoc({ title: 'Friday Night Football' });
      eventModel.findById.mockResolvedValue(doc);
      playerModel.find = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        lean: jest
          .fn()
          .mockResolvedValue([{ userId: new Types.ObjectId(STRANGER) }]),
      });

      await service.restore(EVENT_ID, CREATOR);

      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        [STRANGER],
        expect.objectContaining({
          title: 'Friday Night Football is back on',
          refId: EVENT_ID,
        }),
      );
    });
  });

  describe('setStatus — input and permission guards', () => {
    it('400s an unknown status value', async () => {
      const doc = eventDoc({ status: 'join' });
      eventModel.findById.mockResolvedValue(doc);
      await expect(
        service.setStatus(EVENT_ID, CREATOR, 'open'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('403s a non-organizer before consulting the table', async () => {
      const doc = eventDoc({ status: 'join' });
      eventModel.findById.mockResolvedValue(doc);
      await expect(
        service.setStatus(EVENT_ID, STRANGER, 'preparation'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(doc.save).not.toHaveBeenCalled();
    });

    it('walks the whole happy path end to end', async () => {
      const path = [
        ['join', 'preparation'],
        // Kick-off routes through ready_to_play; preparation -> playing is
        // no longer a legal move.
        ['preparation', 'ready_to_play'],
        ['ready_to_play', 'playing'],
        ['playing', 'after_match'],
        ['after_match', 'done'],
      ] as const;

      for (const [from, to] of path) {
        const doc = eventDoc({ status: from });
        eventModel.findById.mockResolvedValue(doc);
        await service.setStatus(EVENT_ID, CREATOR, to);
        expect(doc.status).toBe(to);
      }
    });
  });

  describe('join / leave gating', () => {
    /** join() now gates on event.type first — findById().select().lean(). */
    const normalEventGate = () =>
      eventModel.findById.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue({ type: 'normal' }),
      });

    it('joins only while the atomic guard matches status join', async () => {
      normalEventGate();
      playerModel.findOne.mockResolvedValue(null);
      eventModel.findOneAndUpdate.mockResolvedValue({
        joinedCount: 1,
        maxPlayers: 12,
      });
      playerModel.create.mockResolvedValue({});

      await service.join(EVENT_ID, STRANGER);

      const filter = eventModel.findOneAndUpdate.mock.calls[0][0];
      expect(filter.status).toBe('join');
      expect(filter.$expr).toEqual({ $lt: ['$joinedCount', '$maxPlayers'] });
    });

    it('never flips status to full at capacity', async () => {
      normalEventGate();
      playerModel.findOne.mockResolvedValue(null);
      eventModel.findOneAndUpdate.mockResolvedValue({
        joinedCount: 12,
        maxPlayers: 12,
      });
      playerModel.create.mockResolvedValue({});
      eventModel.findByIdAndUpdate = jest.fn();

      await service.join(EVENT_ID, STRANGER);

      // capacity is derived now — no second write setting status
      expect(eventModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('reports "not open" vs "full" correctly when the guard misses', async () => {
      playerModel.findOne.mockResolvedValue(null);
      eventModel.findOneAndUpdate.mockResolvedValue(null);

      // One mock serves both reads: the type gate (select().lean()) and the
      // "why did the guard miss" fallback (bare lean()).
      eventModel.findById.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: () => Promise.resolve({ type: 'normal', status: 'preparation' }),
      });
      await expect(service.join(EVENT_ID, STRANGER)).rejects.toThrow(
        /not open for joining/,
      );

      eventModel.findById.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: () => Promise.resolve({ type: 'normal', status: 'join' }),
      });
      await expect(service.join(EVENT_ID, STRANGER)).rejects.toThrow(/full/);
    });

    it.each(EVENT_STATUSES.filter((s) => s !== 'join'))(
      'refuses to leave in %s',
      async (status) => {
        eventModel.findById.mockReturnValue({
          lean: () => Promise.resolve({ status }),
        });

        await expect(service.leave(EVENT_ID, STRANGER)).rejects.toBeInstanceOf(
          BadRequestException,
        );
        // The lookup happens (a WAITLISTED row may always leave), but a
        // roster row is never touched when the gate rejects.
        expect(playerModel.findOne).toHaveBeenCalledWith(
          expect.objectContaining({
            status: { $in: ['joined', 'waitlisted'] },
          }),
        );
      },
    );

    it('leaves in join and decrements without going negative', async () => {
      eventModel.findById.mockReturnValue({
        lean: () => Promise.resolve({ status: 'join' }),
      });
      playerModel.findOne.mockResolvedValue({
        status: 'joined',
        save: jest.fn().mockResolvedValue({}),
      });

      await service.leave(EVENT_ID, STRANGER);

      const [filter, update] = eventModel.findOneAndUpdate.mock.calls[0];
      expect(filter.status).toBe('join');
      expect(filter.joinedCount).toEqual({ $gt: 0 });
      expect(update).toEqual({ $inc: { joinedCount: -1 } });
    });
  });

  describe('removePlayer — organizer removes someone else', () => {
    const TARGET = '507f191e810c19729de860ff';

    /** An organizer-owned event sitting in `join`. */
    const joinableEvent = () =>
      eventModel.findById.mockResolvedValue(eventDoc({ status: 'join' }));

    const rosterRow = () => {
      const row = { status: 'joined', save: jest.fn().mockResolvedValue({}) };
      playerModel.findOne.mockResolvedValue(row);
      return row;
    };

    it('cancels the target row and decrements the count', async () => {
      joinableEvent();
      const row = rosterRow();

      await service.removePlayer(EVENT_ID, CREATOR, TARGET);

      // Cancelled, not deleted — same as self-leave, so the row can be
      // reactivated if they rejoin.
      expect(row.status).toBe('cancelled');
      expect(row.save).toHaveBeenCalled();

      const [filter, update] = eventModel.findOneAndUpdate.mock.calls[0];
      expect(filter.joinedCount).toEqual({ $gt: 0 });
      expect(update).toEqual({ $inc: { joinedCount: -1 } });
    });

    it('looks the target up by the TARGET id, not the caller', async () => {
      // The bug this guards: passing requesterId through and removing the
      // organizer instead of the player they clicked.
      joinableEvent();
      rosterRow();

      await service.removePlayer(EVENT_ID, CREATOR, TARGET);

      const q = playerModel.findOne.mock.calls[0][0];
      expect(q.userId.toString()).toBe(TARGET);
      expect(q.userId.toString()).not.toBe(CREATOR);
      expect(q.status).toBe('joined');
    });

    it('403s a non-organizer before touching the roster', async () => {
      eventModel.findById.mockResolvedValue(eventDoc({ status: 'join' }));

      await expect(
        service.removePlayer(EVENT_ID, STRANGER, TARGET),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(playerModel.findOne).not.toHaveBeenCalled();
    });

    it('404s when the target never joined', async () => {
      joinableEvent();
      playerModel.findOne.mockResolvedValue(null);

      await expect(
        service.removePlayer(EVENT_ID, CREATOR, TARGET),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(eventModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each(['preparation', 'ready_to_play', 'playing', 'after_match', 'done'])(
      'refuses removal once the event is %s',
      async (status) => {
        // Same gate as self-leave: past `join`, teams and fixtures reference
        // the roster, so a removal here would leave them inconsistent. The
        // organizer can reopen registration (preparation -> join) first.
        eventModel.findById.mockResolvedValue(eventDoc({ status }));

        await expect(
          service.removePlayer(EVENT_ID, CREATOR, TARGET),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(playerModel.findOne).not.toHaveBeenCalled();
      },
    );

    it('404s an unknown event', async () => {
      eventModel.findById.mockResolvedValue(null);
      await expect(
        service.removePlayer(EVENT_ID, CREATOR, TARGET),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('notifications', () => {
    const M1 = '507f191e810c19729de860f1';
    const M2 = '507f191e810c19729de860f2';

    beforeEach(() => {
      notifications.notifyUsers = jest
        .fn()
        .mockResolvedValue({ notified: 0, pushed: 0 });
      // The roster lookup must survive the REAL chain used by the service
      // (.select().sort().lean()). A double missing `.select` makes the
      // announce path throw inside its own try/catch, so a test asserting
      // "does not fire" or "still advances" would pass without the
      // notification code ever being reached.
      playerModel.find = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([{ userId: new Types.ObjectId(M1) }]),
      });
    });

    describe('on ready_to_play', () => {
      const advance = () => {
        const doc = eventDoc({ status: 'preparation', title: 'Friday five' });
        eventModel.findById.mockResolvedValue(doc);
        return service.setStatus(EVENT_ID, CREATOR, 'ready_to_play');
      };

      it('notifies the joined roster', async () => {
        playerModel.find = jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          sort: jest.fn().mockReturnThis(),
          lean: jest
            .fn()
            .mockResolvedValue([
              { userId: new Types.ObjectId(M1) },
              { userId: new Types.ObjectId(M2) },
            ]),
        });

        await advance();

        const [recipients, payload] = notifications.notifyUsers.mock.calls[0];
        expect(recipients.map(String).sort()).toEqual([M1, M2].sort());
        expect(payload.type).toBe('event');
        expect(payload.refId).toBe(String(EVENT_ID));
      });

      it.each([
        ['join', 'preparation', 'Registration closed'],
        ['preparation', 'join', 'Registration reopened'],
        ['ready_to_play', 'preparation', 'Teams are being changed'],
        ['ready_to_play', 'playing', 'Kick-off'],
        ['playing', 'after_match', 'Match finished'],
        ['after_match', 'done', 'Friday five is complete'],
      ])('announces %s -> %s as "%s"', async (from, to, title) => {
        eventModel.findById.mockResolvedValue(
          eventDoc({ status: from, title: 'Friday five' }),
        );

        await service.setStatus(EVENT_ID, CREATOR, to);

        const [recipients, payload] = notifications.notifyUsers.mock.calls[0];
        expect(recipients).toEqual([M1]);
        expect(payload.title).toBe(title);
        expect(payload.type).toBe('event');
        expect(payload.refId).toBe(String(EVENT_ID));
      });

      it('does not notify the organizer who made the move', async () => {
        playerModel.find = jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          sort: jest.fn().mockReturnThis(),
          lean: jest
            .fn()
            .mockResolvedValue([
              { userId: new Types.ObjectId(CREATOR) },
              { userId: new Types.ObjectId(M1) },
            ]),
        });

        await advance();

        const [recipients] = notifications.notifyUsers.mock.calls[0];
        expect(recipients).toEqual([M1]);
      });

      it('still advances the status when notifying throws', async () => {
        // The transition is the transaction; the notification is a side effect.
        notifications.notifyUsers.mockRejectedValue(new Error('down'));
        const doc = eventDoc({ status: 'preparation' });
        eventModel.findById.mockResolvedValue(doc);

        await expect(
          service.setStatus(EVENT_ID, CREATOR, 'ready_to_play'),
        ).resolves.toBeDefined();
        expect(doc.status).toBe('ready_to_play');
        // Guards the test itself: without this the roster query could fail
        // first and the rejection under test would never be triggered.
        expect(notifications.notifyUsers).toHaveBeenCalled();
      });
    });
  });

  describe('listByGroup', () => {
    const lean = (rows: any[]) => ({
      sort: () => ({ lean: () => Promise.resolve(rows) }),
    });

    beforeEach(() => {
      groupModel.findById = jest.fn().mockReturnValue({
        select: () => ({ lean: () => Promise.resolve({ _id: GROUP_ID }) }),
      });
      eventModel.find = jest.fn().mockReturnValue(lean([]));
    });

    it('shows an approved member every event, public or private', async () => {
      memberModel.findOne.mockResolvedValue({ role: 'member' });

      await service.listByGroup(GROUP_ID, STRANGER);

      const filter = eventModel.find.mock.calls[0][0];
      expect(filter.$or[0].groupId.toString()).toBe(GROUP_ID);
      // no isPublic constraint for members
      expect(filter).not.toHaveProperty('isPublic');
    });

    it('includes challenge events where the group is the opponent, only once accepted', async () => {
      memberModel.findOne.mockResolvedValue({ role: 'member' });

      await service.listByGroup(GROUP_ID, STRANGER);

      const opponentBranch = eventModel.find.mock.calls[0][0].$or[1];
      expect(opponentBranch.type).toBe('challenge');
      expect(opponentBranch.opponentGroupId.toString()).toBe(GROUP_ID);
      expect(opponentBranch.proposedStatus).toBe('accepted');
    });

    it('restricts a non-member to public events only', async () => {
      memberModel.findOne.mockResolvedValue(null);

      await service.listByGroup(GROUP_ID, STRANGER);

      expect(eventModel.find.mock.calls[0][0].isPublic).toBe(true);
    });

    it('also shows a non-member the events they are invited to or joined', async () => {
      memberModel.findOne.mockResolvedValue(null);
      const EVENT = new Types.ObjectId();
      playerModel.find = jest.fn().mockReturnValue({
        select: () => ({ lean: () => Promise.resolve([{ eventId: EVENT }]) }),
      });

      await service.listByGroup(GROUP_ID, STRANGER);

      expect(playerModel.find.mock.calls[0][0].status).toEqual({
        $in: ['joined', 'invited'],
      });
      const filter = eventModel.find.mock.calls[0][0];
      expect(filter).not.toHaveProperty('isPublic');
      expect(filter.$or[0].groupId.toString()).toBe(GROUP_ID);
      expect(filter.$and[0].$or).toEqual([
        { _id: { $in: [EVENT] } },
        { isPublic: true },
      ]);
    });

    it('requires the membership to be approved, not merely pending', async () => {
      memberModel.findOne.mockResolvedValue(null);
      await service.listByGroup(GROUP_ID, STRANGER);
      expect(memberModel.findOne.mock.calls[0][0].status).toBe('approved');
    });

    describe('when the GROUP itself is private', () => {
      const privateGroup = () => {
        groupModel.findById = jest.fn().mockReturnValue({
          select: () => ({
            lean: () => Promise.resolve({ _id: GROUP_ID, isPrivate: true }),
          }),
        });
      };

      it('403s a non-member instead of showing public events', async () => {
        // A private group hides its whole schedule. It is discoverable by
        // search, so seeing it exists must not also reveal when it plays.
        privateGroup();
        memberModel.findOne.mockResolvedValue(null);

        await expect(
          service.listByGroup(GROUP_ID, STRANGER),
        ).rejects.toBeInstanceOf(ForbiddenException);
        // The gate must refuse before querying events at all.
        expect(eventModel.find).not.toHaveBeenCalled();
      });

      it('lets an invited non-member through, showing only their events', async () => {
        privateGroup();
        memberModel.findOne.mockResolvedValue(null);
        const EVENT = new Types.ObjectId();
        playerModel.find = jest.fn().mockReturnValue({
          select: () => ({ lean: () => Promise.resolve([{ eventId: EVENT }]) }),
        });

        await service.listByGroup(GROUP_ID, STRANGER);

        const filter = eventModel.find.mock.calls[0][0];
        expect(filter.$and[0].$or).toEqual([{ _id: { $in: [EVENT] } }]);
      });

      it('shows an approved member every event', async () => {
        privateGroup();
        memberModel.findOne.mockResolvedValue({ role: 'member' });

        await service.listByGroup(GROUP_ID, STRANGER);

        expect(eventModel.find.mock.calls[0][0]).not.toHaveProperty('isPublic');
      });

      it('still 404s an unknown group rather than 403', async () => {
        // Existence is not the secret here — a missing group is missing.
        groupModel.findById = jest.fn().mockReturnValue({
          select: () => ({ lean: () => Promise.resolve(null) }),
        });
        await expect(
          service.listByGroup(GROUP_ID, STRANGER),
        ).rejects.toBeInstanceOf(NotFoundException);
      });
    });

    it('optionally narrows to one lifecycle status', async () => {
      memberModel.findOne.mockResolvedValue({ role: 'member' });
      await service.listByGroup(GROUP_ID, STRANGER, 'join');
      expect(eventModel.find.mock.calls[0][0].status).toBe('join');
    });

    it('400s an unknown status rather than returning everything', async () => {
      memberModel.findOne.mockResolvedValue({ role: 'member' });
      await expect(
        service.listByGroup(GROUP_ID, STRANGER, 'open'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(eventModel.find).not.toHaveBeenCalled();
    });

    it('404s an unknown group instead of returning an empty list', async () => {
      groupModel.findById.mockReturnValue({
        select: () => ({ lean: () => Promise.resolve(null) }),
      });
      await expect(
        service.listByGroup(GROUP_ID, STRANGER),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('400s a malformed group id', async () => {
      await expect(
        service.listByGroup('not-an-id', STRANGER),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('attaches derived isFull to each row', async () => {
      memberModel.findOne.mockResolvedValue({ role: 'member' });
      eventModel.find.mockReturnValue(
        lean([
          { _id: 'a', joinedCount: 12, maxPlayers: 12 },
          { _id: 'b', joinedCount: 3, maxPlayers: 12 },
        ]),
      );

      const rows: any[] = await service.listByGroup(GROUP_ID, STRANGER);
      expect(rows[0].isFull).toBe(true);
      expect(rows[1].isFull).toBe(false);
    });

    it('sorts soonest first', async () => {
      memberModel.findOne.mockResolvedValue({ role: 'member' });
      const sort = jest
        .fn()
        .mockReturnValue({ lean: () => Promise.resolve([]) });
      eventModel.find.mockReturnValue({ sort });
      await service.listByGroup(GROUP_ID, STRANGER);
      expect(sort).toHaveBeenCalledWith({ date: 1 });
    });
  });

  describe('update / remove gating', () => {
    it('rejects editing a done event', async () => {
      eventModel.findById.mockResolvedValue(eventDoc({ status: 'done' }));
      await expect(
        service.update(EVENT_ID, CREATOR, { title: 'new' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects deleting a done event, keeping it as history', async () => {
      eventModel.findById.mockResolvedValue(eventDoc({ status: 'done' }));
      await expect(service.remove(EVENT_ID, CREATOR)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(eventModel.deleteOne).not.toHaveBeenCalled();
    });

    it.each(['join', 'preparation', 'playing', 'after_match'])(
      'allows edit in %s',
      async (status) => {
        const doc = eventDoc({ status });
        eventModel.findById.mockResolvedValue(doc);
        await service.update(EVENT_ID, CREATOR, { title: 'renamed' });
        expect(doc.title).toBe('renamed');
        expect(doc.save).toHaveBeenCalled();
      },
    );

    it('uses assertCanEdit when re-attaching a location', async () => {
      eventModel.findById.mockResolvedValue(eventDoc());
      const loc = '507f1f77bcf86cd799439099';
      await service.update(EVENT_ID, CREATOR, { locationId: loc });
      expect(locations.assertCanEdit).toHaveBeenCalledWith(loc, CREATOR);
      expect(locations.assertOwnedBy).not.toHaveBeenCalled();
    });

    it('does not let a PATCH smuggle in a status change', async () => {
      const doc = eventDoc({ status: 'join' });
      eventModel.findById.mockResolvedValue(doc);
      await service.update(EVENT_ID, CREATOR, {
        status: 'done',
        title: 'ok',
      } as any);
      // status is not an UpdateEventDto field; the lifecycle only moves
      // through setStatus
      expect(doc.status).toBe('join');
    });

    it('removes the event and everything referencing it', async () => {
      eventModel.findById.mockResolvedValue(eventDoc({ status: 'join' }));
      await service.remove(EVENT_ID, CREATOR);

      // Fixtures, chats and likes live in their own collections now, so each
      // must be cleaned up or the delete leaves orphaned rows behind.
      expect(playerModel.deleteMany).toHaveBeenCalled();
      expect(matchModel.deleteMany).toHaveBeenCalled();
      expect(teamChatModel.deleteMany).toHaveBeenCalled();
      expect(likeModel.deleteMany).toHaveBeenCalled();
      expect(eventModel.deleteOne).toHaveBeenCalled();
    });

    it('leaves referencing rows alone when the delete is refused', async () => {
      eventModel.findById.mockResolvedValue(eventDoc({ status: 'done' }));
      await expect(service.remove(EVENT_ID, CREATOR)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(matchModel.deleteMany).not.toHaveBeenCalled();
    });

    it('403s a stranger deleting an event', async () => {
      eventModel.findById.mockResolvedValue(eventDoc({ status: 'join' }));
      await expect(service.remove(EVENT_ID, STRANGER)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(eventModel.deleteOne).not.toHaveBeenCalled();
    });
  });
});
