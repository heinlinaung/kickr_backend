import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EventsService } from './events.service';
import { eventsProviders } from './events.test-providers';
import {
  chargeablePlayerFilter,
  checkInOpen,
  selfCheckInOpen,
  usesCheckIn,
} from './check-in';

const EVENT_ID = '507f1f77bcf86cd799439011';
const GROUP_ID = '507f1f77bcf86cd799439099';
const OWNER = '507f191e810c19729de860ea';
const ALICE = '507f191e810c19729de860eb';
const GUEST_ROW = '507f191e810c19729de860ec';

const lean = (doc: unknown) => ({
  select: jest.fn().mockReturnThis(),
  lean: jest.fn().mockResolvedValue(doc),
});

/** A roster row the service can mutate and save. */
function row(fields: Record<string, unknown> = {}) {
  const doc: any = {
    _id: new Types.ObjectId(),
    userId: new Types.ObjectId(ALICE),
    type: 'registered',
    checkInTime: null,
    checkedInBy: null,
    ...fields,
  };
  doc.save = jest.fn().mockResolvedValue(doc);
  doc.toObject = () => ({ ...doc });
  return doc;
}

describe('check-in rules', () => {
  const kickoff = new Date('2026-12-20T18:00:00Z');

  it('only applies when enabled and not a challenge', () => {
    expect(usesCheckIn({ checkInEnabled: true, type: 'normal' })).toBe(true);
    expect(usesCheckIn({ checkInEnabled: false })).toBe(false);
    expect(usesCheckIn({ checkInEnabled: true, type: 'challenge' })).toBe(
      false,
    );
    expect(chargeablePlayerFilter({ checkInEnabled: false })).toEqual({});
    expect(chargeablePlayerFilter({ checkInEnabled: true })).toEqual({
      checkInTime: { $ne: null },
    });
  });

  it('opens 2 hours before kick-off while in join', () => {
    const e = { checkInEnabled: true, status: 'join', date: kickoff };
    expect(checkInOpen(e, new Date('2026-12-20T15:59:00Z'))).toBe(false);
    expect(checkInOpen(e, new Date('2026-12-20T16:00:00Z'))).toBe(true);
  });

  it('organizer may fix it after the match; players may not; closed when done', () => {
    const after = { checkInEnabled: true, status: 'after_match' };
    expect(checkInOpen(after)).toBe(true);
    expect(selfCheckInOpen(after)).toBe(false);
    expect(checkInOpen({ checkInEnabled: true, status: 'done' })).toBe(false);
    expect(checkInOpen({ checkInEnabled: true, status: 'cancelled' })).toBe(
      false,
    );
  });
});

describe('EventsService — check-in', () => {
  let service: EventsService;
  let eventModel: any;
  let playerModel: any;
  let memberModel: any;

  const playing = {
    _id: new Types.ObjectId(EVENT_ID),
    type: 'normal',
    status: 'playing',
    checkInEnabled: true,
    groupId: new Types.ObjectId(GROUP_ID),
    createdBy: new Types.ObjectId(OWNER),
  };

  beforeEach(async () => {
    eventModel = { findById: jest.fn() };
    playerModel = { findOne: jest.fn().mockResolvedValue(null) };
    memberModel = { findOne: jest.fn().mockResolvedValue(null) };
    const m = await Test.createTestingModule({
      providers: [
        EventsService,
        ...eventsProviders({ eventModel, playerModel, memberModel }),
      ],
    }).compile();
    service = m.get(EventsService);
  });

  /** assertOrganizer reads the doc directly; loadCheckInEvent via select().lean(). */
  function eventIs(doc: Record<string, unknown>) {
    eventModel.findById.mockImplementation(() => {
      const q: any = Promise.resolve(doc);
      q.select = jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(doc),
      });
      return q;
    });
  }

  describe('checkInSelf', () => {
    it('stamps a joined player once', async () => {
      eventIs(playing);
      const player = row();
      playerModel.findOne.mockResolvedValue(player);

      const res = await service.checkInSelf(EVENT_ID, ALICE);

      expect(res.checkedIn).toBe(true);
      expect(player.checkInTime).toBeInstanceOf(Date);
      expect(String(player.checkedInBy)).toBe(ALICE);
      expect(player.save).toHaveBeenCalledTimes(1);
    });

    it('is idempotent', async () => {
      eventIs(playing);
      const first = new Date('2026-12-20T17:40:00Z');
      const player = row({ checkInTime: first });
      playerModel.findOne.mockResolvedValue(player);

      const res = await service.checkInSelf(EVENT_ID, ALICE);

      expect(res.checkInTime).toBe(first);
      expect(player.save).not.toHaveBeenCalled();
    });

    it('rejects events without check-in', async () => {
      eventIs({ ...playing, checkInEnabled: false });
      await expect(service.checkInSelf(EVENT_ID, ALICE)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('rejects once the match is over', async () => {
      eventIs({ ...playing, status: 'after_match' });
      await expect(service.checkInSelf(EVENT_ID, ALICE)).rejects.toThrow(
        'Check-in is closed for this event',
      );
    });

    it('rejects someone not on the roster', async () => {
      eventIs(playing);
      await expect(service.checkInSelf(EVENT_ID, ALICE)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('setPlayerCheckIn', () => {
    it('lets the organizer tick and untick a guest by row id', async () => {
      eventIs({ ...playing, status: 'after_match' });
      const guest = row({
        _id: new Types.ObjectId(GUEST_ROW),
        userId: undefined,
        type: 'guest',
        guestName: 'Ko Ko',
      });
      playerModel.findOne.mockResolvedValue(guest);

      const on = await service.setPlayerCheckIn(
        EVENT_ID,
        OWNER,
        GUEST_ROW,
        true,
      );
      expect(on).toMatchObject({
        playerId: GUEST_ROW,
        checkedIn: true,
        checkedInBy: OWNER,
      });

      const off = await service.setPlayerCheckIn(
        EVENT_ID,
        OWNER,
        GUEST_ROW,
        false,
      );
      expect(off.checkedIn).toBe(false);
      expect(guest.checkInTime).toBeNull();
    });

    it('is organizer-only', async () => {
      eventIs(playing);
      await expect(
        service.setPlayerCheckIn(EVENT_ID, ALICE, ALICE, true),
      ).rejects.toThrow(ForbiddenException);
    });

    it('404s a player not on the event', async () => {
      eventIs(playing);
      await expect(
        service.setPlayerCheckIn(EVENT_ID, OWNER, ALICE, true),
      ).rejects.toThrow(NotFoundException);
    });

    it('is closed once the event is done', async () => {
      eventIs({ ...playing, status: 'done' });
      await expect(
        service.setPlayerCheckIn(EVENT_ID, OWNER, ALICE, true),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('submitPayment', () => {
    it('refuses a no-show on a check-in event', async () => {
      eventModel.findById.mockReturnValue(lean(playing));
      playerModel.findOne.mockResolvedValue(row());
      await expect(
        service.submitPayment(EVENT_ID, ALICE, { method: 'cash' } as any),
      ).rejects.toThrow('You did not check in to this event');
    });
  });
});
