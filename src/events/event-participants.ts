// src/events/event-participants.ts
/**
 * Who is actually playing in an event, with a rating level for balancing.
 * Shared by the court-sport (`src/racket/`) and basketball
 * (`src/basketball/`) modules, which build sides from the same roster.
 *
 * Same filters as the football roster (EventsService.joinedPlayerIds /
 * approvedGuestIds, which are private there): joined registered players with
 * a playable approval, plus approved guests.
 */
import { Model, Types } from 'mongoose';
import {
  EventPlayerDocument,
  PLAYABLE_APPROVAL,
} from './schemas/event-player.schema';
import { UserDocument } from '../users/schemas/user.schema';
import { RatingsService } from '../ratings/ratings.service';

/** Level used for balancing a player nobody has rated yet (stars are 1-5). */
export const UNRATED_LEVEL = 2.5;

export interface Participant {
  /** User id for a registered player; roster-row id for a guest. */
  id: string;
  kind: 'user' | 'guest';
  name: string;
  /** Average player rating, or null when unrated. */
  rating: number | null;
  /** Rating used for balancing — the rating, or UNRATED_LEVEL. */
  level: number;
}

/** Everyone who will play, in join order. */
export async function loadParticipants(
  playerModel: Model<EventPlayerDocument>,
  userModel: Model<UserDocument>,
  ratingsService: RatingsService,
  eventId: string,
): Promise<Participant[]> {
  const rows = await playerModel
    .find({
      eventId: new Types.ObjectId(eventId),
      status: 'joined',
      $or: [
        {
          type: { $nin: ['guest', 'anonymous'] },
          approval: PLAYABLE_APPROVAL,
        },
        { type: { $in: ['guest', 'anonymous'] }, approval: 'approved' },
      ],
    })
    .select('userId type guestName')
    .sort({ joinedAt: 1 })
    .lean();

  const userIds = rows
    .filter((r) => r.userId && !['guest', 'anonymous'].includes(r.type))
    .map((r) => r.userId!);
  const users = await userModel
    .find({ _id: { $in: userIds } })
    .select('name')
    .lean();
  const names = new Map(users.map((u) => [String(u._id), u.name]));

  return Promise.all(
    rows.map(async (row): Promise<Participant> => {
      const isGuest = ['guest', 'anonymous'].includes(row.type) || !row.userId;
      if (isGuest) {
        return {
          id: String(row._id),
          kind: 'guest',
          name: row.guestName ?? 'Guest',
          rating: null,
          level: UNRATED_LEVEL,
        };
      }
      const id = String(row.userId);
      const avg = await ratingsService.averageForPlayer(id);
      return {
        id,
        kind: 'user',
        name: names.get(id) ?? '',
        rating: avg > 0 ? avg : null,
        level: avg > 0 ? avg : UNRATED_LEVEL,
      };
    }),
  );
}

/** Keeps EventPlayer.team in step with the team arrays. */
export async function stampTeam(
  playerModel: Model<EventPlayerDocument>,
  eventId: Types.ObjectId,
  people: Participant[],
  team: string | null,
): Promise<void> {
  const users = people
    .filter((p) => p.kind === 'user')
    .map((p) => new Types.ObjectId(p.id));
  const guests = people
    .filter((p) => p.kind === 'guest')
    .map((p) => new Types.ObjectId(p.id));
  await Promise.all([
    users.length &&
      playerModel.updateMany(
        { eventId, userId: { $in: users } },
        { $set: { team } },
      ),
    guests.length &&
      playerModel.updateMany({ _id: { $in: guests } }, { $set: { team } }),
  ]);
}
