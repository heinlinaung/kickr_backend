import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model, Types } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import {
  User,
  UserDocument,
  USER_SENSITIVE_PROJECTION,
} from './schemas/user.schema';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { ImageKitService } from '../common/upload/imagekit.service';
import { SportTypesService } from '../sport-types/sport-types.service';
import { RatingsService } from '../ratings/ratings.service';
import { EventsService } from '../events/events.service';
import { Group, GroupDocument } from '../groups/schemas/group.schema';
import {
  GroupMember,
  GroupMemberDocument,
} from '../groups/schemas/group-member.schema';
import { FINISHED_STATUSES } from '../events/events.lifecycle';
import {
  EventPlayer,
  EventPlayerDocument,
} from '../events/schemas/event-player.schema';
import { Event, EventDocument } from '../events/schemas/event.schema';
import {
  GlobalFootballTeam,
  GlobalFootballTeamDocument,
} from '../global-football-teams/schemas/global-football-team.schema';
import {
  clampLimit,
  decodeCursor,
  DEFAULT_PAGE_LIMIT,
  keysetFilter,
  toPage,
} from '../common/pagination/cursor';

/**
 * Fields returned by user search — a display card, nothing more.
 *
 * Deliberately excludes email, phoneNumber, cognitoSub, dateOfBirth and the
 * privacy block. Search is the widest-reach read in the app, so it returns the
 * least.
 */
const SEARCH_RESULT_FIELDS = [
  '_id',
  'name',
  'username',
  'displayName',
  'profileImage',
  'country',
  'city',
  'preferredSport',
] as const;

/** Escapes user input so it can be embedded in a RegExp literally. */
function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Clamps a caller-supplied page size into 1-50, falling back to `fallback`.
 *
 * `?limit=abc` reaches us as NaN, and a bare Math.min/Math.max clamp cannot
 * reject it — every comparison against NaN is false, so the NaN flows straight
 * through to Mongoose's .limit(). Hence the explicit isFinite check.
 */

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private readonly imagekit: ImageKitService,
    private config: ConfigService,
    @InjectModel(EventPlayer.name)
    private playerModel: Model<EventPlayerDocument>,
    @InjectModel(Event.name) private eventModel: Model<EventDocument>,
    @InjectModel(GlobalFootballTeam.name)
    private globalTeamModel: Model<GlobalFootballTeamDocument>,
    private readonly sportTypesService: SportTypesService,
    private readonly ratingsService: RatingsService,
    @InjectModel(Group.name) private groupModel: Model<GroupDocument>,
    private readonly eventsService: EventsService,
    @InjectModel(GroupMember.name)
    private memberModel: Model<GroupMemberDocument>,
  ) {}

  /**
   * The caller's own user document — the `GET /users/me` payload.
   *
   * `favouriteTeamId` is resolved into a **`favouriteTeam`** object so a
   * profile screen renders the club without a second call to
   * `/global-football-teams`. The raw id stays on the response for clients
   * that only need it, the same way `groupId` survives alongside `group` on
   * event detail.
   *
   * `favouriteTeam` is `null` in two cases that a client cannot tell apart,
   * and does not need to: no club set, or a club id pointing at a row that has
   * since been removed. A dangling reference must not fail this endpoint —
   * `/users/me` is on the critical path for every session.
   */
  async findById(id: string): Promise<UserDocument> {
    const user = await this.userModel
      .findById(id)
      .select(USER_SENSITIVE_PROJECTION)
      // Only name and sortOrder: the rest of the club document is timestamps
      // and __v, and a profile header needs a label plus its id.
      .populate('favouriteTeamId', 'name sortOrder')
      .lean();
    if (!user) throw new NotFoundException('User not found');

    // Rename the populated field rather than leaving the client to read a club
    // object out of something called `...Id`. Populate replaces the value IN
    // PLACE, so without this the response would carry `favouriteTeamId` as an
    // object — exactly the shape this is meant to avoid.
    const populated = user.favouriteTeamId as unknown;
    const isJoined =
      !!populated && typeof populated === 'object' && '_id' in populated;
    const team = isJoined
      ? (populated as { _id: unknown; name?: string; sortOrder?: number })
      : null;

    return {
      ...user,
      // The id alone, so its meaning is the same whether or not the join hit.
      favouriteTeamId: team ? team._id : (populated ?? null),
      favouriteTeam: team,
    } as unknown as UserDocument;
  }

  async updateProfile(
    userId: string,
    dto: UpdateProfileDto,
  ): Promise<UserDocument | null> {
    if (dto.username !== undefined) {
      const existing = await this.userModel.findOne({
        username: dto.username,
        _id: { $ne: userId },
      });
      if (existing) throw new ConflictException('Username already taken');
    }

    // Validate the club EXISTS, not merely that the id is well-formed.
    // @IsMongoId only proves the shape; an unknown id would save fine and then
    // read back as `favouriteTeam: null` on every request — indistinguishable
    // from "not set", and awkward to trace back to the write that caused it.
    // Failing here turns a silent data problem into an immediate 400.
    //
    // `!= null` deliberately, not `!== undefined`: an explicit null is how a
    // client CLEARS the field, and there is nothing to look up for that.
    if (dto.favouriteTeamId != null) {
      const exists = await this.globalTeamModel.exists({
        _id: dto.favouriteTeamId,
      });
      if (!exists) {
        throw new BadRequestException('Unknown favouriteTeamId');
      }
    }

    // `sports`/`preferredSport` validate against the `sporttypes` collection,
    // same source as group/event sportType — the DTO only checks they are
    // strings. One findAll covers the whole array; per-value assertValid
    // would re-query for every entry.
    if (dto.sports?.length || dto.preferredSport?.length) {
      const valid = new Set(
        (await this.sportTypesService.findAll()).map((row) => row.value),
      );
      const unknown = (dto.sports ?? []).find((sport) => !valid.has(sport));
      if (unknown) {
        throw new BadRequestException(
          `Unknown sport '${unknown}'. Valid values: ${[...valid].join(', ')}`,
        );
      }
      const unknownPreferred = (dto.preferredSport ?? []).find(
        (sport) => !valid.has(sport),
      );
      if (unknownPreferred) {
        throw new BadRequestException(
          `Unknown preferredSport '${unknownPreferred}'. ` +
            `Valid values: ${[...valid].join(', ')}`,
        );
      }
    }
    try {
      const user = await this.userModel
        .findByIdAndUpdate(userId, { $set: dto }, { new: true })
        .select(USER_SENSITIVE_PROJECTION)
        .lean();
      if (!user) throw new NotFoundException('User not found');
      return user;
    } catch (err: any) {
      if (err?.code === 11000)
        throw new ConflictException('Username already taken');
      throw err;
    }
  }

  async updateAvatar(
    userId: string,
    file: Express.Multer.File,
  ): Promise<UserDocument> {
    const current = await this.userModel
      .findById(userId)
      .select('profileImageFileId')
      .lean();
    if (!current) throw new NotFoundException('User not found');
    const uploaded = await this.imagekit.upload(
      file.buffer,
      `${userId}-${Date.now()}`,
      'profiles',
    );
    // best-effort cleanup of the previous image (a failed delete must not fail
    // the avatar update, but we log so orphaned CDN files are traceable)
    const prevFileId = (current as any).profileImageFileId;
    if (prevFileId) {
      try {
        await this.imagekit.deleteFile(prevFileId);
      } catch (err) {
        this.logger.warn(
          `Failed to delete previous avatar ${prevFileId}: ${err}`,
        );
      }
    }
    const user = await this.userModel
      .findByIdAndUpdate(
        userId,
        {
          $set: {
            profileImage: uploaded.url,
            profileImageFileId: uploaded.fileId,
          },
        },
        { new: true },
      )
      .select(USER_SENSITIVE_PROJECTION)
      .lean();
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async getQr(
    userId: string,
  ): Promise<{ inviteCode: string; inviteLink: string }> {
    const user = await this.userModel.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    let code = user.inviteCode;
    if (!code) {
      code = uuidv4();
      await this.userModel.findByIdAndUpdate(userId, {
        $set: { inviteCode: code },
      });
    }
    const base = this.config.get<string>('APP_BASE_URL') ?? '';
    return { inviteCode: code, inviteLink: `${base}/u/${code}` };
  }

  private readonly PUBLIC_FIELDS = [
    '_id',
    'name',
    'username',
    'displayName',
    'profileImage',
    'biography',
    'country',
    'city',
    'sports',
    'preferredSport',
    'footballPosition',
    'height',
    'weight',
    'dateOfBirth',
    'gallery',
    'highlightVideos',
    'createdAt',
  ];

  // Return an ObjectId when the id is a valid hex string; otherwise return the
  // raw value and let Mongoose's query casting handle it (avoids a hard throw
  // from `new Types.ObjectId()` on unexpected input).
  private toUserIdFilter(userId: string): Types.ObjectId | string {
    return Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : userId;
  }

  private async getMatchHistory(userId: string) {
    const rows = await this.playerModel
      .find({ userId: this.toUserIdFilter(userId), status: 'joined' })
      .lean();
    const eventIds = rows.map((r) => r.eventId);
    if (eventIds.length === 0) return [];
    return this.eventModel
      .find({ _id: { $in: eventIds } })
      .select('title date locationId sportType status')
      .populate('locationId', 'name lat lng')
      .sort({ date: -1 })
      .lean();
  }

  private async buildStatistics(userId: string) {
    // matchesPlayed and avgRating are real. wins/mvpCount require Event
    // after-match results (§4.5) which are not built yet — return 0.
    const [matchesPlayed, avgRating] = await Promise.all([
      this.playerModel.countDocuments({
        userId: this.toUserIdFilter(userId),
        status: 'joined',
      }),
      this.ratingsService.averageForPlayer(userId),
    ]);
    return {
      matchesPlayed,
      wins: 0, // TODO(§4.5)
      mvpCount: 0, // TODO(§4.5)
      avgRating,
    };
  }

  /**
   * Find users by name, username, displayName — or by an EXACT email address.
   *
   * Mirrors `GroupsService.search`: case-insensitive substring, capped result
   * set, and visibility respected.
   *
   * Two deliberate restrictions on the email path:
   *  - **Exact match only.** Substring matching on email would turn this into
   *    an address-harvesting endpoint: `?q=@gmail.com` would enumerate users.
   *    A caller must already know the full address.
   *  - **Email is never returned.** Even an exact hit answers "this account
   *    exists" and nothing more, so a result set cannot be mined for addresses
   *    the caller did not already have.
   *
   * Users with `profileVisibility: 'private'` are excluded — `getPublicProfile`
   * already 404s them, so listing them here would advertise accounts that
   * cannot be opened.
   */
  async search(q: string, limit = DEFAULT_PAGE_LIMIT, cursor?: string) {
    const term = (q ?? '').trim();
    // An empty query would otherwise match every user via an empty regex.
    if (!term) return { items: [], nextCursor: null, hasMore: false };

    const rx = new RegExp(escapeRegex(term), 'i');
    const or: Record<string, unknown>[] = [
      { name: rx },
      { username: rx },
      { displayName: rx },
    ];
    // Email is matched only when the term IS an address, and only in full.
    if (term.includes('@')) or.push({ email: term.toLowerCase() });

    const filter: Record<string, unknown> = {
      $or: or,
      // `private` is stored; a user who never set privacy has the field
      // absent, so $ne also matches those — they default to public.
      'privacy.profileVisibility': { $ne: 'private' },
      // Soft-deleted accounts are unlisted; null also matches rows written
      // before the field existed.
      deletedAt: null,
    };
    // Goes in $and: the match above already owns the top-level $or key.
    if (cursor) {
      filter.$and = [keysetFilter(decodeCursor(cursor), '_id')];
    }

    const size = clampLimit(limit);
    const users = await this.userModel
      .find(filter)
      // There is no natural ranking here (no text score, no date), so _id is
      // the sort key. It is the insertion order, which is arbitrary but
      // TOTAL and STABLE — without it a cursor cannot mean "after this row",
      // and pages would overlap and drop users between requests.
      .sort({ _id: 1 })
      // Select only the card fields. email/phoneNumber/cognitoSub are never
      // loaded, so they cannot leak even if the shaping below changes.
      .select(SEARCH_RESULT_FIELDS.join(' '))
      // +1 is the lookahead that answers hasMore without a count query.
      .limit(size + 1)
      .lean();

    return toPage(users, size, (row: any) => ({ i: String(row._id) }));
  }

  async getPublicProfile(targetUserId: string, callerId?: string) {
    // Defense-in-depth: fetch ONLY the public fields (+ privacy for the gate)
    // from the DB, so email/phone/cognitoSub never reach memory on this
    // public endpoint even if the allowlist copy below is later changed.
    const user = await this.userModel
      .findById(targetUserId)
      .select([...this.PUBLIC_FIELDS, 'privacy', 'deletedAt'].join(' '))
      .lean();
    // A soft-deleted account answers exactly like a missing one — announcing
    // "deleted" would confirm the account existed.
    if (!user || (user as any).deletedAt) {
      throw new NotFoundException('User not found');
    }
    const privacy = (user as any).privacy ?? {
      profileVisibility: 'public',
      showStats: true,
      showMatchHistory: true,
    };
    // 'private' hides the profile; 'members' treated as public for now (TODO: scope to shared groups)
    if (privacy.profileVisibility === 'private') {
      throw new NotFoundException('Profile is private');
    }
    // Anonymous callers (no/invalid token) only see fully public profiles.
    if (!callerId && (privacy.profileVisibility ?? 'public') !== 'public') {
      throw new NotFoundException('Profile is private');
    }
    const base: Record<string, unknown> = {};
    for (const f of this.PUBLIC_FIELDS) {
      if ((user as any)[f] !== undefined) base[f] = (user as any)[f];
    }
    if (privacy.showStats)
      base.statistics = await this.buildStatistics(targetUserId);
    if (privacy.showMatchHistory)
      base.matchHistory = await this.getMatchHistory(targetUserId);
    return base;
  }

  /**
   * Profile summary counts — `GET /users/:id/summary`.
   *
   * - eventCount:  events the user is on the roster of (`joined`)
   * - reviewCount: ratings the user received as a player
   * - groupCount:  groups the user is an approved member of (owned included —
   *                the owner has an approved member row)
   *
   * Gated like the public profile: a missing, soft-deleted or private account
   * is a 404 — except for the caller themselves, who can always see their own.
   */
  async getSummary(targetUserId: string, callerId?: string) {
    if (!Types.ObjectId.isValid(targetUserId)) {
      throw new NotFoundException('User not found');
    }
    const uid = new Types.ObjectId(targetUserId);
    const user = await this.userModel
      .findById(uid)
      .select('privacy deletedAt')
      .lean();
    if (!user || (user as any).deletedAt) {
      throw new NotFoundException('User not found');
    }
    const isSelf = !!callerId && targetUserId === callerId;
    const visibility = (user as any).privacy?.profileVisibility ?? 'public';
    if (!isSelf && visibility === 'private') {
      throw new NotFoundException('Profile is private');
    }
    // Anonymous callers (no/invalid token) only see fully public profiles.
    if (!callerId && visibility !== 'public') {
      throw new NotFoundException('Profile is private');
    }

    const [eventCount, reviewCount, groupCount] = await Promise.all([
      this.playerModel.countDocuments({ userId: uid, status: 'joined' }),
      this.ratingsService.countForPlayer(targetUserId),
      this.memberModel.countDocuments({ userId: uid, status: 'approved' }),
    ]);
    return { userId: targetUserId, eventCount, reviewCount, groupCount };
  }

  /**
   * Soft-delete the caller's account — `DELETE /users/me`.
   *
   * Sets `deletedAt` and destroys nothing: memberships, chat history,
   * payments and ratings stay for the people they were shared with, and the
   * JWT strategy / login / profile / search enforce what the flag means.
   * Reversible by clearing the field by hand; the email stays reserved in
   * Mongo and Cognito, so re-signup with the same address is a 409 until a
   * restore happens.
   *
   * Guard FIRST, mutate after: a group owner cannot delete their account
   * out from under the members — ownership has to be resolved before
   * anything below runs, so a rejected request changes nothing.
   *
   * Then the account stops holding places it can no longer fill:
   * - Unfinished events they ORGANIZE are cancelled through the normal
   *   cancel flow (reason visible to players, chats archived, roster
   *   notified). Finished ones stay as history.
   * - Rosters they JOINED are left wherever leaving is still legal — events
   *   in 'join' status, via the normal leave flow so `joinedCount` stays
   *   right and their guests cascade. Past 'join' the roster is welded to
   *   teams and fixtures, so the row stays, exactly as if they could not
   *   leave themselves.
   */
  async deleteAccount(userId: string) {
    const uid = new Types.ObjectId(userId);
    const user = await this.userModel.findById(uid).select('deletedAt').lean();
    if (!user) throw new NotFoundException('User not found');
    if (user.deletedAt) {
      throw new BadRequestException('This account has already been deleted');
    }

    const owned = await this.groupModel
      .find({ ownerId: uid })
      .select('name')
      .lean();
    if (owned.length > 0) {
      const names = owned.map((group) => `'${group.name}'`).join(', ');
      throw new BadRequestException(
        `You still own ${owned.length} group(s): ${names}. Delete each group ` +
          'or transfer ownership before deleting your account.',
      );
    }

    const organized = await this.eventModel
      .find({ createdBy: uid, status: { $nin: FINISHED_STATUSES } })
      .select('_id')
      .lean();
    for (const event of organized) {
      await this.eventsService.cancel(event._id.toString(), userId, {
        reason: 'Organizer account deleted',
      });
    }

    // Their organized events were cancelled above, so those are already out
    // of 'join' and skipped here — only other people's open events are left.
    const joinedRows = await this.playerModel
      .find({ userId: uid, status: 'joined' })
      .select('eventId')
      .lean();
    const joinedEventIds = joinedRows.map((row) => row.eventId).filter(Boolean);
    if (joinedEventIds.length > 0) {
      const openEvents = await this.eventModel
        .find({ _id: { $in: joinedEventIds }, status: 'join' })
        .select('_id')
        .lean();
      for (const event of openEvents) {
        await this.eventsService.leave(event._id.toString(), userId);
      }
    }

    // Last, so any failure above leaves a fully functional account.
    await this.userModel.findByIdAndUpdate(uid, {
      $set: { deletedAt: new Date() },
    });
    return { message: 'Account deleted' };
  }
}
