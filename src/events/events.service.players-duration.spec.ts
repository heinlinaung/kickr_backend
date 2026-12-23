import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { EventsService } from './events.service';
import { eventsProviders } from './events.test-providers';

const EVENT_ID = '507f1f77bcf86cd799439011';
const ORGANIZER = '507f191e810c19729de860ea';

describe('EventsService — updatePlayersAndDuration', () => {
  let service: EventsService;
  let eventModel: any;

  beforeEach(async () => {
    eventModel = { findById: jest.fn() };
    const m = await Test.createTestingModule({
      providers: [EventsService, ...eventsProviders({ eventModel })],
    }).compile();
    service = m.get(EventsService);
  });

  const event = (over: Record<string, unknown> = {}) => ({
    _id: EVENT_ID,
    status: 'join',
    joinedCount: 10,
    maxPlayers: 20,
    duration: 90,
    createdBy: { toString: () => ORGANIZER },
    ...over,
  });

  it('rejects an empty body', async () => {
    await expect(
      service.updatePlayersAndDuration(EVENT_ID, ORGANIZER, {}),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects a cap below the joined count', async () => {
    jest
      .spyOn(service, 'assertOrganizer')
      .mockResolvedValue(event({ joinedCount: 12 }) as any);
    const update = jest.spyOn(service, 'update');

    await expect(
      service.updatePlayersAndDuration(EVENT_ID, ORGANIZER, { maxPlayers: 11 }),
    ).rejects.toThrow(/cannot be lower than the 12 players/);
    expect(update).not.toHaveBeenCalled();
  });

  it('passes only maxPlayers and duration through to update', async () => {
    jest.spyOn(service, 'assertOrganizer').mockResolvedValue(event() as any);
    const update = jest
      .spyOn(service, 'update')
      .mockResolvedValue({ ok: true } as any);

    const res = await service.updatePlayersAndDuration(EVENT_ID, ORGANIZER, {
      maxPlayers: 10,
      duration: 120,
    });

    expect(res).toEqual({ ok: true });
    expect(update).toHaveBeenCalledWith(EVENT_ID, ORGANIZER, {
      maxPlayers: 10,
      duration: 120,
    });
  });

  it('updates duration alone without the joined-count check', async () => {
    const assert = jest.spyOn(service, 'assertOrganizer');
    const update = jest
      .spyOn(service, 'update')
      .mockResolvedValue({ ok: true } as any);

    await service.updatePlayersAndDuration(EVENT_ID, ORGANIZER, {
      duration: 60,
    });

    expect(assert).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(EVENT_ID, ORGANIZER, {
      maxPlayers: undefined,
      duration: 60,
    });
  });
});
