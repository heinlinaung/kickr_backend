import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { EventsService } from './events.service';
import { eventsProviders } from './events.test-providers';

const EVENT_ID = '507f1f77bcf86cd799439011';
const ALICE = '507f191e810c19729de860ea';
const BOB = '507f191e810c19729de860eb';

/** `findById(...)` that answers both `.lean()` and `.select().lean()`. */
const byId = (doc: Record<string, unknown> | null) => ({
  select: jest.fn().mockReturnThis(),
  lean: jest.fn().mockResolvedValue(doc),
});

describe('EventsService — player limit + waitlist', () => {
  let service: EventsService;
  let eventModel: any;
  let playerModel: any;
  let notifications: any;

  beforeEach(async () => {
    eventModel = {
      findById: jest.fn(),
      findOneAndUpdate: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    playerModel = {
      findOne: jest.fn().mockResolvedValue(null),
      findOneAndUpdate: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
      countDocuments: jest.fn().mockResolvedValue(0),
      updateMany: jest.fn().mockResolvedValue({}),
      find: jest.fn().mockResolvedValue([]),
    };
    notifications = { create: jest.fn(), notifyUsers: jest.fn() };

    const m = await Test.createTestingModule({
      providers: [
        EventsService,
        ...eventsProviders({ eventModel, playerModel, notifications }),
      ],
    }).compile();
    service = m.get(EventsService);
  });

  describe('join', () => {
    it('joins normally while there is room', async () => {
      eventModel.findById.mockReturnValue(byId({ type: 'normal' }));
      eventModel.findOneAndUpdate.mockResolvedValueOnce({ joinedCount: 5 });

      const res = await service.join(EVENT_ID, ALICE);

      expect(res).toEqual({ message: 'Joined event successfully' });
      expect(playerModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'joined' }),
      );
    });

    it('puts the caller on the waitlist when the event is full', async () => {
      eventModel.findById.mockReturnValue(
        byId({ type: 'normal', status: 'join', maxPlayers: 20 }),
      );
      // capacity guard fails; promotion finds no free seat either
      eventModel.findOneAndUpdate.mockResolvedValue(null);
      // waitlistPosition: my row, then 2 people ahead
      playerModel.findOne
        .mockResolvedValueOnce(null) // existing-row check in join
        .mockReturnValueOnce({
          select: jest.fn().mockReturnThis(),
          lean: jest.fn().mockResolvedValue({
            _id: new Types.ObjectId(),
            waitlistedAt: new Date(),
          }),
        });
      playerModel.countDocuments.mockResolvedValue(2);

      const res = await service.join(EVENT_ID, ALICE);

      expect(playerModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'waitlisted',
          waitlistedAt: expect.any(Date),
        }),
      );
      expect(res).toEqual(
        expect.objectContaining({ waitlisted: true, waitlistPosition: 3 }),
      );
    });

    it('reactivates a cancelled row as waitlisted', async () => {
      const row: any = {
        status: 'cancelled',
        checkInTime: new Date(),
        save: jest.fn(),
      };
      eventModel.findById.mockReturnValue(
        byId({ type: 'normal', status: 'join', maxPlayers: 20 }),
      );
      playerModel.findOne.mockResolvedValueOnce(row).mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(null),
      });

      await service.join(EVENT_ID, ALICE);

      expect(row.status).toBe('waitlisted');
      // a stale arrival from before they left does not carry over
      expect(row.checkInTime).toBeNull();
      expect(row.waitlistedAt).toBeInstanceOf(Date);
      expect(row.save).toHaveBeenCalled();
      expect(playerModel.create).not.toHaveBeenCalled();
    });

    it('clears a stale check-in when a cancelled row rejoins', async () => {
      const old: any = {
        status: 'cancelled',
        checkInTime: new Date(),
        checkedInBy: new Types.ObjectId(ALICE),
        save: jest.fn(),
      };
      eventModel.findById.mockReturnValue(byId({ type: 'normal' }));
      eventModel.findOneAndUpdate.mockResolvedValueOnce({ joinedCount: 5 });
      playerModel.findOne.mockResolvedValueOnce(old);

      await service.join(EVENT_ID, ALICE);

      expect(old.status).toBe('joined');
      expect(old.checkInTime).toBeNull();
      expect(old.checkedInBy).toBeNull();
    });

    it('refuses a second waitlist entry', async () => {
      eventModel.findById.mockReturnValue(byId({ type: 'normal' }));
      playerModel.findOne.mockResolvedValueOnce({ status: 'waitlisted' });

      await expect(service.join(EVENT_ID, ALICE)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('does not waitlist when registration is closed', async () => {
      eventModel.findById.mockReturnValue(
        byId({ type: 'normal', status: 'preparation', maxPlayers: 20 }),
      );

      await expect(service.join(EVENT_ID, ALICE)).rejects.toThrow(
        /not open for joining/,
      );
      expect(playerModel.create).not.toHaveBeenCalled();
    });

    it('joins straight away if a seat freed while being queued', async () => {
      eventModel.findById.mockReturnValue(
        byId({ type: 'normal', status: 'join', maxPlayers: 20 }),
      );
      eventModel.findOneAndUpdate
        .mockResolvedValueOnce(null) // join's guard: full
        .mockResolvedValueOnce({ title: 'Friday 5s' }) // promotion claims a seat
        .mockResolvedValue(null);
      playerModel.findOneAndUpdate.mockResolvedValueOnce({
        userId: new Types.ObjectId(ALICE),
      });

      const res = await service.join(EVENT_ID, ALICE);

      expect(res).toEqual(expect.objectContaining({ waitlisted: false }));
    });
  });

  describe('leave', () => {
    it('lets a waitlisted user leave the queue, even outside `join`', async () => {
      const row: any = { status: 'waitlisted', save: jest.fn() };
      eventModel.findById.mockReturnValue(
        byId({ type: 'normal', status: 'preparation' }),
      );
      playerModel.findOne.mockResolvedValue(row);

      const res = await service.leave(EVENT_ID, ALICE);

      expect(res.message).toBe('Left the waitlist');
      expect(row.status).toBe('cancelled');
      // no spot was held, so the count is untouched
      expect(eventModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('promotes the head of the waitlist and notifies them', async () => {
      const row: any = { status: 'joined', save: jest.fn() };
      eventModel.findById.mockReturnValue(
        byId({ type: 'normal', status: 'join' }),
      );
      playerModel.findOne.mockResolvedValue(row);
      eventModel.findOneAndUpdate
        .mockResolvedValueOnce({}) // the leaver's decrement
        .mockResolvedValueOnce({ title: 'Friday 5s' }) // seat claim
        .mockResolvedValue(null); // event full again
      playerModel.findOneAndUpdate.mockResolvedValueOnce({
        userId: new Types.ObjectId(BOB),
      });

      await service.leave(EVENT_ID, ALICE);

      // FIFO pop of the oldest waitlisted row
      const [filter, update, opts] = playerModel.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual(expect.objectContaining({ status: 'waitlisted' }));
      expect(update.$set.status).toBe('joined');
      expect(opts.sort).toEqual({ waitlistedAt: 1, _id: 1 });

      // the seat claim uses the same atomic capacity guard as join
      const [claim] = eventModel.findOneAndUpdate.mock.calls[1];
      expect(claim.$expr).toEqual({ $lt: ['$joinedCount', '$maxPlayers'] });
      expect(claim.status).toBe('join');

      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        [BOB],
        expect.objectContaining({ type: 'event', refId: EVENT_ID }),
      );
    });

    it('hands the seat back when nobody is waiting', async () => {
      eventModel.findById.mockReturnValue(
        byId({ type: 'normal', status: 'join' }),
      );
      playerModel.findOne.mockResolvedValue({
        status: 'joined',
        save: jest.fn(),
      });
      eventModel.findOneAndUpdate
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ title: 'x' });
      playerModel.findOneAndUpdate.mockResolvedValue(null);

      await service.leave(EVENT_ID, ALICE);

      expect(eventModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ joinedCount: { $gt: 0 } }),
        { $inc: { joinedCount: -1 } },
      );
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('still refuses a roster leave once registration closed', async () => {
      eventModel.findById.mockReturnValue(
        byId({ type: 'normal', status: 'preparation' }),
      );
      playerModel.findOne.mockResolvedValue({
        status: 'joined',
        save: jest.fn(),
      });

      await expect(service.leave(EVENT_ID, ALICE)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  it('a promotion failure never fails the leave', async () => {
    eventModel.findById.mockReturnValue(
      byId({ type: 'normal', status: 'join' }),
    );
    playerModel.findOne.mockResolvedValue({
      status: 'joined',
      save: jest.fn(),
    });
    eventModel.findOneAndUpdate
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('db down'));

    await expect(service.leave(EVENT_ID, ALICE)).resolves.toEqual(
      expect.objectContaining({ message: 'Left event successfully' }),
    );
  });
});
