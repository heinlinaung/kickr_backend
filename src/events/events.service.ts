import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Event, EventDocument } from './schemas/event.schema';
import {
  EventPlayer,
  EventPlayerDocument,
  MAX_GUESTS_PER_MEMBER,
  PLAYABLE_APPROVAL,
} from './schemas/event-player.schema';
import { EventMatch, EventMatchDocument } from './schemas/event-match.schema';
import {
  EventTeamChat,
  EventTeamChatDocument,
} from './schemas/event-team-chat.schema';
import { EventLike, EventLikeDocument } from './schemas/event-like.schema';
import {
  EventTemplate,
  EventTemplateDocument,
} from './schemas/event-template.schema';
import {
  EventPayment,
  EventPaymentDocument,
} from './schemas/event-payment.schema';
import {
  GroupMember,
  GroupMemberDocument,
} from '../groups/schemas/group-member.schema';
import { Group, GroupDocument } from '../groups/schemas/group.schema';
import {
  Location,
  LocationDocument,
} from '../locations/schemas/location.schema';
import { CreateEventDto } from './dto/create-event.dto';
import { UpdateEventDto } from './dto/update-event.dto';
import { UpdatePlayersDurationDto } from './dto/update-players-duration.dto';
import { GenerateTeamsDto } from './dto/generate-teams.dto';
import { GenerateMatchesDto } from './dto/generate-matches.dto';
import { AssignTeamPlayersDto } from './dto/assign-team-players.dto';
import { AddMatchDto } from './dto/add-match.dto';
import { UpdateMatchScoreDto } from './dto/update-match-score.dto';
import { SubmitResultDto } from './dto/submit-result.dto';
import { SubmitMvpDto } from './dto/submit-mvp.dto';
import { GiveMvpAwardDto } from '../awards/dto/give-mvp-award.dto';
import { AwardsService } from '../awards/awards.service';
import { awardError } from '../awards/awards.errors';
import { CancelEventDto } from './dto/cancel-event.dto';
import { ListPlayersQueryDto, PlayerFlag } from './dto/list-players-query.dto';
import { CreateEventTemplateDto } from './dto/create-event-template.dto';
import {
  chargeablePlayerFilter,
  checkInOpen,
  selfCheckInOpen,
  usesCheckIn,
} from './check-in';
import { LocationsService } from '../locations/locations.service';
import {
  SportTypesService,
  subTypeValues,
} from '../sport-types/sport-types.service';
import { PlansService } from '../plans/plans.service';
import { weekOf } from '../plans/plans';
import { ImageKitService } from '../common/upload/imagekit.service';
import {
  clampLimit,
  decodeCursor,
  DEFAULT_PAGE_LIMIT,
  keysetFilter,
  toPage,
} from '../common/pagination/cursor';
import { NotificationsService } from '../notifications/notifications.service';
import { PhotosService } from '../photos/photos.service';
import {
  EventStatus,
  buildStageFor,
  canEnterScore,
  canJoin,
  canLeave,
  canModify,
  canShuffle,
  canSubmitResult,
  canTransition,
  isEventStatus,
  FINISHED_STATUSES,
} from './events.lifecycle';
import {
  Team,
  TeamDocument,
  DEFAULT_TEAM_MEMBER_ROLE,
  teamLeadRoleFor,
} from './schemas/team.schema';
import { SubmitPaymentDto } from './dto/submit-payment.dto';
import { ReviewPaymentDto } from './dto/review-payment.dto';
import { FinanceService } from '../finance/finance.service';
import {
  feePerPlayerCents,
  fromCents,
  memberBalance,
  paidCents,
  pricePerPlayerCents,
  submissionCents,
} from '../finance/money';
import { CreateChallengeEventDto } from './dto/create-challenge-event.dto';
import { ReviewProposalDto } from './dto/review-proposal.dto';
import { AssignPlayersDto } from './dto/assign-players.dto';
import { ResubmitProposalDto } from './dto/resubmit-proposal.dto';
import { RespondInvitationDto } from './dto/respond-invitation.dto';
import { SideReadyDto } from './dto/side-ready.dto';
import { JoinAnonymousDto } from './dto/join-anonymous.dto';
import {
  Challenge,
  ChallengeDocument,
} from '../challenges/schemas/challenge.schema';
import { AddGuestDto } from './dto/add-guest.dto';
import { SetGuestApprovalDto } from './dto/set-guest-approval.dto';
import { SetTeamMemberRoleDto } from './dto/set-team-member-role.dto';
import { SetTeamFormationDto } from './dto/set-team-formation.dto';
import { placedIds, validateFormationLayout } from './events.formation';
import { User, UserDocument } from '../users/schemas/user.schema';
import {
  MATCH_BUFFER_MINUTES,
  MIN_TEAMS,
  TEAM_COLOURS,
  computeStandings,
  dealIntoTeams,
  generateFixturesFilling,
  generateFixturesForCount,
  matchCountFor,
  shuffled,
} from './events.fixtures';

/** Default geo radius when `near` is given without an explicit `radius`. */
const DEFAULT_RADIUS_METRES = 10_000;

/**
 * Matches the bodyless `POST /shuffle` aims for when picking a match duration.
 * Only a default — `POST /teams/generate` takes an explicit duration.
 */
const DEFAULT_SHUFFLE_MATCHES = 3;

/** Group roles that may manage an event: edit, delete, transition, teams. */
const ORGANIZER_ROLES = ['owner', 'admin'] as const;

/**
 * Group roles that may enter a match score.
 *
 * `referee` is added here and NOWHERE else — officiating is the one thing the
 * role is for. It grants no other event permission.
 */
const SCORER_ROLES = ['owner', 'admin', 'referee'] as const;

/**
 * Group roles that may set a player's role inside a team.
 *
 * Adds `captain` to the organizer pair: naming a captain is squad management,
 * which is what the group captain role exists for. It grants nothing else —
 * a captain still cannot edit the event, change its status or take payments.
 */
const TEAM_ROLE_MANAGER_ROLES = ['owner', 'admin', 'captain'] as const;

/** Filters accepted by `GET /events` (spec §6). */
export interface ListEventsQuery {
  region?: string;
  /** "lat,lng" — swapped to GeoJSON [lng, lat] before querying. */
  near?: string;
  /** Metres; defaults to DEFAULT_RADIUS_METRES. */
  radius?: number;
  from?: string;
  to?: string;
  status?: string;
  /**
   * Include events whose DATE has passed. Defaults to `true` here, unlike
   * `/events/joined` and `/events/group/:id` which default to hiding them —
   * flipping it would silently drop rows from every existing client.
   */
  includeExpired?: boolean;
  /** Comma-separated sport values, e.g. "football,badminton". */
  sports?: string;
}

@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);

  constructor(
    @InjectModel(Event.name) private eventModel: Model<EventDocument>,
    @InjectModel(EventPlayer.name)
    private playerModel: Model<EventPlayerDocument>,
    @InjectModel(GroupMember.name)
    private memberModel: Model<GroupMemberDocument>,
    @InjectModel(Group.name)
    private groupModel: Model<GroupDocument>,
    @InjectModel(EventMatch.name)
    private matchModel: Model<EventMatchDocument>,
    @InjectModel(Team.name)
    private teamModel: Model<TeamDocument>,
    @InjectModel(EventTeamChat.name)
    private teamChatModel: Model<EventTeamChatDocument>,
    @InjectModel(EventLike.name)
    private likeModel: Model<EventLikeDocument>,
    @InjectModel(EventTemplate.name)
    private templateModel: Model<EventTemplateDocument>,
    @InjectModel(EventPayment.name)
    private paymentModel: Model<EventPaymentDocument>,
    @InjectModel(Location.name)
    private locationModel: Model<LocationDocument>,
    // For resolving formation slots to display names; registered as a schema
    // only (like Group), not by importing UsersModule — which imports THIS
    // module and would close a cycle.
    @InjectModel(User.name)
    private userModel: Model<UserDocument>,
    // Schema-only for the same reason: ChallengesModule imports EventsModule.
    @InjectModel(Challenge.name)
    private challengeModel: Model<ChallengeDocument>,
    private readonly locationsService: LocationsService,
    private readonly imagekit: ImageKitService,
    private readonly photosService: PhotosService,
    private readonly notificationsService: NotificationsService,
    private readonly sportTypesService: SportTypesService,
    private readonly plansService: PlansService,
    private readonly financeService: FinanceService,
    private readonly awardsService: AwardsService,
  ) {}

  /**
   * Loads an event and asserts the caller may act as its organizer.
   *
   * Organizer = the event's `createdBy`, or an approved owner/admin of the
   * owning group for group events. Spec §4.1 calls for one shared helper here;
   * ShuffleService duplicated this check before, and every new lifecycle route
   * would have duplicated it again.
   *
   * Returns the event so callers don't re-fetch it.
   */
  async assertOrganizer(
    eventId: string,
    userId: string,
    allowedRoles: readonly string[] = ORGANIZER_ROLES,
  ): Promise<EventDocument> {
    const event = await this.eventModel.findById(eventId);
    if (!event) throw new NotFoundException('Event not found');

    if (event.groupId) {
      // A challenge event has TWO organizing groups: the proposer's side owns
      // `groupId`, the opponent rides on `opponentGroupId`, and the admins of
      // BOTH run the match. One $in query covers both shapes — a normal event
      // simply has one entry.
      const organizerGroupIds = [
        event.groupId,
        ...(event.opponentGroupId ? [event.opponentGroupId] : []),
      ];
      const member = await this.memberModel.findOne({
        groupId: { $in: organizerGroupIds },
        userId: new Types.ObjectId(userId),
        status: 'approved',
        role: { $in: [...allowedRoles] },
      });
      // The creator keeps control even if they later lose their group role.
      if (!member && event.createdBy.toString() !== userId) {
        throw new ForbiddenException(
          `Only the event creator or a group ${allowedRoles.join('/')} ` +
            'can perform this action',
        );
      }
    } else if (event.createdBy.toString() !== userId) {
      throw new ForbiddenException(
        'Only the event creator can manage this event',
      );
    }

    return event;
  }

  /**
   * Like `assertOrganizer`, but also admits a group `referee`.
   *
   * Scoring is the one action a referee owns — they officiate the match, so
   * they enter its result. Everything else (editing the event, generating
   * teams, deleting, uploads) stays with owner/admin, which is why this is a
   * separate call rather than widening `ORGANIZER_ROLES`: that list guards
   * twelve other operations a referee has no business performing.
   */
  private assertCanScore(eventId: string, userId: string) {
    return this.assertOrganizer(eventId, userId, SCORER_ROLES);
  }

  /**
   * Public event listing.
   *
   * `region` filters by the owning GROUP's country or city — one value matches
   * either granularity, so callers holding "Myanmar" or "Yangon" both work
   * without knowing which they have. Events with no groupId are excluded when
   * region is set: they have no group from which to derive a region.
   */
  async list(userId: string, query: ListEventsQuery = {}) {
    const { region, near, radius, from, to, status, sports } = query;
    const includeExpired = query.includeExpired ?? true;

    // Visibility: anything public, PLUS anything the caller is on the roster
    // of. The second half is what lets a private group's event appear in the
    // caller's own discovery list — being on the roster is the permission,
    // exactly as it is for GET /events/joined.
    //
    // A disjunction rather than a bare `isPublic: true`, and it sits in $or at
    // the top level so the region/date/status/geo narrowings below stay ANDed
    // against it: a joined event must not bypass an explicit filter.
    const [roster, memberGroupIds, adminGroupIds] = await Promise.all([
      this.myRoster(userId),
      this.approvedGroupIds(userId),
      this.adminGroupIds(userId),
    ]);
    // The roster arm covers PENDING invitations too (2026-11-24): an event
    // the caller was invited to belongs on their Home feed, not only behind
    // GET /events/group/:id. Rows are tagged below so the client can render
    // an accept/decline card instead of a joined one.
    const joinedIds = roster.joinedIds;
    const rosterIds = [...roster.joinedIds, ...roster.invitedIds];
    // Three routes to visibility: an event is public, the caller JOINED it,
    // or it belongs to a group the caller is an approved MEMBER of. The third
    // arm is what lets a member discover their own group's private events
    // BEFORE joining them — without it, a private event was visible in
    // GET /events/group/:id (membership-gated) yet missing from this list
    // until the member had already joined, which is backwards for discovery.
    //
    // CHALLENGE events are stricter (2026-10-14): plain membership is NOT
    // enough — only each side's owner/admins see the match, plus the players
    // who ACCEPTED their invitation (they are `joined`, so the roster arm
    // covers them). Hence the member arm excludes challenge events and two
    // admin-only arms carry them, one per side.
    const visibility: Record<string, unknown>[] = [{ isPublic: true }];
    if (rosterIds.length) visibility.push({ _id: { $in: rosterIds } });
    if (memberGroupIds.length) {
      visibility.push({
        groupId: { $in: memberGroupIds },
        type: { $ne: 'challenge' },
      });
    }
    if (adminGroupIds.length) {
      visibility.push({ groupId: { $in: adminGroupIds } });
      visibility.push({ opponentGroupId: { $in: adminGroupIds } });
    }
    const filter: Record<string, unknown> =
      visibility.length > 1
        ? { $or: visibility }
        : // No roster or membership rows means the disjunction could only ever
          // match the public half, so keep the simpler filter and let the
          // index work.
          { isPublic: true };

    if (sports?.trim()) {
      // Comma-separated, matched in the stored (lowercase) form. Filter
      // semantics like `region`: an unknown value simply matches nothing —
      // callers are browsing, not writing.
      const wanted = sports
        .split(',')
        .map((sport) => sport.trim().toLowerCase())
        .filter(Boolean);
      if (wanted.length) {
        // An event normally carries its own sportType (schema default
        // 'football'), but rows written before the field existed have none —
        // those fall back to their GROUP's sportType. `sportType: null`
        // matches both stored null and a missing field.
        const sportGroups = await this.groupModel
          .find({ sportType: { $in: wanted } })
          .select('_id')
          .lean();
        const sportArms: Record<string, unknown>[] = [
          { sportType: { $in: wanted } },
        ];
        if (sportGroups.length) {
          sportArms.push({
            sportType: null,
            groupId: { $in: sportGroups.map((g) => g._id) },
          });
        }
        // Into $and: the visibility disjunction already owns the top-level
        // $or, and two $or keys would overwrite each other.
        filter.$and = [
          ...((filter.$and as Record<string, unknown>[]) ?? []),
          sportArms.length > 1 ? { $or: sportArms } : sportArms[0],
        ];
      }
    }

    if (region?.trim()) {
      // country/city are stored lowercase, so this is an exact match on a
      // canonical form rather than a case-insensitive regex. That lets the
      // {country, city} index actually be used — a /^…$/i regex cannot use it.
      const needle = region.trim().toLowerCase();
      const groups = await this.groupModel
        .find({ $or: [{ country: needle }, { city: needle }] })
        .select('_id')
        .lean();

      // No matching group means no matching events — return early rather than
      // issuing a $in against an empty array.
      if (!groups.length) return [];
      filter.groupId = { $in: groups.map((g) => g._id) };
    }

    if (status !== undefined) {
      if (!isEventStatus(status)) {
        throw new BadRequestException(`Unknown status '${status}'`);
      }
      // An explicit ask wins, `after_match` and `done` included — same rule as
      // GET /events/joined. Hiding them by default must not make them
      // unreachable, or the history screen has no query left to run.
      filter.status = status;
    } else {
      // This is a DISCOVERY list: a played fixture is not something anyone can
      // still turn up to, so neither finished state belongs here by default.
      // `after_match` is excluded for the same reason as `done` — the match has
      // happened; only the result is outstanding.
      //
      // Deliberately NOT applied to search(), listByGroup() or listJoined(),
      // which still hide `done` alone. Narrowing this one list was the ask; a
      // player looking at their own fixtures or a group's history has more
      // reason to see a match still awaiting its score. Revisit together if
      // the four lists need to agree.
      filter.status = { $nin: FINISHED_STATUSES };
    }

    // Date bounds, built in ONE place so they cannot overwrite each other.
    //
    // `filter.date` was previously ASSIGNED by the from/to block, so an expiry
    // bound written separately would be silently discarded the moment a caller
    // passed ?from= — the two rules would look independent and quietly fight.
    const range: Record<string, Date> = {};

    // Expiry is a DATE rule, deliberately separate from the status exclusion
    // above: an event can be past-dated but still `join` because nobody
    // advanced it, which is the common real case this catches.
    //
    // Defaults to INCLUDING expired events, unlike /events/joined and
    // /events/group/:id which hide them. Not an oversight — flipping the
    // default here would silently drop rows from every existing client's
    // discovery list.
    if (!includeExpired) {
      range.$gte = startOfToday();
    }

    // An explicit ?from= wins over the expiry floor: the caller has named their
    // own window, and Math.max would be surprising in the other direction —
    // asking for last month's events and getting none.
    if (from) range.$gte = new Date(from);
    if (to) range.$lte = new Date(to);

    if (Object.keys(range).length) filter.date = range;

    // Geo narrowing runs as a separate lookup rather than a stage on the event
    // pipeline: $geoNear must be the FIRST stage of its aggregation (spec
    // §5.6), and events hold only a locationId — the coordinates live on
    // Location. So we start from locations, then filter events by the ids.
    if (near) {
      const locationIds = await this.locationIdsNear(near, radius);
      if (!locationIds.length) return [];
      filter.locationId = { $in: locationIds };
    }

    const events = await this.eventModel.find(filter).sort({ date: 1 }).lean();

    // The list now mixes public events with the caller's own, so say which is
    // which — otherwise a client cannot distinguish a private event it may
    // open from a public one it has not joined. Matches GET /events/:id and
    // GET /events/joined, which both carry this flag.
    const joined = new Set(joinedIds.map(String));
    const invited = new Set(roster.invitedIds.map(String));
    return events.map((event) => ({
      ...withIsFull(event),
      joinedByMe: joined.has(String(event._id)),
      invitedByMe: invited.has(String(event._id)),
    }));
  }

  /**
   * Free-text search over public events, soonest first.
   *
   * Separate from `list()` rather than a `?q=` on it, so the two stay easy to
   * reason about: this one is "find me an event by name", that one is "browse
   * with filters". Both apply the same THREE-ARM visibility rule — public, OR
   * joined by the caller, OR belonging to a group the caller is an approved
   * member of. It used to be `isPublic: true` alone, which made a member's
   * own group's private events unfindable by name while the discovery list
   * showed them — the same bug list() had, one endpoint over.
   *
   * Matches `title` and `description` case-insensitively as a substring. No
   * text index: at this scale a regex scan is fine, and a $text index would
   * bring stemming and language config that the caller has not asked for.
   *
   * Expired and `done` events are hidden by default, matching
   * `listByGroup` and `listJoined` — searching is a forward-looking act.
   */
  async search(
    q: string,
    includeExpired = false,
    limit = DEFAULT_PAGE_LIMIT,
    cursor?: string,
    userId?: string,
  ) {
    const term = (q ?? '').trim();
    // An empty regex matches everything; that is a listing, not a search.
    if (!term) return { items: [], nextCursor: null, hasMore: false };

    const rx = new RegExp(escapeRegex(term), 'i');

    // Same three routes to visibility as list() — public, joined, or a group
    // the caller is an approved member of — so the two endpoints agree on
    // what the caller may see and a member can FIND their group's private
    // event by name, not just scroll to it.
    const [joinedIds, memberGroupIds, adminGroupIds] = userId
      ? await Promise.all([
          this.joinedEventIds(userId),
          this.approvedGroupIds(userId),
          this.adminGroupIds(userId),
        ])
      : [[], [], []];
    const visibility: Record<string, unknown>[] = [{ isPublic: true }];
    if (joinedIds.length) visibility.push({ _id: { $in: joinedIds } });
    if (memberGroupIds.length) {
      // Challenge events excluded: plain members cannot FIND the match until
      // they accept their invitation — same rule as list().
      visibility.push({
        groupId: { $in: memberGroupIds },
        type: { $ne: 'challenge' },
      });
    }
    if (adminGroupIds.length) {
      visibility.push({ groupId: { $in: adminGroupIds } });
      visibility.push({ opponentGroupId: { $in: adminGroupIds } });
    }

    // Text match, visibility and (below) the keyset are ALL disjunctions or
    // live alongside them, so each goes in $and — two top-level $or keys
    // would overwrite each other.
    const and: Record<string, unknown>[] = [
      { $or: [{ title: rx }, { description: rx }] },
      visibility.length > 1 ? { $or: visibility } : { isPublic: true },
    ];
    const filter: Record<string, unknown> = { $and: and };

    if (!includeExpired) {
      filter.date = { $gte: startOfToday() };
      // `cancelled` joins `done` here: search is discovery-flavoured, and a
      // called-off fixture is as un-attendable as an archived one. It stays
      // visible in listByGroup and listJoined, where the point is telling the
      // people involved.
      filter.status = { $nin: ['done', 'cancelled'] };
    }

    if (cursor) {
      and.push(keysetFilter(decodeCursor(cursor), 'date'));
    }

    const size = clampLimit(limit);
    const events = await this.eventModel
      .find(filter)
      // _id makes the sort total, so the keyset cannot straddle a shared date.
      .sort({ date: 1, _id: 1 })
      // +1 is the lookahead that answers hasMore without a count query.
      .limit(size + 1)
      .lean();

    const page = toPage(events, size, (row: any) => ({
      d: new Date(row.date).toISOString(),
      i: String(row._id),
    }));
    return { ...page, items: page.items.map(withIsFull) };
  }

  /**
   * Location ids within `radius` metres of `near`, nearest first.
   *
   * `near` is "lat,lng" as the client sends it; GeoJSON wants [lng, lat], so
   * the order is swapped here — getting this backwards is the classic geo bug
   * and silently returns results from the wrong hemisphere.
   */
  private async locationIdsNear(
    near: string,
    radius?: number,
  ): Promise<Types.ObjectId[]> {
    const parts = near.split(',').map((part) => Number(part.trim()));
    if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n))) {
      throw new BadRequestException(
        "near must be 'lat,lng', e.g. near=16.8409,96.1735",
      );
    }
    const [lat, lng] = parts;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw new BadRequestException('near is outside valid coordinate ranges');
    }

    const maxDistance = radius && radius > 0 ? radius : DEFAULT_RADIUS_METRES;
    const rows = await this.locationModel.aggregate<{ _id: Types.ObjectId }>([
      {
        $geoNear: {
          near: { type: 'Point', coordinates: [lng, lat] },
          distanceField: 'distance',
          maxDistance,
          spherical: true,
        },
      },
      { $project: { _id: 1 } },
    ]);

    return rows.map((row) => row._id);
  }

  /**
   * Every event belonging to one group, soonest first.
   *
   * Visibility: an **approved** member of the group sees all of its events,
   * public or private. Anyone else sees only the public ones — the group's
   * existence isn't secret, but its private fixtures are.
   *
   * This is why the endpoint lives here rather than as a `groupId` filter on
   * `GET /events`: that route hard-filters `isPublic: true`, so a private
   * group event could never appear there.
   *
   * `status` optionally narrows to one lifecycle state (e.g. only `join`
   * events for a "what can I sign up for" screen).
   */
  async listByGroup(
    groupId: string,
    userId: string,
    status?: string,
    includeExpired = false,
  ) {
    if (!Types.ObjectId.isValid(groupId)) {
      throw new BadRequestException('Invalid group id');
    }

    const group = await this.groupModel
      .findById(groupId)
      .select('_id isPrivate')
      .lean();
    if (!group) throw new NotFoundException('Group not found');

    const member = await this.memberModel.findOne({
      groupId: new Types.ObjectId(groupId),
      userId: new Types.ObjectId(userId),
      status: 'approved',
    });

    // A non-member may still be on the roster of — or hold a pending
    // invitation to — one of this group's events (e.g. a challenge match
    // where they were invited from the other side). Those events are theirs
    // to see, so they are surfaced alongside the public ones.
    const rosterEventIds = member ? [] : await this.rosterEventIds(userId);

    // A private group hides its whole schedule, not just its private events:
    // being able to see that the group exists (it is searchable) must not also
    // reveal when and where it plays. Approval is the gate — a pending request
    // is not membership.
    //
    // 403 rather than an empty list on purpose. The caller CAN see this group
    // in search, so the honest answer is "join to see this", which also lets
    // the client render a join prompt instead of a misleading "no events yet".
    // A caller who is invited to / joined one of its events is let through,
    // but sees only those events (the isPublic arm is dropped below).
    if (group.isPrivate && !member && !rosterEventIds.length) {
      throw new ForbiddenException(
        'This group is private — join it to see its events',
      );
    }

    const groupOid = new Types.ObjectId(groupId);
    const filter: Record<string, unknown> = {
      // The group's own events, plus challenge matches where this group is
      // the OPPONENT — but only once it has accepted the proposal. A pending
      // or rejected proposal stays off the opponent's schedule (it is
      // reviewed via the challenge flow, not listed as a fixture).
      $or: [
        { groupId: groupOid },
        {
          type: 'challenge',
          opponentGroupId: groupOid,
          proposedStatus: 'accepted',
        },
      ],
    };
    // A public group still hides its individually-private events. Challenge
    // events are always private, so non-members never see the opponent rows
    // — unless they are invited to / on the roster of that specific event.
    if (!member) {
      if (!rosterEventIds.length) {
        filter.isPublic = true;
      } else {
        const visible: Record<string, unknown>[] = [
          { _id: { $in: rosterEventIds } },
        ];
        if (!group.isPrivate) visible.push({ isPublic: true });
        // $and so this disjunction does not overwrite the group-scope $or.
        filter.$and = [{ $or: visible }];
      }
    }

    if (status !== undefined) {
      if (!isEventStatus(status)) {
        throw new BadRequestException(`Unknown status '${status}'`);
      }
      filter.status = status;
    }

    // Hide expired events by default: a group screen is about what is coming
    // up, and past fixtures otherwise accumulate at the top of the list
    // forever. `done` is excluded regardless of date — an archived event is
    // finished even if its date has not passed. Pass includeExpired=true for
    // the history view.
    if (!includeExpired) {
      filter.date = { $gte: startOfToday() };
      // Only add the status exclusion when the caller has not pinned a status;
      // an explicit ?status=done must still return those events.
      if (status === undefined) filter.status = { $ne: 'done' };
    }

    const events = await this.eventModel.find(filter).sort({ date: 1 }).lean();
    return events.map(withIsFull);
  }

  /**
   * Every event the CALLER has joined, soonest first.
   *
   * Deliberately not derived from `GET /events`: that route hard-filters
   * `isPublic: true`, so a private group's event you joined would never appear.
   * Membership in the event is the only gate here — if you are on the roster,
   * you can see it, group member or not.
   *
   * Also distinct from the profile's `matchHistory`, which is newest-first,
   * carries a narrow projection, and is suppressed by
   * `privacy.showMatchHistory` — a privacy control that makes no sense applied
   * to your own list.
   */
  async listJoined(userId: string, status?: string, includeExpired = false) {
    // Joined AND pending-invitation rows (2026-11-24): an event the caller was
    // invited to shows on their Home list straight away, rather than only
    // under the group's detail page. Each row is tagged so the client can
    // tell "you're in" from "you're invited — accept or decline".
    const { joinedIds, invitedIds } = await this.myRoster(userId);

    // No $in against an empty array.
    if (!joinedIds.length && !invitedIds.length) return [];

    const filter: Record<string, unknown> = {
      _id: { $in: [...joinedIds, ...invitedIds] },
    };

    if (status !== undefined) {
      if (!isEventStatus(status)) {
        throw new BadRequestException(`Unknown status '${status}'`);
      }
      // An explicit ask wins, `done` included — that is the history screen.
      filter.status = status;
    } else {
      // This is the ONGOING list, so a finished event is never in it. Unlike
      // the date rule below, `includeExpired` does not lift this: asking for
      // past dates is asking for older fixtures, not for completed events.
      // Reaching a done event at all takes an explicit `?status=done`.
      filter.status = { $ne: 'done' };
    }

    // `includeExpired` is purely about DATES. Same rule as listByGroup, so the
    // two lists agree on what "expired" means.
    if (!includeExpired) {
      filter.date = { $gte: startOfToday() };
    }

    const events = await this.eventModel.find(filter).sort({ date: 1 }).lean();
    // Every row came from the caller's own roster: it is either joined or a
    // pending invitation, never both (one EventPlayer row per user/event).
    const invited = new Set(invitedIds.map(String));
    return events.map((event) => {
      const isInvited = invited.has(String(event._id));
      return {
        ...withIsFull(event),
        joinedByMe: !isInvited,
        invitedByMe: isInvited,
      };
    });
  }

  async create(
    userId: string,
    dto: CreateEventDto,
    // Group challenge matches are exempt from the weekly plan cap
    // (2026-11-24) — only createChallengeEvent passes this.
    opts: { skipPlanLimit?: boolean } = {},
  ): Promise<EventDocument> {
    if (dto.groupId) {
      const member = await this.memberModel.findOne({
        groupId: new Types.ObjectId(dto.groupId),
        userId: new Types.ObjectId(userId),
        status: 'approved',
        role: { $in: ['owner', 'admin'] },
      });
      if (!member)
        throw new ForbiddenException(
          'Only group owner or admin can create events',
        );
    }
    // Destructure locationId out so the raw string is never spread onto the
    // model (Mongoose's loose create() typing would not flag the mismatch).
    const { locationId: dtoLocationId, templateId, ...rest } = dto;

    // A template fills fields the caller OMITTED — it never overrides what was
    // sent (spec §5.2). Applied before the location permission check so a
    // template-supplied ground is authorised the same as an explicit one.
    let locationId = dtoLocationId;
    if (templateId) {
      const template = await this.templateModel.findById(templateId).lean();
      if (!template) throw new NotFoundException('Template not found');
      if (template.ownerId.toString() !== userId) {
        throw new ForbiddenException('You can only use your own templates');
      }

      // `date` is deliberately absent even though templates store one: it is
      // REQUIRED on this endpoint, so the caller always supplies the real
      // instant and a fill (omitted fields only) could never apply.
      // `teamCount` was removed from templates on 2026-09-19 — the event
      // schema's own default applies.
      const FILLABLE = [
        'title',
        'description',
        'maxPlayers',
        'sportType',
        'subType',
        'skillLevel',
        'price',
        'additionalPrice',
        'takeAdditionalPrice',
        'isAllowExtraPlayer',
        'duration',
        'registrationClosingDuration',
        'isPublic',
      ] as const;
      const target = rest as Record<string, unknown>;
      for (const key of FILLABLE) {
        const fromTemplate = template[key];
        // Only fill what the caller omitted, and only from a field the
        // template actually set — a null column means "no default here".
        if (
          target[key] === undefined &&
          fromTemplate !== null &&
          fromTemplate !== undefined
        ) {
          target[key] = fromTemplate;
        }
      }
      if (!locationId && template.locationId) {
        locationId = template.locationId.toString();
      }
      if (!rest.groupId && template.groupId) {
        rest.groupId = template.groupId.toString();
      }
    }

    // A group event does not choose its sport: it always carries its GROUP's
    // sportType. Resolved AFTER the template fill, because both the sportType
    // and the groupId can arrive from the template.
    //
    // A conflicting value is rejected rather than silently overridden — the
    // caller who sent it believes it took effect. Sending the matching value
    // (or nothing) is fine.
    if (rest.groupId) {
      const group = await this.groupModel
        .findById(rest.groupId)
        .select('sportType')
        .lean();
      if (!group) throw new NotFoundException('Group not found');
      if (group.sportType) {
        if (
          rest.sportType !== undefined &&
          rest.sportType !== group.sportType
        ) {
          throw new BadRequestException(
            `A group event's sportType is always its group's ` +
              `('${group.sportType}') — omit sportType or send that value`,
          );
        }
        rest.sportType = group.sportType;
      }
      // A group with no sportType (created before the field, or never set)
      // cannot impose one; the event's own value applies, checked below.
    }

    // One check covers both fields: the RESOLVED sport must exist in the
    // `sporttypes` collection, and `subType` must be one of that row's
    // formats. Resolved because `sportType` defaults to 'football' when
    // omitted, so `{ subType: 'stadium' }` alone is valid — and a subType on
    // a sport with no formats (anything but football today) is rejected
    // rather than silently dropped: a stored-but-meaningless value is worse
    // than an error that says so.
    // `rest.subType`, not `dto.subType`: the format can arrive from the
    // template fill above, and a filled-but-invalid pairing (say a template's
    // 'stadium' landing on a padel group's event) must fail the same way an
    // explicit one does.
    await this.sportTypesService.assertValid(
      rest.sportType ?? 'football',
      rest.subType,
    );

    // Plan gate: how many events this CREATOR already has scheduled in the
    // calendar week (UTC, Monday-start) of the NEW event's date. Metered on
    // the event's date rather than the moment of creation, so the limit is on
    // how full a week gets — see PlanLimits.maxEventsPerWeek. Deleting an
    // event frees its slot; a done event still occupies one, since it was
    // played that week.
    //
    // Group CHALLENGE events are unlimited (2026-11-24): they skip this gate
    // and are not counted against it either, so scheduling matches never
    // eats into a creator's normal-event allowance.
    if (!opts.skipPlanLimit) {
      const limits = await this.plansService.limitsFor(userId);
      const { start: weekStart, end: weekEnd } = weekOf(new Date(dto.date));
      const scheduled = await this.eventModel.countDocuments({
        createdBy: new Types.ObjectId(userId),
        date: { $gte: weekStart, $lt: weekEnd },
        // A cancelled event frees its slot, same as a deleted one: the week
        // was not used. A `done` event still counts — it was played that week.
        status: { $ne: 'cancelled' },
        type: { $ne: 'challenge' },
      });
      if (scheduled >= limits.maxEventsPerWeek) {
        throw new BadRequestException(
          `Your plan allows at most ${limits.maxEventsPerWeek} events per ` +
            "week — pick a different week or delete one of that week's events",
        );
      }
    }

    if (locationId) {
      // assertCanEdit, not assertOwnedBy: a group's owner/admin/captain may
      // attach the group's own ground even if someone else created the row
      // (spec §4.6). assertOwnedBy rejected exactly that case.
      await this.locationsService.assertCanEdit(locationId, userId);
    }
    const event = await this.eventModel.create({
      ...rest,
      date: new Date(dto.date),
      startTime: dto.startTime ? new Date(dto.startTime) : null,
      endTime: dto.endTime ? new Date(dto.endTime) : null,
      groupId: rest.groupId ? new Types.ObjectId(rest.groupId) : null,
      locationId: locationId ? new Types.ObjectId(locationId) : null,
      templateId: templateId ? new Types.ObjectId(templateId) : null,
      createdBy: new Types.ObjectId(userId),
    });

    await this.notifyGroupOfNewEvent(event, userId);
    return event;
  }

  /**
   * Tells the joined roster the event moved through `PATCH /:id/status`.
   *
   * Addressed to the people PLAYING, not to the group: someone who never
   * joined has no stake in the line-up or the kick-off. The organizer who made
   * the move is excluded — being told about your own action is noise.
   *
   * Guests are excluded, unavoidably rather than by choice — a guest has no
   * account, so no device token and no notification row. Their sponsor is the
   * contact, which is one more reason the sponsor relationship is load-bearing.
   *
   * `cancelled` never reaches here (it has its own endpoint and message).
   */
  private async notifyRosterOfStatus(
    event: EventDocument,
    from: string,
    actorId: string,
  ): Promise<void> {
    const message = statusChangeMessage(event.title, from, event.status);
    if (!message) return;

    try {
      const playerIds = (await this.joinedPlayerIds(String(event._id))).filter(
        (id) => id !== actorId,
      );

      await this.notificationsService.notifyUsers(playerIds, {
        ...message,
        type: 'event',
        refId: String(event._id),
      });
    } catch (err) {
      this.logger.error(`Failed to announce ${event.status}: ${err}`);
    }
  }

  /**
   * Tells a group its new event exists.
   *
   * Only for group events — a standalone event has no audience to announce it
   * to, so this is a no-op there rather than a special case at the call site.
   *
   * Recipients are the group's **approved** members, minus the creator: they
   * just made it, and being told about your own action is noise. Pending
   * requesters are excluded on the same reasoning as everywhere else on this
   * branch — approval is what grants visibility, and a private group's event
   * must not leak to someone still waiting.
   *
   * Awaited but never allowed to throw. `notifyUsers` swallows its own
   * failures, and this method guards the audience query too, so a notification
   * problem cannot turn a successful `POST /events` into a 500.
   */
  private async notifyGroupOfNewEvent(
    event: EventDocument,
    creatorId: string,
  ): Promise<void> {
    if (!event.groupId) return;

    try {
      const members = await this.memberModel
        .find({ groupId: event.groupId, status: 'approved' })
        .select('userId')
        .lean();

      const recipients = members
        .map((member) => String(member.userId))
        .filter((id) => id !== creatorId);

      await this.notificationsService.notifyUsers(recipients, {
        title: 'New event',
        body: `${event.title} — ${new Date(event.date).toDateString()}`,
        type: 'event',
        refId: String(event._id),
      });
    } catch (err) {
      this.logger.error(`Failed to announce new event: ${err}`);
    }
  }

  /**
   * Event detail, with the owning group's rules and branding attached.
   *
   * `groupRules` is a read-only projection — the rules live on the Group and are
   * edited via PATCH /groups/:id. Always a string (never null) so the client can
   * render it unconditionally; `''` for events with no group.
   *
   * `group` carries the group's `_id`, `name`, `logo` and `wallpaper` so a
   * detail header renders without a second call to the groups API. It is `null`
   * for a standalone event, where the absence is the meaningful answer.
   *
   * Both are read-only projections, and both come from ONE group query — the
   * branding fields were added to the projection that already fetched `rules`.
   */
  async findById(eventId: string, userId?: string) {
    // Validate before Mongoose casts: a malformed id otherwise throws a raw
    // BSONError and surfaces as a 500. Notably this is what a mistyped static
    // segment hits — `/events/mine` falls through to `@Get(':id')` and should
    // read as "no such event", not as a server fault.
    if (!Types.ObjectId.isValid(eventId)) {
      throw new NotFoundException('Event not found');
    }

    const event = await this.eventModel.findById(eventId).lean();
    if (!event) throw new NotFoundException('Event not found');

    // `groupRules` is free text now (was string[]) — always a string, never
    // null, so the client can render it unconditionally.
    let groupRules = '';
    // The caller's role in the owning group, so the client can decide what to
    // show without a second call to the groups API. null for a non-member, and
    // for events with no group.
    let userRole: string | null = null;
    // The owning group's identity and branding, so a detail screen renders the
    // group's name and imagery without a second call to the groups API. `null`
    // for a standalone event — the absence is meaningful, unlike `groupRules`
    // which flattens to '' because it is always renderable.
    //
    // Deliberately NOT the whole group document: `logoFileId` and
    // `wallpaperFileId` are internal ImageKit handles, and the members list and
    // rules have their own endpoints. Only what a header needs.
    let group: {
      _id: unknown;
      name: string;
      logo: string | null;
      wallpaper: string | null;
    } | null = null;

    // Whether the CALLER is the owning group's cashier — the one who reviews
    // this event's payments. Always false for standalone events: they have no
    // cashier (the creator reviews there, which `createdBy` already answers).
    let isCashier = false;

    if (event.groupId) {
      // One query for all three: the rules projection was already here, so
      // the branding fields and cashier seat ride along rather than costing
      // more round trips.
      const groupDoc = await this.groupModel
        .findById(event.groupId)
        .select('rules name logo wallpaper cashierId')
        .lean();
      groupRules = (groupDoc as { rules?: string } | null)?.rules ?? '';
      isCashier =
        !!userId &&
        (
          groupDoc as { cashierId?: Types.ObjectId | null } | null
        )?.cashierId?.toString() === userId;

      if (groupDoc) {
        const g = groupDoc as {
          _id: unknown;
          name?: string;
          logo?: string;
          wallpaper?: string;
        };
        group = {
          _id: g._id,
          name: g.name ?? '',
          // null rather than '' — an unset image is absent, not empty, and a
          // client checking `if (logo)` behaves the same either way while
          // `null` reads correctly in a typed model.
          logo: g.logo ?? null,
          wallpaper: g.wallpaper ?? null,
        };
      }

      if (userId) {
        // Query the member row directly rather than via getMemberRole: that
        // helper filters to approved rows, so it cannot report a pending one.
        const member = await this.memberModel
          .findOne({
            groupId: event.groupId,
            userId: new Types.ObjectId(userId),
          })
          .select('role status')
          .lean();
        // Only an APPROVED member has an effective role; a pending request
        // stores role 'member' but confers nothing.
        userRole = member?.status === 'approved' ? (member.role ?? null) : null;
      }
    }

    // Location as an embedded object rather than a bare id, so a detail screen
    // renders the venue without a second request.
    const location = event.locationId
      ? await this.locationModel
          .findById(event.locationId)
          .select('name lat lng url address city country geo')
          .lean()
      : null;

    const teams = await this.teamModel
      .find({ eventId: event._id })
      .populate('players', 'name profileImage')
      .sort({ name: 1 })
      .lean();

    // Standings ride along on detail so the client renders the table without a
    // second round trip. Empty until fixtures exist, and derived either way.
    // Keyed off the loaded event's own _id rather than re-casting the caller's
    // string — that one is already known good, having just matched.
    const matches = await this.matchModel
      .find({ eventId: event._id })
      .sort({ matchNumber: 1 })
      .lean();
    const teamNames = [...new Set(matches.flatMap((m) => [m.teamA, m.teamB]))];

    // Whether the caller may see the PROPOSAL fields of a challenge event —
    // owner/admin of either side, or the creator. The negotiation is the
    // admins' business; a player only ever sees the finished arrangement.
    let seesProposal = event.type !== 'challenge';
    if (!seesProposal && userId) {
      if (event.createdBy?.toString() === userId) {
        seesProposal = true;
      } else {
        const sides = [event.groupId, event.opponentGroupId].filter(Boolean);
        const adminRow = sides.length
          ? await this.memberModel.findOne({
              groupId: { $in: sides },
              userId: new Types.ObjectId(userId),
              status: 'approved',
              role: { $in: ['owner', 'admin'] },
            })
          : null;
        seesProposal = !!adminRow;
      }
    }

    let likedByMe = false;
    // Whether the CALLER is on the roster. `joinedCount` says how many people
    // joined, and `userRole` reports the caller's GROUP role — neither answers
    // "am I in?", so a group owner who never joined still showed `owner` with
    // no way to tell they were not playing.
    let joinedByMe = false;
    let waitlistPosition: number | null = null;
    const waitlistCount = await this.playerModel.countDocuments({
      eventId: event._id,
      status: 'waitlisted',
    });
    if (userId && waitlistCount > 0) {
      waitlistPosition = await this.waitlistPosition(event._id, userId);
    }
    if (userId) {
      const [liked, player] = await Promise.all([
        this.likeModel.exists({
          // event._id, not a re-cast of the caller's string: the loaded
          // document's id is already known good.
          eventId: event._id,
          userId: new Types.ObjectId(userId),
        }),
        // status: 'joined' matters — a cancelled row still exists, and
        // reactivation reuses it, so its presence alone is not membership.
        this.playerModel.exists({
          eventId: event._id,
          userId: new Types.ObjectId(userId),
          status: 'joined',
        }),
      ]);
      likedByMe = !!liked;
      joinedByMe = !!player;
    }

    const payload: Record<string, unknown> = { ...withIsFull(event) };
    if (!seesProposal) {
      delete payload.proposedStatus;
      delete payload.proposalRejectReason;
      delete payload.proposalRejectLocationId;
      delete payload.proposalRejectDatetime;
    }

    return {
      ...payload,
      groupRules,
      // Resolved group identity + branding (name, logo, wallpaper); null for a
      // standalone event. `groupId` stays for clients that only need the id.
      group,
      // The caller's group role, so a detail screen can gate its own controls.
      userRole,
      // Resolved venue object; `locationId` stays for clients that only need it.
      location,
      teams,
      // Fixtures now live in their own collection, so detail attaches them
      // explicitly — the field is no longer on the event document.
      matches,
      standings: computeStandings(matches, teamNames),
      likedByMe,
      joinedByMe,
      // Waitlist (2026-12-11): queue length, and the caller's 1-based place
      // in it (null when not waiting).
      waitlistCount,
      waitlistedByMe: waitlistPosition !== null,
      waitlistPosition,
      // Whether the caller is the parent group's cashier, so the client can
      // show payment-review controls without calling the groups API.
      isCashier,
    };
  }

  async join(eventId: string, userId: string) {
    // A challenge roster is CURATED: the two sides' admins assign players
    // from their own groups, so self-join (and the invite link) is closed.
    const gate = await this.eventModel.findById(eventId).select('type').lean();
    if (!gate) throw new NotFoundException('Event not found');
    if (gate.type === 'challenge') {
      throw new BadRequestException(
        "A challenge event's roster is assigned by the group admins — you cannot join it yourself",
      );
    }

    // Check existing player record first
    const existing = await this.playerModel.findOne({
      eventId: new Types.ObjectId(eventId),
      userId: new Types.ObjectId(userId),
    });
    if (existing && existing.status === 'joined')
      throw new ConflictException('Already joined');
    if (existing && existing.status === 'waitlisted')
      throw new ConflictException('Already on the waitlist');

    // Atomic capacity check: only increment while registration is open and
    // there is room. Unchanged from the pre-lifecycle version except that the
    // status condition is now 'join' — the race guard is the $expr, not the
    // read above.
    const updatedEvent = await this.eventModel.findOneAndUpdate(
      {
        _id: eventId,
        status: 'join',
        $expr: { $lt: ['$joinedCount', '$maxPlayers'] },
      },
      { $inc: { joinedCount: 1 } },
      { new: true },
    );
    if (!updatedEvent) {
      const event = await this.eventModel.findById(eventId).lean();
      if (!event) throw new NotFoundException('Event not found');
      if (!canJoin(event.status)) {
        throw new BadRequestException('Event is not open for joining');
      }
      // Full, with a real cap: queue the caller instead of refusing them.
      // (A null cap cannot be "full" by intent — the $expr just cannot
      // compare against null — so that stays the old error.)
      if (event.maxPlayers == null) {
        throw new BadRequestException('Event is full');
      }
      return this.addToWaitlist(eventId, userId, existing);
    }

    // Create or reactivate player record
    if (existing && existing.status === 'cancelled') {
      existing.status = 'joined';
      existing.joinedAt = new Date();
      // A rejoin is a fresh registration: an arrival recorded before they
      // left must not carry over, or they would be charged as present
      // without scanning in again.
      existing.checkInTime = null;
      existing.checkedInBy = null;
      await existing.save();
    } else {
      await this.playerModel.create({
        eventId: new Types.ObjectId(eventId),
        userId: new Types.ObjectId(userId),
        joinedAt: new Date(),
        status: 'joined',
      });
    }

    // No status flip at capacity: `full` is gone and `isFull` is derived from
    // joinedCount >= maxPlayers on read.
    return { message: 'Joined event successfully' };
  }

  async leave(eventId: string, userId: string) {
    // Gate on the lifecycle BEFORE cancelling a roster row: once teams are
    // being assigned, a silent departure would leave the fixtures wrong.
    const event = await this.eventModel.findById(eventId).lean();
    if (!event) throw new NotFoundException('Event not found');
    if (event.type === 'challenge') {
      throw new BadRequestException(
        "A challenge event's roster is assigned by the group admins — ask your admin to unassign you",
      );
    }

    // One lookup for both kinds of membership. Leaving the WAITLIST is always
    // allowed — it holds no spot, so nothing downstream (teams, fixtures)
    // depends on it. Leaving the ROSTER is gated on the lifecycle.
    const player = await this.playerModel.findOne({
      eventId: new Types.ObjectId(eventId),
      userId: new Types.ObjectId(userId),
      status: { $in: ['joined', 'waitlisted'] },
    });
    if (player?.status === 'waitlisted') {
      player.status = 'cancelled';
      player.waitlistedAt = null;
      await player.save();
      return { message: 'Left the waitlist', guestsRemoved: 0 };
    }

    if (!canLeave(event.status)) {
      throw new BadRequestException(
        'Registration has closed for this event; ask the organizer to reopen it',
      );
    }

    if (!player) throw new NotFoundException('You have not joined this event');

    player.status = 'cancelled';
    await player.save();

    // Decrement only. There is no status to reopen now that `full` is gone,
    // and the $gt guard keeps a double-leave from driving the count negative.
    await this.eventModel.findOneAndUpdate(
      { _id: eventId, status: 'join', joinedCount: { $gt: 0 } },
      { $inc: { joinedCount: -1 } },
    );

    // A guest is somebody's plus-one, so they go when their sponsor goes.
    const guestsRemoved = await this.cascadeGuestsOfSponsor(eventId, userId);

    // The freed spot(s) go to the head of the waitlist.
    await this.promoteFromWaitlist(eventId);

    return {
      message: 'Left event successfully',
      // Surfaced so the client can say "you and your 2 guests left" rather
      // than silently dropping people the member added.
      guestsRemoved,
    };
  }

  /**
   * `POST /events/:id/join-anonymous` — a walk-in with no account joins a
   * PUBLIC event under just a name (2026-10-14).
   *
   * Anonymous, not a guest: nobody sponsors them and nothing needs approval
   * — the event being public IS the invitation. The row has no `userId`, so
   * downstream they travel the guest rails (`team.guests`, roster-row ids).
   *
   * Same atomic capacity guard as `join()`: status must be `join` and the
   * roster under `maxPlayers`, checked and incremented in one update so two
   * walk-ins cannot both take the last slot. Public events always carry a
   * numeric cap (the schema default), so the null-cap case cannot arise here.
   *
   * No identity means no dedupe and no self-leave: the same name may join
   * twice (two Aungs exist), and removal is the organizer's call
   * (`DELETE /events/:id/anonymous/:playerId`).
   */
  async joinAnonymous(eventId: string, dto: JoinAnonymousDto) {
    if (!Types.ObjectId.isValid(eventId)) {
      throw new NotFoundException('Event not found');
    }
    const event = await this.eventModel
      .findById(eventId)
      .select('isPublic type')
      .lean();
    if (!event) throw new NotFoundException('Event not found');
    if (!event.isPublic) {
      throw new BadRequestException(
        'Only public events accept anonymous players',
      );
    }

    const updated = await this.eventModel.findOneAndUpdate(
      {
        _id: new Types.ObjectId(eventId),
        status: 'join',
        $expr: { $lt: ['$joinedCount', '$maxPlayers'] },
      },
      { $inc: { joinedCount: 1 } },
      { new: true },
    );
    if (!updated) {
      const current = await this.eventModel.findById(eventId).lean();
      throw new BadRequestException(
        !canJoin(current?.status)
          ? 'Event is not open for joining'
          : 'Event is full',
      );
    }

    const row = await this.playerModel.create({
      eventId: new Types.ObjectId(eventId),
      guestName: dto.name.trim(),
      type: 'anonymous',
      status: 'joined',
      joinedAt: new Date(),
    });

    return {
      message: 'Joined event successfully',
      // The device can keep this to show "you are on the roster" — it is the
      // only handle an accountless player has.
      playerId: String(row._id),
      name: row.guestName,
    };
  }

  /**
   * The organizer removes an anonymous row — the only exit it has, since an
   * accountless player cannot authenticate a self-leave.
   */
  async removeAnonymous(
    eventId: string,
    requesterId: string,
    playerId: string,
  ) {
    await this.assertOrganizer(eventId, requesterId);
    if (!Types.ObjectId.isValid(playerId)) {
      throw new BadRequestException('Invalid player id');
    }

    const row = await this.playerModel.findOne({
      _id: new Types.ObjectId(playerId),
      eventId: new Types.ObjectId(eventId),
      type: 'anonymous',
      status: 'joined',
    });
    if (!row) {
      throw new NotFoundException('Anonymous player not found for this event');
    }

    row.status = 'cancelled';
    await row.save();
    await this.eventModel.findOneAndUpdate(
      { _id: new Types.ObjectId(eventId), joinedCount: { $gt: 0 } },
      { $inc: { joinedCount: -1 } },
    );
    await this.promoteFromWaitlist(eventId);

    return { message: 'Anonymous player removed' };
  }

  /**
   * Organizer removes another player from the event.
   *
   * The mirror of `leave`, with the caller and the subject separated: the
   * organizer is authorised from `requesterId`, and the roster row is found by
   * `targetUserId`. Conflating the two would remove the organizer instead of
   * the player they picked, so there is a test pinning which id is queried.
   *
   * Gated to `join`, exactly like self-leave. Past that point teams and
   * fixtures reference the roster, and pulling a player out from under them
   * would leave a team short and the fixture list wrong with no repair step.
   * An organizer who needs to remove someone later can reopen registration
   * first (`preparation -> join`), which the transition table already allows.
   *
   * Cancels rather than deletes, matching `leave`, so the row can be
   * reactivated if the player rejoins.
   */
  async removePlayer(
    eventId: string,
    requesterId: string,
    targetUserId: string,
  ) {
    const event = await this.assertOrganizer(eventId, requesterId);

    if (!canLeave(event.status)) {
      throw new BadRequestException(
        'Registration has closed for this event; reopen it before removing players',
      );
    }

    const player = await this.playerModel.findOne({
      eventId: new Types.ObjectId(eventId),
      userId: new Types.ObjectId(targetUserId),
      status: 'joined',
    });
    if (!player) {
      throw new NotFoundException('That user has not joined this event');
    }

    player.status = 'cancelled';
    await player.save();
    if (player.groupId) await this.clearSideReady(event, player.groupId);

    // Same guarded decrement as `leave`: the $gt keeps a double-removal from
    // driving the count negative.
    await this.eventModel.findOneAndUpdate(
      { _id: eventId, status: 'join', joinedCount: { $gt: 0 } },
      { $inc: { joinedCount: -1 } },
    );

    const guestsRemoved = await this.cascadeGuestsOfSponsor(
      eventId,
      targetUserId,
    );
    await this.promoteFromWaitlist(eventId);

    return { message: 'Player removed from event', guestsRemoved };
  }

  // --- Check-in & attendance (see ./check-in.ts) --------------------------

  /** The event, 404 if missing, 400 unless it uses check-in. */
  private async loadCheckInEvent(eventId: string) {
    if (!Types.ObjectId.isValid(eventId)) {
      throw new BadRequestException('Invalid event id');
    }
    const event = await this.eventModel
      .findById(eventId)
      .select('type status date checkInEnabled')
      .lean();
    if (!event) throw new NotFoundException('Event not found');
    if (!usesCheckIn(event)) {
      throw new BadRequestException('Check-in is not enabled for this event');
    }
    return event;
  }

  /** The roster row as returned by `GET /events/:id/players`. */
  private checkInView(row: {
    _id: unknown;
    userId?: unknown;
    type?: string;
    guestName?: string;
    checkInTime?: Date | null;
    checkedInBy?: unknown;
  }) {
    return {
      playerId: String(row._id),
      userId: row.userId ? String(row.userId) : null,
      type: row.type ?? 'registered',
      guestName: row.guestName ?? null,
      checkedIn: !!row.checkInTime,
      checkInTime: row.checkInTime ?? null,
      checkedInBy: row.checkedInBy ? String(row.checkedInBy) : null,
    };
  }

  /**
   * `POST /events/:id/check-in` — the caller scanned the venue QR. Only a
   * player on the roster, only while self check-in is open (two hours before
   * kick-off until the match ends). Idempotent: checking in twice keeps the
   * first time.
   */
  async checkInSelf(eventId: string, userId: string) {
    const event = await this.loadCheckInEvent(eventId);
    if (!selfCheckInOpen(event)) {
      throw new BadRequestException(
        event.status === 'join'
          ? 'Check-in opens 2 hours before kick-off'
          : 'Check-in is closed for this event',
      );
    }

    const player = await this.playerModel.findOne({
      eventId: new Types.ObjectId(eventId),
      userId: new Types.ObjectId(userId),
      status: 'joined',
      approval: PLAYABLE_APPROVAL,
    });
    if (!player) {
      throw new ForbiddenException('You have not joined this event');
    }

    if (!player.checkInTime) {
      player.checkInTime = new Date();
      player.checkedInBy = new Types.ObjectId(userId);
      await player.save();
    }
    return this.checkInView(player.toObject());
  }

  /**
   * `PUT|DELETE /events/:id/players/:playerId/check-in` — the organizer ticks
   * or unticks a player. `playerId` is the player's USER id, or the roster
   * row id for a guest / anonymous player (who has no user). Allowed while
   * check-in is open, including `after_match` so the list can be corrected
   * before anyone is charged.
   */
  async setPlayerCheckIn(
    eventId: string,
    requesterId: string,
    playerId: string,
    checkedIn: boolean,
  ) {
    await this.assertOrganizer(eventId, requesterId);
    const event = await this.loadCheckInEvent(eventId);
    if (!checkInOpen(event)) {
      throw new BadRequestException(
        event.status === 'join'
          ? 'Check-in opens 2 hours before kick-off'
          : 'Check-in is closed for this event',
      );
    }
    if (!Types.ObjectId.isValid(playerId)) {
      throw new BadRequestException('Invalid player id');
    }

    const pid = new Types.ObjectId(playerId);
    const player = await this.playerModel.findOne({
      eventId: new Types.ObjectId(eventId),
      status: 'joined',
      approval: PLAYABLE_APPROVAL,
      $or: [{ userId: pid }, { _id: pid }],
    });
    if (!player) {
      throw new NotFoundException('That player is not on this event');
    }

    if (checkedIn && !player.checkInTime) {
      player.checkInTime = new Date();
      player.checkedInBy = new Types.ObjectId(requesterId);
      await player.save();
    } else if (!checkedIn && player.checkInTime) {
      player.checkInTime = null;
      player.checkedInBy = null;
      await player.save();
    }
    return this.checkInView(player.toObject());
  }

  /**
   * Advance the lifecycle. Organizer-gated and validated against the pure
   * transition table — every rejection path is exercised in the unit tests.
   */
  async setStatus(eventId: string, userId: string, to: string) {
    const event = await this.assertOrganizer(eventId, userId);
    // A challenge match that is still only proposed has no lifecycle to run.
    this.assertProposalAccepted(event);

    if (!isEventStatus(to)) {
      throw new BadRequestException(`Unknown status '${to}'`);
    }
    // Cancellation is a legal TRANSITION but not through this endpoint: it
    // must carry the reason players see, and this body has nowhere to put
    // one. Rejected loudly rather than allowed reasonless.
    if (to === 'cancelled') {
      throw new BadRequestException(
        'Use POST /events/:id/cancel to cancel an event — it requires the reason players will see',
      );
    }
    // Sport-aware: a sport with `matchProvided` runs the six-state table, one
    // without skips `preparation` — so e.g. join -> preparation on such an
    // event lands here, not in the isEventStatus check above (it IS a status,
    // just not a reachable one for that sport).
    const matchProvided = await this.matchProvidedFor(event);
    if (!canTransition(event.status, to, matchProvided, event.type)) {
      throw new ConflictException(
        `Cannot move a ${event.sportType ?? 'football'} event from ` +
          `'${event.status}' to '${to}'`,
      );
    }

    // A challenge enters ready_to_play only through POST /events/:id/side/ready
    // — when BOTH sides have declared their squads final. A single organizer
    // could otherwise kick the match into its build stage alone.
    if (
      event.type === 'challenge' &&
      event.status === 'join' &&
      to === 'ready_to_play'
    ) {
      throw new BadRequestException(
        'A challenge event moves to ready_to_play once BOTH groups mark ' +
          'themselves ready — use POST /events/:id/side/ready',
      );
    }

    const from = event.status;
    event.status = to;
    // Back to join: the squads are open again, so neither side is ready any
    // more. The side teams STAY — they live for the whole match — and are
    // re-synced to the roster below.
    const revertedChallenge =
      event.type === 'challenge' && from === 'ready_to_play' && to === 'join';
    if (revertedChallenge) {
      event.hostReadyAt = null;
      event.opponentReadyAt = null;
    }
    await event.save();
    if (revertedChallenge) await this.ensureChallengeTeamsSafely(event);
    // Reopening registration (preparation -> join) may expose free spots
    // that freed up while registration was closed.
    if (to === 'join') await this.promoteFromWaitlist(event._id);

    // Every lifecycle move is announced to the people actually playing. The
    // message depends on direction as well as target: a revert out of
    // ready_to_play must retract "teams are ready", not repeat it.
    await this.notifyRosterOfStatus(event, from, userId);

    // Archive the team chats on the way into `done` (spec §4.1). Archived
    // rooms stay readable — this closes them to new messages, not to history.
    if (to === 'done') {
      await this.teamChatModel.updateMany(
        { eventId: event._id },
        { $set: { archived: true } },
      );
      // A challenge match is final once it is archived — the winning group
      // gets its Group Challenge award.
      await this.awardChallengeWinner(event);
    }

    return event.toJSON();
  }

  /**
   * Cancel the event — `POST /events/:id/cancel`.
   *
   * Its own endpoint rather than a `setStatus` target because cancellation
   * carries data (the reason players see) and side effects (roster
   * notification, chat archival) that a generic transition does not. Same
   * authority as every lifecycle move: organizer only, and the sport-aware
   * transition table decides from where — any state up to and including
   * `playing`; a played match (`after_match`/`done`) can no longer be
   * cancelled, and cancelling twice is rejected like any self-transition.
   *
   * Cancel, not delete: the event stays readable with its reason, so players
   * see WHY instead of watching it vanish. Deleting remains possible while
   * canModify allows it, but once anyone has joined, this is the right verb.
   */
  async cancel(eventId: string, userId: string, dto: CancelEventDto) {
    const event = await this.assertOrganizer(eventId, userId);
    const matchProvided = await this.matchProvidedFor(event);
    if (!canTransition(event.status, 'cancelled', matchProvided, event.type)) {
      throw new BadRequestException(
        event.status === 'cancelled'
          ? 'This event is already cancelled'
          : `A '${event.status}' event can no longer be cancelled`,
      );
    }

    // Recorded BEFORE the overwrite, so restore() can put the event back
    // where it was rather than resetting it to registration.
    event.statusBeforeCancel = event.status;
    event.status = 'cancelled';
    event.cancelReason = dto.reason;
    event.cancelledAt = new Date();
    event.cancelledBy = new Types.ObjectId(userId);
    await event.save();

    // Same closure as `done`: the fixture is over, the rooms stay readable.
    await this.teamChatModel.updateMany(
      { eventId: event._id },
      { $set: { archived: true } },
    );

    await this.notifyRosterCancelled(event);
    return event.toJSON();
  }

  /**
   * Tells the joined roster the event is off, and why.
   *
   * Addressed to the people PLAYING, same as the ready-to-play announcement —
   * and of everything this API sends, this is the one that most needs to
   * reach a phone in a pocket: someone is about to travel to a match that
   * will not happen. The reason is the body, so the push alone answers "why".
   */
  private async notifyRosterCancelled(event: EventDocument): Promise<void> {
    try {
      const playerIds = await this.joinedPlayerIds(String(event._id));

      await this.notificationsService.notifyUsers(playerIds, {
        title: `${event.title} is cancelled`,
        body: event.cancelReason ?? 'The organizer cancelled this event.',
        type: 'event',
        refId: String(event._id),
      });
    } catch (err) {
      this.logger.error(`Failed to announce cancellation: ${err}`);
    }
  }

  /**
   * Undo a wrong cancellation — `POST /events/:id/restore`.
   *
   * Puts the event back in the status it held when cancelled
   * (`statusBeforeCancel`; `join` for any row cancelled before that field
   * existed) and clears the cancellation record, so the "cancelReason exists
   * iff cancelled" invariant holds. Its own endpoint for the same reason
   * cancel is one: the transition table keeps `cancelled` terminal, so
   * `PATCH /:id/status` can never walk out of it leaving a stale reason
   * behind.
   *
   * Re-checks the CREATOR's weekly plan slot: cancelling freed it, and the
   * creator may have scheduled another event in that week since — restoring
   * must not let the week exceed the cap through the back door.
   */
  async restore(eventId: string, userId: string) {
    const event = await this.assertOrganizer(eventId, userId);
    if (event.status !== 'cancelled') {
      throw new BadRequestException('Only a cancelled event can be restored');
    }

    // Challenge events are exempt from the weekly cap, same as on create.
    if (event.type !== 'challenge') {
      const limits = await this.plansService.limitsFor(
        event.createdBy.toString(),
      );
      const { start: weekStart, end: weekEnd } = weekOf(event.date);
      const scheduled = await this.eventModel.countDocuments({
        createdBy: event.createdBy,
        date: { $gte: weekStart, $lt: weekEnd },
        status: { $ne: 'cancelled' },
        type: { $ne: 'challenge' },
      });
      if (scheduled >= limits.maxEventsPerWeek) {
        throw new BadRequestException(
          `Restoring would exceed the plan's ${limits.maxEventsPerWeek} events ` +
            'for that week — another event has taken the freed slot',
        );
      }
    }

    const backTo = event.statusBeforeCancel;
    event.status =
      isEventStatus(backTo) && backTo !== 'cancelled' ? backTo : 'join';
    event.statusBeforeCancel = null;
    event.cancelReason = null;
    event.cancelledAt = null;
    event.cancelledBy = null;
    await event.save();

    // Reopen what cancellation closed.
    await this.teamChatModel.updateMany(
      { eventId: event._id },
      { $set: { archived: false } },
    );

    await this.notifyRosterRestored(event);
    return event.toJSON();
  }

  /**
   * Tells the joined roster the cancellation was a mistake and the event is
   * on again — they were just told the opposite, so silence here would leave
   * half the roster not showing up.
   */
  private async notifyRosterRestored(event: EventDocument): Promise<void> {
    try {
      const playerIds = await this.joinedPlayerIds(String(event._id));

      await this.notificationsService.notifyUsers(playerIds, {
        title: `${event.title} is back on`,
        body: 'The cancellation was undone — the event is happening as planned.',
        type: 'event',
        refId: String(event._id),
      });
    } catch (err) {
      this.logger.error(`Failed to announce restoration: ${err}`);
    }
  }

  /** Edit an event. Organizer-gated; rejected once archived. */
  async update(eventId: string, userId: string, dto: UpdateEventDto) {
    const event = await this.assertOrganizer(eventId, userId);
    if (!canModify(event.status)) {
      throw new BadRequestException(
        'A completed event can no longer be edited',
      );
    }

    // A group event's sportType cannot change here — it is always its group's.
    // The way to change it is to change the GROUP's sportType, which
    // propagates to every event under it (applyGroupSportType). Re-sending the
    // current value is fine, so a client that echoes the form back is not
    // punished for it.
    if (dto.sportType !== undefined && event.groupId) {
      const group = await this.groupModel
        .findById(event.groupId)
        .select('sportType')
        .lean();
      if (group?.sportType && dto.sportType !== group.sportType) {
        throw new BadRequestException(
          `A group event's sportType is always its group's ` +
            `('${group.sportType}') — change the group's sportType instead`,
        );
      }
    }

    // Checked against the RESULT of the patch, not the patch alone: a caller
    // can change sportType, subType, or both. Switching a football event to
    // padel while leaving an old subType behind would otherwise strand a
    // meaningless value on the document — clear it with `subType: null` in
    // the same patch. Both values are checked against the `sporttypes`
    // collection, not a hardcoded list.
    const patchedSubType =
      dto.subType === undefined ? event.subType : dto.subType;
    await this.sportTypesService.assertValid(
      // The trailing 'football' mirrors the schema default, for any document
      // hydrated without the field.
      dto.sportType ?? event.sportType ?? 'football',
      patchedSubType,
    );

    const { locationId, date, startTime, endTime } = dto;
    if (locationId) {
      // assertCanEdit (not assertOwnedBy) so a group's admin can attach the
      // group's own ground — see spec §4.6.
      await this.locationsService.assertCanEdit(locationId, userId);
    }

    // Copy an explicit allow-list rather than spreading the DTO. The global
    // ValidationPipe already strips unknown keys, but `status` must never be
    // settable here regardless of pipe config: the lifecycle moves only
    // through setStatus, where the transition table applies.
    const EDITABLE = [
      'title',
      'description',
      'isPublic',
      'maxPlayers',
      'teamCount',
      'duration',
      'sportType',
      // Was validated but missing from this list, so a PATCH with subType
      // silently no-opped. Applied now; `subType: null` clears it, which is
      // how a standalone event switches away from football without stranding
      // a meaningless format value.
      'subType',
      'skillLevel',
      'price',
      'additionalPrice',
      'takeAdditionalPrice',
      'isAllowExtraPlayer',
      'checkInEnabled',
    ] as const;
    for (const key of EDITABLE) {
      if (dto[key] !== undefined) (event as any)[key] = dto[key];
    }

    if (date) event.date = new Date(date);
    if (startTime !== undefined) {
      event.startTime = startTime ? new Date(startTime) : null;
    }
    if (endTime !== undefined) {
      event.endTime = endTime ? new Date(endTime) : null;
    }
    if (locationId !== undefined) {
      event.locationId = locationId ? new Types.ObjectId(locationId) : null;
    }
    await event.save();
    // A raised cap opens spots: fill them from the waitlist. A no-op when the
    // cap did not change or the event is still full.
    if (dto.maxPlayers !== undefined) {
      const promoted = await this.promoteFromWaitlist(event._id);
      if (promoted.length) {
        const fresh = await this.eventModel.findById(event._id);
        if (fresh) return fresh.toJSON();
      }
    }
    return event.toJSON();
  }

  /**
   * Shortcut for PATCH /events/:id/players-duration: change only the player
   * cap and/or the event duration. Runs through `update` so the
   * organizer guard, the "not once done" rule and waitlist promotion stay
   * in one place.
   *
   * Stricter than the generic PATCH in one way: the cap cannot drop below
   * the players already joined, which would leave the event over capacity.
   */
  async updatePlayersAndDuration(
    eventId: string,
    userId: string,
    dto: UpdatePlayersDurationDto,
  ) {
    const { maxPlayers, duration } = dto;
    if (maxPlayers === undefined && duration === undefined) {
      throw new BadRequestException(
        'Send at least one of maxPlayers or duration',
      );
    }

    if (maxPlayers !== undefined) {
      const event = await this.assertOrganizer(eventId, userId);
      const joined = event.joinedCount ?? 0;
      if (maxPlayers < joined) {
        throw new BadRequestException(
          `maxPlayers (${maxPlayers}) cannot be lower than the ` +
            `${joined} players already joined`,
        );
      }
    }

    return this.update(eventId, userId, { maxPlayers, duration });
  }

  /**
   * Delete an event. Organizer-gated and rejected once archived, so completed
   * events stay available as history (spec §4.1 / parent §4.5 "Done").
   *
   * Hard delete, per the spec's stated assumption — open question #1 asks
   * whether joined events should instead soft-cancel with notifications.
   */
  async remove(eventId: string, userId: string) {
    const event = await this.assertOrganizer(eventId, userId);
    if (!canModify(event.status)) {
      throw new BadRequestException(
        'A completed event can no longer be deleted',
      );
    }

    // Fixtures, chats and likes live in their own collections now, so deleting
    // the event must take them with it or they are orphaned.
    await this.playerModel.deleteMany({ eventId: new Types.ObjectId(eventId) });
    await this.matchModel.deleteMany({ eventId: new Types.ObjectId(eventId) });
    await this.teamChatModel.deleteMany({
      eventId: new Types.ObjectId(eventId),
    });
    await this.likeModel.deleteMany({ eventId: new Types.ObjectId(eventId) });
    await this.eventModel.deleteOne({ _id: new Types.ObjectId(eventId) });
    return { message: 'Event deleted successfully' };
  }

  /**
   * Deletes every event belonging to a group, and everything under them.
   *
   * Exists for `DELETE /groups/:id`. Lives here rather than in GroupsService
   * because the collections being cleared are this module's — a group has no
   * business knowing that an event owns fixtures, chats, likes and payments,
   * and duplicating that list there would guarantee the two drift as event
   * sub-collections are added.
   *
   * Deliberately takes NO permission argument. Authorisation is the caller's
   * job: `GroupsService.remove` has already established the caller owns the
   * group, and re-deriving organizer rights per event would be both wasteful
   * and wrong — a group owner may delete an event they did not create.
   *
   * Unlike `remove`, this ignores the `done` guard. That check protects an
   * organizer from destroying a finished event by accident; here the owner has
   * explicitly asked for the whole group to go, archived events included.
   */
  /**
   * The event's sport `matchProvided` flag — what the pure lifecycle needs to
   * pick its table (with `preparation`, or without). Looked up per call
   * rather than copied onto the event, so a superadmin flipping the flag on a
   * sport takes effect for its events at once.
   *
   * A missing event sportType reads as 'football' (the schema default), and
   * a sport row that is gone or predates the field yields `undefined`, which
   * the lifecycle treats as the full table.
   */
  private async matchProvidedFor(
    event: Pick<EventDocument, 'sportType'>,
  ): Promise<boolean | undefined> {
    const sport = await this.sportTypesService.findByValue(
      event.sportType ?? 'football',
    );
    return sport?.matchProvided;
  }

  /**
   * Rewrites every event under a group to the group's (new) sportType.
   *
   * Exists for `PATCH /groups/:id`, the same way `removeAllForGroup` exists
   * for the delete: a grouped event's sportType is ALWAYS its group's, so
   * changing the group must carry the events with it or the invariant is one
   * PATCH away from being false. Lives here rather than in GroupsService
   * because the events collection is this module's.
   *
   * Takes NO permission argument — authorisation is the caller's job, exactly
   * as documented on `removeAllForGroup`.
   *
   * A `subType` that the new sport does not list is cleared rather than kept:
   * a football event's 'stadium' means nothing once the group turns into a
   * padel group, and a stored-but-meaningless value is worse than none.
   * Formats the new sport DOES list survive (`$nin` spares them and null).
   */
  async applyGroupSportType(groupId: string, sportType: string) {
    const sport = await this.sportTypesService.findByValue(sportType);
    const validSubTypes = sport ? subTypeValues(sport) : [];
    const groupObjectId = new Types.ObjectId(groupId);

    await this.eventModel.updateMany(
      { groupId: groupObjectId },
      { $set: { sportType } },
    );
    await this.eventModel.updateMany(
      { groupId: groupObjectId, subType: { $nin: [...validSubTypes, null] } },
      { $set: { subType: null } },
    );
  }

  async removeAllForGroup(groupId: string) {
    const groupObjectId = new Types.ObjectId(groupId);

    const events = await this.eventModel
      .find({ groupId: groupObjectId })
      .select('_id')
      .lean();
    const eventIds = events.map((event) => event._id);

    // Teams and templates hang off the GROUP as well as off events, so they are
    // cleared by groupId — a template belongs to the group, not to any one
    // event, and would otherwise survive with a dangling reference.
    await this.templateModel.deleteMany({ groupId: groupObjectId });

    if (!eventIds.length) {
      await this.teamModel.deleteMany({ groupId: groupObjectId });
      return { events: 0 };
    }

    const byEvent = { eventId: { $in: eventIds } };
    await Promise.all([
      this.playerModel.deleteMany(byEvent),
      this.matchModel.deleteMany(byEvent),
      this.teamModel.deleteMany(byEvent),
      this.teamChatModel.deleteMany(byEvent),
      this.likeModel.deleteMany(byEvent),
      this.paymentModel.deleteMany(byEvent),
    ]);
    // Teams also carry groupId; sweep any left by an event already gone.
    await this.teamModel.deleteMany({ groupId: groupObjectId });
    await this.eventModel.deleteMany({ _id: { $in: eventIds } });

    return { events: eventIds.length };
  }

  /**
   * The event roster: registered players and APPROVED guests.
   *
   * Pending and rejected guests are excluded — they are not playing, and a
   * team-builder reading this list must not be offered them. Use
   * `GET /events/:id/guests` to see them awaiting a decision.
   *
   * A guest row has no `userId` to populate, so the client reads `guestName`
   * and `type` instead. Branch on `type`, not on the presence of `userId`.
   *
   * A CHALLENGE event answers differently — see `listChallengePlayers`.
   */
  async listPlayers(eventId: string, query: ListPlayersQueryDto = {}) {
    if (!Types.ObjectId.isValid(eventId)) {
      throw new BadRequestException('Invalid event id');
    }
    const event = await this.eventModel
      .findById(eventId)
      .select('type groupId opponentGroupId')
      .lean();
    if (!event) throw new NotFoundException('Event not found');

    if (event.type === 'challenge') {
      return this.listChallengePlayers(event, query);
    }
    if (query.flag || query.groupId) {
      throw new BadRequestException(
        '`flag` and `groupId` filters apply only to challenge events',
      );
    }

    return (
      this.playerModel
        .find({
          eventId: new Types.ObjectId(eventId),
          status: 'joined',
          approval: PLAYABLE_APPROVAL,
        })
        // footballPosition rides along so a team-builder can see each
        // player's position(s) without a profile call per row. Guests have
        // no user document — their card simply lacks the field.
        .populate('userId', 'name profileImage footballPosition')
        .populate('addedByUserId', 'name profileImage')
        .lean()
    );
  }

  /**
   * The challenge view of `/players`: EVERY player either side invited, each
   * tagged with their answer — `approved` (joined), `reject` (declined or
   * withdrawn, i.e. cancelled) or `not_submit` (still invited). Filterable by
   * `flag` and by side (`groupId`).
   */
  private async listChallengePlayers(
    event: { _id: unknown; groupId?: unknown; opponentGroupId?: unknown },
    query: ListPlayersQueryDto,
  ) {
    const statusFor: Record<PlayerFlag, string> = {
      approved: 'joined',
      reject: 'cancelled',
      not_submit: 'invited',
    };
    const flagFor: Record<string, PlayerFlag> = {
      joined: 'approved',
      cancelled: 'reject',
      invited: 'not_submit',
    };

    const filter: Record<string, unknown> = {
      eventId: event._id,
      status: query.flag
        ? statusFor[query.flag]
        : { $in: Object.values(statusFor) },
    };
    if (query.groupId) {
      const sides = [event.groupId, event.opponentGroupId].map(String);
      if (!sides.includes(query.groupId)) {
        throw new BadRequestException(
          'groupId must be one of the two groups in this challenge',
        );
      }
      filter.groupId = new Types.ObjectId(query.groupId);
    }

    const rows = await this.playerModel
      .find(filter)
      .populate('userId', 'name profileImage footballPosition')
      .populate('groupId', 'name')
      .lean();
    return rows.map((row) => ({ ...row, flag: flagFor[row.status] }));
  }

  // --- Step 2: teams, fixtures, scores, standings -------------------------

  /**
   * `PUT /events/:id/teams` — the client submits a finalized roster (§4.3.1).
   *
   * Validates, then hands off to the shared persistence path. PUT rather than
   * POST because the call replaces the whole assignment: the same body twice
   * leaves the same state.
   */
  /**
   * `POST /events/:id/teams/generate` — create the teams and the fixture list.
   *
   * Returns a plain success message. The teams and fixtures it writes are read
   * back through `GET /events/:id/teams` and `GET /events/:id/matches`, so
   * echoing them here would be a second, divergent source for the same data.
   */
  async generateTeams(
    eventId: string,
    userId: string,
    dto: GenerateTeamsDto,
  ): Promise<{ message: string }> {
    await this.createTeamsAndFixtures(eventId, userId, dto, {
      persistTeamCount: true,
    });
    return { message: 'Teams created successfully' };
  }

  /**
   * The work behind `generateTeams`, returning what it created.
   *
   * Split out because `shuffleTeams` needs the new teams' ids to deal players
   * into them. Re-reading them afterwards would work but is a needless round
   * trip and would depend on insertion order surviving the query.
   */
  private async createTeamsAndFixtures(
    eventId: string,
    userId: string,
    dto: GenerateTeamsDto,
    { persistTeamCount = false }: { persistTeamCount?: boolean } = {},
  ) {
    const event = await this.assertOrganizer(eventId, userId);
    // A challenge match that is still only proposed has no teams to build.
    this.assertProposalAccepted(event);
    const matchProvided = await this.matchProvidedFor(event);
    if (!canShuffle(event.status, matchProvided, event.type)) {
      throw new BadRequestException(
        `Teams can only be generated during ` +
          `${buildStageFor(matchProvided, event.type)} (event is '${event.status}')`,
      );
    }

    // The whole point of taking `duration` here: the schedule has to fit the
    // booked slot, so refuse up front rather than persisting an empty fixture
    // list the organizer would have to debug.
    const matchCount = matchCountFor(event.duration, dto.duration);
    if (matchCount < 1) {
      throw new BadRequestException(
        `A ${dto.duration}-minute match does not fit in a ${event.duration}-minute ` +
          `event (${MATCH_BUFFER_MINUTES} minutes are reserved as buffer). ` +
          'Shorten the match duration or lengthen the event.',
      );
    }

    const eventObjectId = event._id;
    let names = this.resolveTeamNames(dto);
    // Per-team owning group, parallel to `names`. A normal event's teams all
    // belong to the event's group; a challenge's two teams belong one to each
    // side, so each side's admins can build their own squad.
    let teamGroupIds: (Types.ObjectId | null)[] = names.map(
      () => event.groupId ?? null,
    );
    // A challenge is one group against another: exactly two teams, named by
    // the jersey colors the two sides agreed in the proposal. Challenger's
    // color first — the shuffle relies on this order to keep the sides.
    if (event.type === 'challenge') {
      if (dto.teamsCount !== 2) {
        throw new BadRequestException(
          'A challenge event always has exactly 2 teams',
        );
      }
      names = [
        event.challengeColors?.challengerColor ?? String(TEAM_COLOURS[0]),
        event.challengeColors?.challengedColor ?? String(TEAM_COLOURS[1]),
      ];
      // Sides come from the CHALLENGE, not groupId/opponentGroupId: the
      // proposer (groupId) may be either the challenger or the challenged.
      const challenge = event.challengeId
        ? await this.challengeModel
            .findById(event.challengeId)
            .select('challengerGroupId challengedGroupId')
            .lean()
        : null;
      if (challenge) {
        teamGroupIds = [
          challenge.challengerGroupId,
          challenge.challengedGroupId,
        ];
      }
    }

    // Record the organizer's choice on the event, so `event.teamCount` and the
    // teams that actually exist cannot disagree. Without this, generating 3
    // teams left teamCount at its old value and a later POST /shuffle — which
    // reads only that field — silently rebuilt with a different count.
    //
    // Set AFTER the validations above, so a rejected request leaves the event
    // untouched.
    //
    // Only on the generate path. A shuffle's team count is capped by the
    // roster, so persisting it there would permanently downgrade the
    // organizer's intent: 4 intended with 2 joined would pin teamCount to 2
    // even once the roster filled up.
    if (persistTeamCount && event.teamCount !== names.length) {
      event.teamCount = names.length;
      await event.save();
    }

    // Replace wholesale: regenerating during `preparation` is legal, and
    // leaving the previous teams behind would strand players on teams that no
    // longer have fixtures.
    await this.teamModel.deleteMany({ eventId: eventObjectId });
    await this.playerModel.updateMany(
      { eventId: eventObjectId },
      { $set: { team: null } },
    );

    const teams = await this.teamModel.insertMany(
      names.map((name, index) => ({
        eventId: eventObjectId,
        groupId: teamGroupIds[index] ?? null,
        name,
        players: [],
        numberOfPlayers: dto.numberOfPlayers,
        status: 'pending',
      })),
    );

    // Fixtures are derived now, from the team NAMES — assignment comes later and
    // does not change who plays whom.
    //
    // Enough fixtures to fill the booked slot, never fewer than a full
    // round-robin.
    //
    // Two failure modes, one on each side. Trimming to the slot dropped the
    // tail of the schedule — three teams in a short event lost half their
    // pairings. Emitting only the round-robin left the opposite gap: a
    // two-hour event of ten-minute matches has room for 11, and six fixtures
    // leave an hour of pitch time unscheduled. The floor is the round-robin,
    // the target is the slot.
    const fixtures = generateFixturesFilling(names, matchCount);
    await this.matchModel.deleteMany({ eventId: eventObjectId });
    const matches = await this.matchModel.insertMany(
      fixtures.map((fixture) => ({
        ...fixture,
        eventId: eventObjectId,
        // Per fixture, not per team: the schedule is what has a length.
        duration: dto.duration,
      })),
    );

    await Promise.all(
      names.map((team) =>
        this.teamChatModel.updateOne(
          { eventId: eventObjectId, team },
          { $setOnInsert: { eventId: eventObjectId, team, archived: false } },
          { upsert: true },
        ),
      ),
    );

    return { teams, matches };
  }

  /**
   * The team names to use, from `dto.colors` when supplied.
   *
   * Spelling is not checked — the caller may name teams anything. Count and
   * distinctness ARE checked: a name keys both the fixture list and the team
   * chat room, so a duplicate makes both ambiguous, and a count that disagrees
   * with `teamsCount` leaves it unclear how many teams to create.
   */
  private resolveTeamNames(dto: GenerateTeamsDto): string[] {
    if (!dto.colors) {
      return TEAM_COLOURS.slice(0, dto.teamsCount).map(String);
    }

    const colors = dto.colors.map((c) => c.trim()).filter((c) => c.length > 0);
    if (colors.length !== dto.teamsCount) {
      throw new BadRequestException(
        `Expected ${dto.teamsCount} team colours to match teamsCount, got ${colors.length}`,
      );
    }

    const seen = new Set(colors.map((c) => c.toLowerCase()));
    if (seen.size !== colors.length) {
      throw new BadRequestException(
        'Team colours must be distinct — two teams cannot share a name',
      );
    }

    return colors;
  }

  /**
   * `PATCH /events/:id/teams/:teamId` — assign (or re-assign) one team's roster.
   *
   * Separate from generation because the client shuffles locally and the
   * organizer may hand-edit the result. Validated against the joined roster and
   * against the OTHER teams, so a player cannot end up in two teams — which
   * would corrupt standings and per-player stats.
   *
   * On a challenge event each team belongs to one side (`team.groupId`): a
   * side's owner/admin may edit only their own team, and only with players
   * assigned for that side. `skipCallerSideCheck` is for the server-side
   * shuffle, which fills BOTH teams in one call and already splits by side —
   * the player-side check still runs for it.
   */
  async assignTeamPlayers(
    eventId: string,
    teamId: string,
    userId: string,
    dto: AssignTeamPlayersDto,
    { skipCallerSideCheck = false }: { skipCallerSideCheck?: boolean } = {},
  ) {
    const event = await this.assertOrganizer(eventId, userId);
    const matchProvided = await this.matchProvidedFor(event);
    if (!canShuffle(event.status, matchProvided, event.type)) {
      throw new BadRequestException(
        `Teams can only be edited during ` +
          `${buildStageFor(matchProvided, event.type)} (event is '${event.status}')`,
      );
    }
    if (!Types.ObjectId.isValid(teamId)) {
      throw new NotFoundException('Team not found');
    }

    const eventObjectId = event._id;
    const team = await this.teamModel.findOne({
      _id: new Types.ObjectId(teamId),
      eventId: eventObjectId,
    });
    if (!team) throw new NotFoundException('Team not found');

    const joined = await this.joinedPlayerIds(eventId);
    const roster = dto.playerIds.map(String);

    const notJoined = roster.find((id) => !joined.includes(id));
    if (notJoined) {
      throw new BadRequestException(
        `Player ${notJoined} is not a joined player on this event`,
      );
    }
    const duplicate = roster.find((id, i) => roster.indexOf(id) !== i);
    if (duplicate) {
      throw new BadRequestException(
        `Player ${duplicate} is listed twice in this team`,
      );
    }

    if (event.type === 'challenge' && team.groupId) {
      await this.assertChallengeTeamSide(
        event,
        team,
        userId,
        roster,
        skipCallerSideCheck,
      );
    }

    // Enforce the squad size set at generation time. This is now a hard limit,
    // not just a display target: an over-filled team would field more players
    // than the organizer planned for, and nothing downstream would catch it.
    // Under-filling stays legal — a roster is built up incrementally.
    // --- Guests, validated on the same terms as players ---------------------
    const guestRoster = (dto.guestIds ?? []).map(String);
    if (guestRoster.length) {
      const approvedGuests = await this.approvedGuestIds(eventId);
      const notApproved = guestRoster.find(
        (id) => !approvedGuests.includes(id),
      );
      if (notApproved) {
        throw new BadRequestException(
          `Guest ${notApproved} is not an approved guest on this event`,
        );
      }
      const dupGuest = guestRoster.find(
        (id, i) => guestRoster.indexOf(id) !== i,
      );
      if (dupGuest) {
        throw new BadRequestException(
          `Guest ${dupGuest} is listed twice in this team`,
        );
      }
    }

    // The squad limit counts EVERYONE who will take the pitch. Checking only
    // registered players would let a team of 9 plus 2 guests quietly field 11.
    if (roster.length + guestRoster.length > team.numberOfPlayers) {
      throw new BadRequestException(
        `${team.name} holds at most ${team.numberOfPlayers} player(s); ` +
          `received ${roster.length} player(s) and ${guestRoster.length} ` +
          'guest(s). Regenerate the teams with a larger numberOfPlayers to ' +
          'raise the limit.',
      );
    }

    // Check against sibling teams, not just this one.
    const others = await this.teamModel
      .find({ eventId: eventObjectId, _id: { $ne: team._id } })
      .lean();
    for (const other of others) {
      const clash = roster.find((id) =>
        (other.players ?? []).some((p) => p.toString() === id),
      );
      if (clash) {
        throw new BadRequestException(
          `Player ${clash} is already in ${other.name}`,
        );
      }
      const guestClash = guestRoster.find((id) =>
        (other.guests ?? []).some((g) => g.toString() === id),
      );
      if (guestClash) {
        throw new BadRequestException(
          `Guest ${guestClash} is already in ${other.name}`,
        );
      }
    }

    if (dto.name !== undefined) team.name = dto.name.trim();
    team.players = roster.map((id) => new Types.ObjectId(id));
    team.guests = guestRoster.map((id) => new Types.ObjectId(id));
    team.status = roster.length || guestRoster.length ? 'ready' : 'pending';

    // Roles annotate `players`, so a player dropped from the squad must not
    // keep a captaincy here — it would be invisible to every read and would
    // reappear if they were assigned again later.
    const rosterIds = new Set(roster.map(String));
    team.playerRoles = (team.playerRoles ?? []).filter((entry) =>
      rosterIds.has(entry.userId.toString()),
    );
    await team.save();

    // Keep EventPlayer.team in step — it is what player-facing reads use.
    await this.playerModel.updateMany(
      { eventId: eventObjectId, team: team.name },
      { $set: { team: null } },
    );

    // Guests are stamped by roster-row `_id`, not by `userId`: they have none,
    // so the userId-keyed update below can never reach them. Without this a
    // guest sat in `team.guests` while their own row still read `team: null` —
    // two sources of truth disagreeing, and no way to answer "which team is
    // this guest in?" from the roster.
    if (guestRoster.length) {
      await this.playerModel.updateMany(
        { _id: { $in: guestRoster.map((id) => new Types.ObjectId(id)) } },
        { $set: { team: team.name } },
      );
    }

    if (roster.length) {
      await this.playerModel.updateMany(
        {
          eventId: eventObjectId,
          userId: { $in: roster.map((id) => new Types.ObjectId(id)) },
        },
        { $set: { team: team.name } },
      );
      await Promise.all(
        roster.map((playerId) =>
          this.notificationsService.create({
            userId: playerId,
            title: 'Your team is set',
            body: `You are on ${team.name}. Check the fixtures for kick-off times.`,
            type: 'event',
            refId: eventObjectId.toString(),
          }),
        ),
      );
    }

    return team.toJSON();
  }

  /** Every team on an event, with players populated for display. */
  async listTeams(eventId: string) {
    const event = await this.eventModel.findById(eventId).select('_id').lean();
    if (!event) throw new NotFoundException('Event not found');

    return (
      this.teamModel
        .find({ eventId: event._id })
        .populate('players', 'name profileImage')
        // Guests come from the roster collection, so the useful fields are the
        // guest's display name and who brought them — they have no user account
        // and therefore no profile image of their own.
        .populate('guests', 'guestName addedByUserId type approval')
        .sort({ name: 1 })
        .lean()
    );
  }

  /**
   * Server-side colour shuffle — the optional fallback of §4.3.3.
   *
   * Now a convenience wrapper over the two-step flow: it generates the teams and
   * then deals the joined players across them, so a caller that wants the server
   * to decide still has a one-call path. Takes no body, so the team count comes
   * from the event and the match duration is derived from its duration.
   */
  async shuffleTeams(eventId: string, userId: string) {
    const event = await this.assertOrganizer(eventId, userId);
    this.assertProposalAccepted(event);
    const matchProvided = await this.matchProvidedFor(event);
    if (!canShuffle(event.status, matchProvided, event.type)) {
      throw new BadRequestException(
        `Teams can only be shuffled during ` +
          `${buildStageFor(matchProvided, event.type)} (event is '${event.status}')`,
      );
    }

    const joined = await this.joinedPlayerIds(eventId);
    const guests = await this.approvedGuestIds(eventId);

    // Guests count toward the minimum: they are playing, so an event with one
    // registered player and two approved guests is shuffleable.
    if (joined.length + guests.length < MIN_TEAMS) {
      throw new BadRequestException(
        `At least ${MIN_TEAMS} joined players are needed to shuffle teams`,
      );
    }

    // Cap at the player count: dealing 3 players into 4 teams leaves an empty
    // team, and an empty team still appears in fixtures it can never play.
    //
    // A challenge is ALWAYS two teams — one per group — whatever teamCount
    // says and however small the roster is (1v1 is a valid challenge).
    const teamsCount =
      event.type === 'challenge'
        ? 2
        : Math.max(
            MIN_TEAMS,
            Math.min(event.teamCount ?? 4, joined.length + guests.length),
          );

    // The shuffle takes no body, so it has no duration of its own — but it must
    // not invent one either. It used to derive `floor((event.duration - 10) / 3)`
    // and write that over whatever the organizer had set at generation time: a
    // 90-minute event silently turned a deliberate 15 into 26.
    //
    // Reuse the duration already scheduled. Only when there is no schedule at
    // all — a shuffle before any generate — does it fall back to the derived
    // value, which is a genuine first-time default rather than a clobber.
    const duration =
      (await this.scheduledMatchDuration(eventId)) ??
      Math.max(
        1,
        Math.floor(
          (event.duration - MATCH_BUFFER_MINUTES) / DEFAULT_SHUFFLE_MATCHES,
        ),
      );

    // Read the names BEFORE createTeamsAndFixtures runs its deleteMany, or
    // there is nothing left to preserve. Same reasoning as `duration` above:
    // the shuffle has no names of its own and must not invent them.
    const preservedNames = this.namesForShuffle(
      await this.existingTeamNames(eventId),
      teamsCount,
    );

    const generated = await this.createTeamsAndFixtures(eventId, userId, {
      teamsCount,
      duration,
      colors: preservedNames,
      // The shuffle deals everyone who will play — registered and guests — so
      // the squad size each team aims for IS its share of the whole roster,
      // rounded up since a remainder lands on the earlier teams. Counting only
      // registered players here would set a limit the guests then breach.
      numberOfPlayers: Math.ceil((joined.length + guests.length) / teamsCount),
    });

    // Deal the shuffled players across the teams just created, and the guests
    // separately. Two deals rather than one over a merged list, because the two
    // land in different fields — `players` takes user ids, `guests` takes
    // roster-row ids — and mixing them would need the ids tagged and split
    // again at the far end.
    let dealt = dealIntoTeams(shuffled(joined), teamsCount);
    let dealtGuests = dealIntoTeams(shuffled(guests), teamsCount);

    // A challenge never mixes the clubs: each side's ASSIGNED players go to
    // their own team, challenger first — the same order the team names were
    // generated in (challengerColor, challengedColor). Guests cannot exist on
    // a challenge event (addGuest is blocked), so that deal empties out.
    if (event.type === 'challenge' && event.challengeId) {
      const challenge = await this.challengeModel
        .findById(event.challengeId)
        .select('challengerGroupId')
        .lean();
      const rows = await this.playerModel
        .find({ eventId: event._id, status: 'joined' })
        .select('userId groupId')
        .lean();

      const challengerIds: string[] = [];
      const challengedIds: string[] = [];
      for (const row of rows) {
        if (!row.userId) continue;
        const isChallengerSide =
          !!challenge &&
          row.groupId?.toString() === challenge.challengerGroupId.toString();
        (isChallengerSide ? challengerIds : challengedIds).push(
          row.userId.toString(),
        );
      }
      dealt = [
        { name: '', playerIds: challengerIds },
        { name: '', playerIds: challengedIds },
      ];
      dealtGuests = [];
    }
    const teams: unknown[] = [];
    for (const [index, team] of generated.teams.entries()) {
      teams.push(
        await this.assignTeamPlayers(
          eventId,
          String((team as { _id: unknown })._id),
          userId,
          {
            playerIds: dealt[index]?.playerIds ?? [],
            guestIds: dealtGuests[index]?.playerIds ?? [],
          },
          // The shuffle fills both sides' teams in one go; it has already
          // split players by side, so only the player check applies.
          { skipCallerSideCheck: true },
        ),
      );
    }

    return { message: 'Teams shuffled successfully', teams };
  }

  /**
   * `POST /events/:id/matches/generate` — rebuild the fixture list for the
   * EXISTING teams from a per-match duration alone.
   *
   * The number of matches is `floor((event.duration - buffer) / duration)`, and
   * that is a hard cap: the round-robin is cycled or cut to exactly that many,
   * so the schedule always fits the event's total duration. Teams, players and
   * team chats are untouched; only the fixtures are replaced.
   */
  async generateMatches(
    eventId: string,
    userId: string,
    dto: GenerateMatchesDto,
  ) {
    const event = await this.assertOrganizer(eventId, userId);
    this.assertProposalAccepted(event);
    const matchProvided = await this.matchProvidedFor(event);
    if (!canShuffle(event.status, matchProvided, event.type)) {
      throw new BadRequestException(
        `Matches can only be generated during ` +
          `${buildStageFor(matchProvided, event.type)} (event is '${event.status}')`,
      );
    }

    const matchCount = matchCountFor(event.duration, dto.duration);
    if (matchCount < 1) {
      throw new BadRequestException(
        `A ${dto.duration}-minute match does not fit in a ${event.duration}-minute ` +
          `event (${MATCH_BUFFER_MINUTES} minutes are reserved as buffer). ` +
          'Shorten the match duration or lengthen the event.',
      );
    }

    const eventObjectId = event._id;
    // Creation order, so a challenge keeps challenger first as generated.
    const teams = await this.teamModel
      .find({ eventId: eventObjectId })
      .sort({ _id: 1 })
      .select('name')
      .lean();
    if (teams.length < MIN_TEAMS) {
      throw new BadRequestException(
        'This event needs at least 2 teams — generate the teams first ' +
          '(POST /events/:id/teams/generate)',
      );
    }

    const fixtures = generateFixturesForCount(
      teams.map((t) => t.name),
      matchCount,
    );
    await this.matchModel.deleteMany({ eventId: eventObjectId });
    const matches = await this.matchModel.insertMany(
      fixtures.map((fixture) => ({
        ...fixture,
        eventId: eventObjectId,
        duration: dto.duration,
      })),
    );

    return {
      message: 'Matches generated successfully',
      matchCount: matches.length,
      matchDuration: dto.duration,
      totalDuration: matches.length * dto.duration,
      eventDuration: event.duration,
    };
  }

  /**
   * `POST /events/:id/matches` — add one fixture by hand.
   *
   * Deliberately narrow. It does NOT touch the round-robin, check the duration
   * budget, or renumber anything: the generated schedule sometimes leaves a
   * team without a fixture (3 teams in a 60-minute event fits one match), and
   * this is the escape hatch for that. It appends; nothing else changes.
   *
   * Consequences, accepted by decision:
   *  - `matches[]` may no longer form a valid double round-robin. Standings
   *    still compute correctly — the fold is defined over the fixtures as
   *    stored, whatever they are.
   *  - Total scheduled minutes may exceed what the event's duration allows.
   *  - A later `POST /teams/generate` or `/shuffle` REPLACES the fixture list
   *    wholesale, so a hand-added match is lost. Add after generating, not
   *    before.
   */
  async addMatch(eventId: string, userId: string, dto: AddMatchDto) {
    const event = await this.assertOrganizer(eventId, userId);
    const eventObjectId = event._id;

    const teamA = dto.teamA.trim();
    const teamB = dto.teamB.trim();
    if (teamA.toLowerCase() === teamB.toLowerCase()) {
      throw new BadRequestException('A team cannot play itself');
    }

    // Both names must be real teams on this event. The name keys the fixture,
    // so a typo would otherwise create a match that no team can be matched to
    // and that quietly skews standings under a phantom name.
    const teams = await this.teamModel
      .find({ eventId: eventObjectId })
      .select('name')
      .lean();
    if (!teams.length) {
      throw new BadRequestException(
        'This event has no teams yet — generate them before adding a fixture',
      );
    }
    const byName = new Map(teams.map((t) => [t.name.toLowerCase(), t.name]));
    for (const name of [teamA, teamB]) {
      if (!byName.has(name.toLowerCase())) {
        throw new BadRequestException(
          `'${name}' is not a team on this event. Teams: ` +
            teams.map((t) => t.name).join(', '),
        );
      }
    }

    // Append after the current highest. matchNumber is uniquely indexed per
    // event, so the caller must not choose it — they cannot see what is free.
    const last = await this.matchModel
      .findOne({ eventId: eventObjectId })
      .sort({ matchNumber: -1 })
      .select('matchNumber')
      .lean();
    const matchNumber = (last?.matchNumber ?? 0) + 1;

    // `duration` is REQUIRED on EventMatch. This route previously set none, so
    // Mongoose threw a ValidationError and the endpoint 500'd on EVERY call —
    // a regression from moving duration off Team onto EventMatch.
    //
    // Precedence, most specific first:
    //   1. an explicit `duration` in the body — a one-off longer final is the
    //      reason the field is per-fixture rather than per-event;
    //   2. whatever the existing fixtures are scheduled at, so a hand-added
    //      match matches the rest of the schedule (the rule shuffle follows);
    //   3. the derived default, reachable only when no fixture exists yet.
    const duration =
      dto.duration ??
      (await this.scheduledMatchDuration(eventId)) ??
      Math.max(
        1,
        Math.floor(
          (event.duration - MATCH_BUFFER_MINUTES) / DEFAULT_SHUFFLE_MATCHES,
        ),
      );

    const created = await this.matchModel.create({
      eventId: eventObjectId,
      matchNumber,
      // Store the canonical casing from the team record, so fixtures and teams
      // always agree on the name even if the caller typed 'blue'.
      teamA: byName.get(teamA.toLowerCase()),
      teamB: byName.get(teamB.toLowerCase()),
      duration,
      scoreA: null,
      scoreB: null,
      playedAt: null,
    });

    return created.toJSON();
  }

  /** Fixture list for an event, in match order. */
  async listMatches(eventId: string) {
    const event = await this.eventModel.findById(eventId).select('_id').lean();
    if (!event) throw new NotFoundException('Event not found');

    return this.matchModel
      .find({ eventId: event._id })
      .sort({ matchNumber: 1 })
      .lean();
  }

  /**
   * Enter or correct one fixture's score.
   *
   * Allowed in `playing` and `after_match` — corrections after the whistle are
   * expected, and locking at `after_match` would strand a typo. `playedAt` is
   * stamped on first entry so the two null scores and a null timestamp move
   * together.
   */
  async setMatchScore(
    eventId: string,
    userId: string,
    matchNumber: number,
    dto: UpdateMatchScoreDto,
  ) {
    // Referees may score; see assertCanScore.
    const event = await this.assertCanScore(eventId, userId);
    if (!canEnterScore(event.status)) {
      throw new BadRequestException(
        `Scores can only be entered once the match is underway (event is '${event.status}')`,
      );
    }

    // One targeted update rather than a read-modify-save of the whole event:
    // two organizers scoring different fixtures no longer overwrite each
    // other, which an embedded array could not prevent.
    const match = await this.matchModel.findOneAndUpdate(
      { eventId: new Types.ObjectId(eventId), matchNumber },
      {
        $set: {
          scoreA: dto.scoreA,
          scoreB: dto.scoreB,
          playedAt: new Date(),
        },
      },
      { returnDocument: 'after' },
    );
    if (!match) {
      throw new NotFoundException(`No fixture numbered ${matchNumber}`);
    }

    return match.toJSON();
  }

  /**
   * Standings, derived on read (decision #5) — never stored, so they cannot
   * drift from the fixtures. Seeded with the team names taken from the fixture
   * list so a team yet to play still shows a zero row.
   */
  async standings(eventId: string) {
    const event = await this.eventModel.findById(eventId).select('_id').lean();
    if (!event) throw new NotFoundException('Event not found');

    const matches = await this.matchModel.find({ eventId: event._id }).lean();
    const teamNames = [...new Set(matches.flatMap((m) => [m.teamA, m.teamB]))];
    return computeStandings(matches, teamNames);
  }

  // --- Step 3: after-match ------------------------------------------------

  /**
   * MVP and the optional overall score (§4.4), `after_match` only.
   *
   * The MVP must be a joined player: naming someone who never played would
   * corrupt the profile `mvpCount` that parent §2.3 feeds from.
   */
  /**
   * Record the overall score. The MVP is NOT accepted here any more — it has
   * its own endpoint (`submitMvp`), so re-posting a corrected score cannot
   * silently blank an MVP recorded earlier. The MVP pair already on the
   * result is preserved for the same reason.
   */
  async submitResult(eventId: string, userId: string, dto: SubmitResultDto) {
    const event = await this.assertOrganizer(eventId, userId);
    if (!canSubmitResult(event.status)) {
      throw new BadRequestException(
        `The result can only be submitted after the match (event is '${event.status}')`,
      );
    }

    event.result = {
      mvpUserId: event.result?.mvpUserId ?? null,
      mvpGoal: event.result?.mvpGoal ?? null,
      mvpAssist: event.result?.mvpAssist ?? null,
      scoreA: dto.scoreA ?? null,
      scoreB: dto.scoreB ?? null,
    };
    await event.save();

    return event.toJSON();
  }

  /**
   * Record the MVP and their goal/assist counts — `POST /events/:id/mvp`, split out
   * of `submitResult` (2026-09-19) so naming the match's best player is its
   * own act, gated and validated on its own.
   *
   * Same window and authority as the result: organizer only, `after_match`
   * only. The scores already on the result are preserved, so MVP and score
   * can be submitted in either order, and re-posting one never disturbs the
   * other.
   */
  async submitMvp(eventId: string, userId: string, dto: SubmitMvpDto) {
    const event = await this.assertOrganizer(eventId, userId);
    if (!canSubmitResult(event.status)) {
      throw new BadRequestException(
        `The MVP can only be submitted after the match (event is '${event.status}')`,
      );
    }

    // A non-player MVP would corrupt the profile mvpCount (parent §2.3) —
    // same rule the result endpoint enforced when it owned this field.
    const player = await this.playerModel.findOne({
      eventId: new Types.ObjectId(eventId),
      userId: new Types.ObjectId(dto.userId),
      status: 'joined',
    });
    if (!player) {
      throw new BadRequestException(
        'The MVP must be a player who joined this event',
      );
    }

    event.result = {
      mvpUserId: new Types.ObjectId(dto.userId),
      mvpGoal: dto.goal,
      mvpAssist: dto.assist,
      scoreA: event.result?.scoreA ?? null,
      scoreB: event.result?.scoreB ?? null,
    };
    await event.save();

    // Keep the MVP award in step. `replace`: this endpoint has always let the
    // organizer correct the MVP in one call, so it swaps the award too.
    await this.awardsService.giveMvp({
      event,
      userId: dto.userId,
      awardedBy: userId,
      replace: true,
    });

    return event.toJSON();
  }

  /**
   * Give the MVP award — `POST|PATCH /events/:id/awards/mvp`.
   *
   * Stricter than `submitMvp`: naming a DIFFERENT player while one holds the
   * award is `MVP_ALREADY_AWARDED` (take it back first); the same player
   * again only updates the note. Allowed once the match is over
   * (`after_match` or `done`). `event.result.mvpUserId` follows the award;
   * goal/assist counts survive only when the MVP stays the same player.
   */
  async awardMvp(eventId: string, userId: string, dto: GiveMvpAwardDto) {
    const event = await this.assertAwardOrganizer(eventId, userId);
    if (event.status !== 'after_match' && event.status !== 'done') {
      throw awardError(
        'EVENT_NOT_FINISHED',
        `The MVP can only be awarded after the match (event is '${event.status}')`,
      );
    }

    const player = await this.playerModel.findOne({
      eventId: new Types.ObjectId(eventId),
      userId: new Types.ObjectId(dto.userId),
      status: 'joined',
    });
    if (!player) {
      throw awardError(
        'USER_NOT_IN_EVENT',
        'The MVP must be a player who joined this event',
      );
    }

    const award = await this.awardsService.giveMvp({
      event,
      userId: dto.userId,
      awardedBy: userId,
      note: dto.note,
    });

    const sameMvp = event.result?.mvpUserId?.toString() === dto.userId;
    event.result = {
      mvpUserId: new Types.ObjectId(dto.userId),
      mvpGoal: sameMvp ? (event.result?.mvpGoal ?? null) : null,
      mvpAssist: sameMvp ? (event.result?.mvpAssist ?? null) : null,
      scoreA: event.result?.scoreA ?? null,
      scoreB: event.result?.scoreB ?? null,
    };
    await event.save();

    return award;
  }

  /**
   * Take back the MVP award — `DELETE /events/:id/awards/mvp`. Clears the
   * MVP off the result too, so it leaves the player's Awards tab and the
   * event at once; the score is kept.
   */
  async revokeMvp(eventId: string, userId: string) {
    const event = await this.assertAwardOrganizer(eventId, userId);
    await this.awardsService.revokeMvp(eventId);

    if (event.result) {
      event.result = {
        mvpUserId: null,
        mvpGoal: null,
        mvpAssist: null,
        scoreA: event.result.scoreA ?? null,
        scoreB: event.result.scoreB ?? null,
      };
      await event.save();
    }
  }

  /**
   * The MVP award as it stands — `GET /events/:id/awards/mvp`. Null when no
   * MVP has been given yet. Same gate as giving one.
   */
  async getMvpAward(eventId: string, userId: string) {
    await this.assertAwardOrganizer(eventId, userId);
    return this.awardsService.getMvp(eventId);
  }

  /**
   * Gate for every `/events/:id/awards/mvp` route, with the awards API's
   * error code.
   *
   * Deliberately NARROWER than `assertOrganizer`: on a group event only an
   * approved owner/admin of the group (either side of a challenge) may
   * manage the MVP award — the event's creator gets no say by virtue of
   * creating it. An event without a group has no owner/admin, so there the
   * creator remains the only authority.
   */
  private async assertAwardOrganizer(eventId: string, userId: string) {
    const event = await this.eventModel.findById(eventId);
    if (!event) throw new NotFoundException('Event not found');

    if (event.groupId) {
      const member = await this.memberModel.findOne({
        groupId: {
          $in: [
            event.groupId,
            ...(event.opponentGroupId ? [event.opponentGroupId] : []),
          ],
        },
        userId: new Types.ObjectId(userId),
        status: 'approved',
        role: { $in: [...ORGANIZER_ROLES] },
      });
      if (!member) {
        throw awardError(
          'NOT_EVENT_ORGANIZER',
          "Only a group owner or admin can manage this event's MVP award",
        );
      }
    } else if (event.createdBy.toString() !== userId) {
      throw awardError(
        'NOT_EVENT_ORGANIZER',
        "Only the event creator can manage this event's MVP award",
      );
    }

    return event;
  }

  /**
   * Gives the winning group its Group Challenge award when a challenge event
   * reaches `done`. A draw, or a match with no score recorded, gets no award.
   *
   * The winner comes from the overall result (`scoreA` = challenger side —
   * the challenger's team is always generated first); failing that, from the
   * goals in the two teams' fixtures. Best-effort: an award failure is
   * logged and never blocks the archive.
   */
  private async awardChallengeWinner(event: EventDocument): Promise<void> {
    if (event.type !== 'challenge' || !event.challengeId) return;
    try {
      const challenge = await this.challengeModel
        .findById(event.challengeId)
        .select('challengerGroupId challengedGroupId')
        .lean();
      if (!challenge) return;

      let challengerGoals = event.result?.scoreA ?? null;
      let challengedGoals = event.result?.scoreB ?? null;
      if (challengerGoals === null || challengedGoals === null) {
        const totals = await this.challengeFixtureGoals(event);
        if (!totals) return;
        [challengerGoals, challengedGoals] = totals;
      }
      if (challengerGoals === challengedGoals) return;

      await this.awardsService.giveChallengeAward({
        event,
        challengeId: event.challengeId,
        winnerGroupId:
          challengerGoals > challengedGoals
            ? challenge.challengerGroupId
            : challenge.challengedGroupId,
      });
    } catch (err) {
      this.logger.warn(`Challenge award failed for ${event._id}: ${err}`);
    }
  }

  /**
   * [challenger, challenged] goals summed over the played fixtures, or null
   * when nothing was scored. Teams are named by the agreed kit colors, so two
   * identical colors leave the sides indistinguishable — also null.
   */
  private async challengeFixtureGoals(
    event: EventDocument,
  ): Promise<[number, number] | null> {
    const challengerTeam =
      event.challengeColors?.challengerColor ?? String(TEAM_COLOURS[0]);
    const challengedTeam =
      event.challengeColors?.challengedColor ?? String(TEAM_COLOURS[1]);
    if (challengerTeam === challengedTeam) return null;

    const matches = await this.matchModel.find({ eventId: event._id }).lean();
    let played = false;
    const goals = { [challengerTeam]: 0, [challengedTeam]: 0 };
    for (const match of matches) {
      if (match.scoreA === null || match.scoreA === undefined) continue;
      if (match.scoreB === null || match.scoreB === undefined) continue;
      if (!(match.teamA in goals) || !(match.teamB in goals)) continue;
      played = true;
      goals[match.teamA] += match.scoreA;
      goals[match.teamB] += match.scoreB;
    }
    return played ? [goals[challengerTeam], goals[challengedTeam]] : null;
  }

  /**
   * Set or replace the cover image.
   *
   * The previous file is deleted best-effort AFTER the new one is stored: a
   * failed cleanup leaves an orphaned ImageKit file, which is far better than
   * deleting first and losing the cover if the upload then fails.
   */
  async setCover(eventId: string, userId: string, file: Express.Multer.File) {
    const event = await this.assertOrganizer(eventId, userId);
    if (!canModify(event.status)) {
      throw new BadRequestException(
        'A completed event can no longer be edited',
      );
    }

    const previousFileId = event.coverImageFileId;
    const uploaded = await this.imagekit.upload(
      file.buffer,
      `event-${eventId}-cover`,
      'events/covers',
    );

    event.coverImage = uploaded.url;
    event.coverImageFileId = uploaded.fileId;
    await event.save();

    if (previousFileId) {
      await this.imagekit.deleteFile(previousFileId).catch(() => undefined);
    }

    return { coverImage: uploaded.url, coverImageFileId: uploaded.fileId };
  }

  /** Add an after-match photo. `after_match` only, per the action gates. */
  async addPhoto(eventId: string, userId: string, file: Express.Multer.File) {
    const event = await this.assertOrganizer(eventId, userId);
    if (!canSubmitResult(event.status)) {
      throw new BadRequestException(
        `Photos can only be added after the match (event is '${event.status}')`,
      );
    }

    // Stored in the shared `photos` collection rather than embedded on the
    // event. That shared storage is the whole mechanism behind the group
    // gallery: passing `event.groupId` here is what makes this photo appear
    // under GET /groups/:id/photos, with no copy and nothing to keep in sync.
    //
    // `null` for a standalone event — there is no group for it to show up in.
    return this.photosService.add(
      'event',
      eventId,
      userId,
      file,
      event.groupId ? event.groupId.toString() : null,
    );
  }

  /**
   * Remove a photo. Delegates to PhotosService, which owns the ordering
   * (row first, then the remote file) and the best-effort remote delete.
   */
  async removePhoto(eventId: string, userId: string, fileId: string) {
    await this.assertOrganizer(eventId, userId);

    return this.photosService.remove('event', eventId, fileId);
  }

  // --- Step 4: discovery, likes, templates --------------------------------

  /**
   * Idempotent like. The unique index does the real work — a second call hits
   * the duplicate and leaves `likeCount` alone rather than double-counting.
   */
  async like(eventId: string, userId: string) {
    const event = await this.eventModel.findById(eventId).select('_id').lean();
    if (!event) throw new NotFoundException('Event not found');

    const result = await this.likeModel.updateOne(
      {
        eventId: new Types.ObjectId(eventId),
        userId: new Types.ObjectId(userId),
      },
      {
        $setOnInsert: {
          eventId: new Types.ObjectId(eventId),
          userId: new Types.ObjectId(userId),
        },
      },
      { upsert: true },
    );

    // upsertedCount is 0 when the like already existed — only count new rows.
    if (result.upsertedCount) {
      await this.eventModel.updateOne(
        { _id: new Types.ObjectId(eventId) },
        { $inc: { likeCount: 1 } },
      );
    }

    return { message: 'Event liked' };
  }

  /** Unlike. Also idempotent: removing a like that isn't there is a no-op. */
  async unlike(eventId: string, userId: string) {
    const result = await this.likeModel.deleteOne({
      eventId: new Types.ObjectId(eventId),
      userId: new Types.ObjectId(userId),
    });

    if (result.deletedCount) {
      // The $gt guard keeps a double-unlike from driving the counter negative.
      await this.eventModel.updateOne(
        { _id: new Types.ObjectId(eventId), likeCount: { $gt: 0 } },
        { $inc: { likeCount: -1 } },
      );
    }

    return { message: 'Event unliked' };
  }

  /** The caller's templates, newest first. */
  async listTemplates(userId: string) {
    return this.templateModel
      .find({ ownerId: new Types.ObjectId(userId) })
      .sort({ createdAt: -1 })
      .lean();
  }

  async createTemplate(userId: string, dto: CreateEventTemplateDto) {
    if (dto.locationId) {
      await this.locationsService.assertCanEdit(dto.locationId, userId);
    }
    // Checked here as well as at event create, so a bad value fails when the
    // template is SAVED rather than months later when someone uses it. The
    // subType is judged against the same sport event create would resolve —
    // 'football' when the template names none.
    if (dto.sportType || dto.subType) {
      await this.sportTypesService.assertValid(
        dto.sportType ?? 'football',
        dto.subType,
      );
    }
    return this.templateModel.create({
      ...dto,
      ownerId: new Types.ObjectId(userId),
      groupId: dto.groupId ? new Types.ObjectId(dto.groupId) : null,
      locationId: dto.locationId ? new Types.ObjectId(dto.locationId) : null,
      date: dto.date ? new Date(dto.date) : null,
    });
  }

  async removeTemplate(templateId: string, userId: string) {
    // Validate before constructing an ObjectId: a malformed id would otherwise
    // throw a raw BSONError (500) instead of the 404 the caller deserves.
    if (!Types.ObjectId.isValid(templateId)) {
      throw new NotFoundException('Template not found');
    }

    const template = await this.templateModel.findById(templateId);
    if (!template) throw new NotFoundException('Template not found');
    if (template.ownerId.toString() !== userId) {
      throw new ForbiddenException('You can only delete your own templates');
    }
    await this.templateModel.deleteOne({
      _id: new Types.ObjectId(templateId),
    });
    return { message: 'Template deleted successfully' };
  }

  /** Joined player ids as strings, in join order. */
  // --- Guests (+1 / +2) ---------------------------------------------------

  /**
   * A joined member brings a guest who has no account.
   *
   * Created `pending`: the guest is not on the roster and does not count toward
   * capacity until an organizer approves them, which is the whole point of the
   * flow. `joinedCount` is therefore NOT touched here.
   *
   * Gated to `join`, like every other roster change. The cap counts
   * non-rejected rows only - counting rejections would let a member add, be
   * rejected, and retry forever.
   */
  async addGuest(eventId: string, sponsorId: string, dto: AddGuestDto) {
    const event = await this.eventModel.findById(eventId);
    if (!event) throw new NotFoundException('Event not found');
    // No plus-ones on a challenge: both squads are assigned group members,
    // and the shuffle's side-split relies on every player having a side.
    if (event.type === 'challenge') {
      throw new BadRequestException(
        'A challenge event takes no guests — rosters are assigned by the group admins',
      );
    }
    if (!canJoin(event.status)) {
      throw new BadRequestException(
        'Guests can only be added while registration is open',
      );
    }

    // Checked BEFORE the roster lookup on purpose: a non-member asking about a
    // guests-disabled event should hear "this event does not allow guests"
    // rather than "join first", since joining would not help them.
    if (!event.isAllowExtraPlayer) {
      throw new BadRequestException('This event does not allow extra players');
    }

    // Only someone playing may bring someone. An organizer who never joined
    // has no roster row and so no guest allowance of their own.
    // The sponsor's name is populated because it seeds the default guestName —
    // cheaper than injecting the User model into this service for one string.
    const sponsor = await this.playerModel
      .findOne({
        eventId: new Types.ObjectId(eventId),
        userId: new Types.ObjectId(sponsorId),
        status: 'joined',
      })
      .populate('userId', 'name');
    if (!sponsor) {
      throw new ForbiddenException('Join the event before adding a guest');
    }

    // The +2 allowance is for ordinary members. A group OWNER or ADMIN is
    // organising the event, so they add guests on the event's behalf rather
    // than bringing their own — filling a short-handed side is exactly their
    // job — and the allowance does not apply to them.
    //
    // Deliberately NARROWER than `assertOrganizer`, which also accepts the
    // event's creator. Creating an event is not a position of trust in the
    // group: anyone who can create one would otherwise grant themselves an
    // unlimited allowance. The two checks differ on purpose.
    //
    // No maxPlayers bound either: capacity is a SOFT limit for guests
    // everywhere else on this branch — an approved guest may push the roster
    // past it — so binding it only here would be inconsistent.
    const isGroupManager = event.groupId
      ? !!(await this.memberModel.exists({
          groupId: event.groupId,
          userId: new Types.ObjectId(sponsorId),
          status: 'approved',
          role: { $in: [...ORGANIZER_ROLES] },
        }))
      : false;

    if (!isGroupManager) {
      const alreadyBrought = await this.playerModel.countDocuments({
        eventId: new Types.ObjectId(eventId),
        addedByUserId: new Types.ObjectId(sponsorId),
        status: 'joined',
        approval: { $ne: 'rejected' },
      });
      if (alreadyBrought >= MAX_GUESTS_PER_MEMBER) {
        throw new BadRequestException(
          `You can add at most ${MAX_GUESTS_PER_MEMBER} guests`,
        );
      }
    }

    // Bulk add (2026-11-20): `count` creates several NUMBERED guests in one
    // call — "mg mg 1", "mg mg 2", ... Only for an owner/admin, who has no
    // allowance; a member's +2 is added one at a time as before.
    if (dto.count !== undefined) {
      if (dto.count > 1 && !isGroupManager) {
        throw new ForbiddenException(
          'Only a group owner or admin can add several guests at once',
        );
      }
      const names = await this.numberedGuestNames(
        eventId,
        sponsorId,
        sponsor,
        dto.guestName?.trim() || null,
        dto.count,
      );
      const joinedAt = new Date();
      const guests = await this.playerModel.insertMany(
        names.map((guestName) => ({
          eventId: new Types.ObjectId(eventId),
          type: 'guest',
          guestName,
          addedByUserId: new Types.ObjectId(sponsorId),
          approval: 'pending',
          status: 'joined',
          joinedAt,
        })),
      );
      return {
        message: `${guests.length} guest(s) added`,
        guests: guests.map((g) => g.toJSON()),
      };
    }

    const guest = await this.playerModel.create({
      eventId: new Types.ObjectId(eventId),
      type: 'guest',
      guestName:
        dto.guestName?.trim() ||
        (await this.defaultGuestName(eventId, sponsorId, sponsor)),
      addedByUserId: new Types.ObjectId(sponsorId),
      approval: 'pending',
      status: 'joined',
      joinedAt: new Date(),
    });

    return guest.toJSON();
  }

  /**
   * `<sponsor name> guest <n>` — the name used when the client sends none.
   *
   * Lets the UI offer a bare "+ Add Guest" button with nothing to type, while
   * still producing something an organizer can tell apart on an approval list.
   *
   * The sequence counts EVERY guest row this sponsor has ever created for the
   * event, including rejected and withdrawn ones. Numbering off the live
   * allowance instead would reuse "guest 1" after a rejection and collide with
   * the rejected row's own name.
   */
  private async defaultGuestName(
    eventId: string,
    sponsorId: string,
    sponsor: EventPlayerDocument,
  ): Promise<string> {
    const everBrought = await this.playerModel.countDocuments({
      eventId: new Types.ObjectId(eventId),
      addedByUserId: new Types.ObjectId(sponsorId),
      type: 'guest',
    });

    // `userId` is populated to a user document here, not an id.
    const sponsorName = (
      sponsor.userId as unknown as { name?: string } | null
    )?.name?.trim();

    return sponsorName
      ? `${sponsorName} guest ${everBrought + 1}`
      : // No readable name to borrow — still numbered, so two guests from the
        // same member never share a label.
        `Guest ${everBrought + 1}`;
  }

  /**
   * `count` guest names for a bulk add.
   *
   * With a base name, "<base> <n>" numbered after the highest "<base> <n>"
   * already on the event (any sponsor, any state — a rejected "mg mg 3" still
   * holds its number), so a second batch never repeats a name. Without one,
   * the default "<sponsor name> guest <n>" sequence.
   */
  private async numberedGuestNames(
    eventId: string,
    sponsorId: string,
    sponsor: EventPlayerDocument,
    base: string | null,
    count: number,
  ): Promise<string[]> {
    if (!base) {
      // defaultGuestName gives the NEXT one; its prefix is reused for the rest.
      const first = await this.defaultGuestName(eventId, sponsorId, sponsor);
      const match = /^(.*) (\d+)$/.exec(first)!;
      const start = Number(match[2]);
      return Array.from(
        { length: count },
        (_, i) => `${match[1]} ${start + i}`,
      );
    }

    const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`^${escaped} (\\d+)$`, 'i');
    const existing = await this.playerModel
      .find({
        eventId: new Types.ObjectId(eventId),
        type: 'guest',
        guestName: { $regex: pattern },
      })
      .select('guestName')
      .lean();
    const highest = existing.reduce((max, row) => {
      const n = Number(pattern.exec(row.guestName ?? '')?.[1] ?? 0);
      return n > max ? n : max;
    }, 0);
    return Array.from(
      { length: count },
      (_, i) => `${base} ${highest + i + 1}`,
    );
  }

  /**
   * Guests on an event.
   *
   * An organizer sees every guest, because they are the one deciding. Anyone
   * else sees approved guests (they are playing, so they are public) plus their
   * OWN pending and rejected ones - a member should be able to see the decision
   * on someone they brought without reading everyone else's pending list.
   */
  async listGuests(eventId: string, userId: string) {
    const event = await this.eventModel.findById(eventId).select('_id').lean();
    if (!event) throw new NotFoundException('Event not found');

    const filter: Record<string, unknown> = {
      eventId: event._id,
      type: 'guest',
      status: 'joined',
    };

    if (!(await this.isOrganizer(eventId, userId))) {
      filter.$or = [
        { approval: 'approved' },
        { addedByUserId: new Types.ObjectId(userId) },
      ];
    }

    return this.playerModel
      .find(filter)
      .populate('addedByUserId', 'name username displayName profileImage')
      .sort({ createdAt: 1 })
      .lean();
  }

  /**
   * Organizer approves or rejects a guest.
   *
   * Approving is what puts them on the roster, so this is where `joinedCount`
   * moves. Capacity is a SOFT limit by decision: an approved guest may push the
   * event past `maxPlayers` rather than being refused, because a guest arriving
   * with a member is a fact on the ground rather than a booking to validate.
   * `isFull` therefore reports true and joining closes for everyone else, which
   * is the intended effect.
   *
   * Idempotent per target state: re-approving an approved guest does not
   * increment twice.
   */
  async setGuestApproval(
    eventId: string,
    organizerId: string,
    guestId: string,
    dto: SetGuestApprovalDto,
  ) {
    await this.assertOrganizer(eventId, organizerId);

    if (!Types.ObjectId.isValid(guestId)) {
      throw new BadRequestException('Invalid guest id');
    }

    const guest = await this.playerModel.findOne({
      _id: new Types.ObjectId(guestId),
      eventId: new Types.ObjectId(eventId),
      type: 'guest',
    });
    if (!guest) throw new NotFoundException('Guest not found for this event');

    const was = guest.approval;
    if (was === dto.approval) return guest.toJSON();

    guest.approval = dto.approval;
    await guest.save();

    // Only a transition into or out of `approved` moves the count.
    if (dto.approval === 'approved') {
      await this.eventModel.updateOne(
        { _id: guest.eventId },
        { $inc: { joinedCount: 1 } },
      );
    } else if (was === 'approved') {
      await this.eventModel.updateOne(
        { _id: guest.eventId, joinedCount: { $gt: 0 } },
        { $inc: { joinedCount: -1 } },
      );
      await this.promoteFromWaitlist(guest.eventId);
    }

    return guest.toJSON();
  }

  /**
   * Withdraw a guest - by their sponsor, or by an organizer.
   *
   * Cancels rather than deletes, matching how a registered player leaves, so
   * the row survives as a record of who was brought and what was decided.
   */
  async removeGuest(eventId: string, requesterId: string, guestId: string) {
    if (!Types.ObjectId.isValid(guestId)) {
      throw new BadRequestException('Invalid guest id');
    }

    const guest = await this.playerModel.findOne({
      _id: new Types.ObjectId(guestId),
      eventId: new Types.ObjectId(eventId),
      type: 'guest',
      status: 'joined',
    });
    if (!guest) throw new NotFoundException('Guest not found for this event');

    const isSponsor = String(guest.addedByUserId) === requesterId;
    if (!isSponsor && !(await this.isOrganizer(eventId, requesterId))) {
      throw new ForbiddenException(
        'Only the member who added this guest, or an organizer, can remove them',
      );
    }

    await this.cancelGuestRows([guest]);
    await this.promoteFromWaitlist(eventId);
    return { message: 'Guest removed' };
  }

  /**
   * Cancels guest rows and gives back the capacity the approved ones held.
   *
   * Shared by `removeGuest` and the sponsor cascade so the count is adjusted in
   * exactly one place - a guest whose approval never landed was never counted,
   * so only approved rows decrement.
   */
  private async cancelGuestRows(guests: EventPlayerDocument[]) {
    if (!guests.length) return;

    const approved = guests.filter((g) => g.approval === 'approved').length;

    await this.playerModel.updateMany(
      { _id: { $in: guests.map((g) => g._id) } },
      { $set: { status: 'cancelled' } },
    );

    if (approved > 0) {
      await this.eventModel.updateOne(
        { _id: guests[0].eventId, joinedCount: { $gte: approved } },
        { $inc: { joinedCount: -approved } },
      );
    }
  }

  /**
   * Removes the guests a departing member brought.
   *
   * A guest exists only as somebody's plus-one: with their sponsor gone there
   * is nobody vouching for them, nobody paying for them (the sponsor covers a
   * guest by decision), and nobody to arrive with. Leaving them on the roster
   * would quietly convert them into an unattached player.
   *
   * Called from both exits - the member leaving of their own accord, and an
   * organizer removing them.
   */
  private async cascadeGuestsOfSponsor(eventId: string, sponsorId: string) {
    const guests = await this.playerModel.find({
      eventId: new Types.ObjectId(eventId),
      addedByUserId: new Types.ObjectId(sponsorId),
      status: 'joined',
    });
    await this.cancelGuestRows(guests);
    return guests.length;
  }

  // --- Payments -----------------------------------------------------------

  /**
   * Payment standing per member for an event, one page at a time.
   *
   * Role-aware rather than two routes: the CASHIER (who reviews) and the
   * organizer (owner/admin/creator — oversight) get every member; anyone
   * else gets only their own line — a member has no business reading who
   * else has paid.
   *
   * One line per MEMBER, not per payment row: "unpaid" is mostly the absence
   * of a row, so a list of rows alone could never answer `?status=unpaid`.
   * Members are the joined registered roster plus anyone holding a payment
   * row (a member who paid then left — that money was received). Guests are
   * covered by their sponsor and anonymous players have no account, so
   * neither is billed — same scope as the finance summary.
   *
   * `paid` means nothing is owed at the current price (`memberBalance`
   * APPROVED / OVERPAID); everything else — no row, awaiting review,
   * rejected, part-paid after a price rise — is `unpaid`. `balanceStatus`
   * keeps the finer distinction for the client.
   *
   * Ordered by member id, which is also the cursor: rosters are small, so
   * the lines are derived in memory and paged after filtering.
   */
  async listPayments(
    eventId: string,
    userId: string,
    opts: {
      status?: 'paid' | 'unpaid';
      limit?: number;
      cursor?: string;
    } = {},
  ) {
    const event = await this.eventModel
      .findById(eventId)
      .select(
        '_id groupId createdBy price additionalPrice takeAdditionalPrice updatedPrice type checkInEnabled',
      )
      .lean();
    if (!event) throw new NotFoundException('Event not found');

    const pageSize = clampLimit(opts.limit ?? NaN);
    const after = opts.cursor ? decodeCursor(opts.cursor).i : null;

    const seesAll =
      (await this.isOrganizer(eventId, userId)) ||
      (await this.isPaymentReviewer(event, userId));
    const own = seesAll ? {} : { userId: new Types.ObjectId(userId) };
    const ownPayment = seesAll ? {} : { memberId: new Types.ObjectId(userId) };

    const [players, payments] = await Promise.all([
      this.playerModel
        .find({
          eventId: event._id,
          status: 'joined',
          userId: { $exists: true, $ne: null },
          // With check-in on, a no-show owes nothing. A no-show who already
          // paid still appears through their payment row below.
          ...chargeablePlayerFilter(event),
          ...own,
        })
        .select('userId')
        .lean(),
      this.paymentModel.find({ eventId: event._id, ...ownPayment }).lean(),
    ]);

    const feeCents = feePerPlayerCents(event);
    const priceCents = pricePerPlayerCents(event);
    const byMember = new Map(payments.map((p) => [p.memberId.toString(), p]));
    const memberIds = [
      ...new Set([
        ...players.map((p) => p.userId!.toString()),
        ...byMember.keys(),
      ]),
    ].sort();

    const lines = memberIds
      .filter((id) => after === null || id > after)
      .map((memberId) => {
        const payment = byMember.get(memberId) ?? null;
        const balance = memberBalance(payment, priceCents, feeCents);
        const paid =
          balance.status === 'APPROVED' || balance.status === 'OVERPAID';
        return {
          memberId,
          paymentStatus: (paid ? 'paid' : 'unpaid') as 'paid' | 'unpaid',
          balanceStatus: balance.status,
          paidAmount: fromCents(balance.paidCents),
          owedAmount: fromCents(balance.owedCents),
          payment,
        };
      })
      .filter((line) => !opts.status || line.paymentStatus === opts.status);

    const page = toPage(lines.slice(0, pageSize + 1), pageSize, (line) => ({
      i: line.memberId,
    }));

    const users = await this.userModel
      .find({
        _id: { $in: page.items.map((l) => new Types.ObjectId(l.memberId)) },
      })
      .select('name username displayName profileImage')
      .lean();
    const userById = new Map(users.map((u) => [u._id.toString(), u]));

    return {
      ...page,
      items: page.items.map(({ memberId, ...line }) => ({
        member: userById.get(memberId) ?? { _id: memberId },
        ...line,
      })),
    };
  }

  /**
   * Who may review this event's payments: the group's cashier, or the event
   * creator when the event has no group. Returns the reviewer check result —
   * throws when a group has NO cashier, because that is an owner problem
   * ("appoint one"), not a permission problem of the caller.
   */
  private async assertPaymentReviewer(
    event: { groupId?: Types.ObjectId | null; createdBy: Types.ObjectId },
    userId: string,
  ) {
    if (event.groupId) {
      const group = await this.groupModel
        .findById(event.groupId)
        .select('cashierId')
        .lean();
      if (!group?.cashierId) {
        throw new BadRequestException(
          'This group has no cashier yet — ask the owner to appoint one ' +
            '(PATCH /groups/:id/cashier)',
        );
      }
      if (group.cashierId.toString() !== userId) {
        throw new ForbiddenException(
          'Only the group cashier can review payments',
        );
      }
      return;
    }
    if (event.createdBy.toString() !== userId) {
      throw new ForbiddenException(
        'Only the event creator can review payments for a non-group event',
      );
    }
  }

  /** A user's display name for ledger notes; null when unknown. */
  private async memberDisplayName(userId: string): Promise<string | null> {
    const user = await this.userModel
      .findById(userId)
      .select('name username displayName')
      .lean();
    const u = user as {
      name?: string;
      username?: string;
      displayName?: string;
    } | null;
    return u?.displayName || u?.name || u?.username || null;
  }

  /** True when `userId` is this event's payment reviewer, without throwing. */
  private async isPaymentReviewer(
    event: { groupId?: Types.ObjectId | null; createdBy: Types.ObjectId },
    userId: string,
  ): Promise<boolean> {
    try {
      await this.assertPaymentReviewer(event, userId);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * A member submits THEIR OWN payment for review (spec: Payment After
   * Event). Cash is a bare claim; bank transfer must carry the receipt
   * screenshot. This REPLACED organizer direct-marking (2026-10-03): every
   * paid status now comes from a submission the cashier approved, so the
   * trail — who claimed, with what proof, who verified — is complete.
   *
   * Resubmission is allowed from `submitted` (replace your own claim) and
   * `rejected` (fix what the cashier flagged). An `approved` payment refuses
   * further writes — UNLESS the cashier has since raised the price
   * (`PATCH /events/:id/fee`) and the member is part-paid: then this is the
   * top-up, for the difference only. The upsert plus the unique
   * (eventId, memberId) index keep it one row per member throughout.
   *
   * Each submission records `amount`, what it is for (the balance owed
   * now), and carries forward `paidAmount`, what was approved before it.
   */
  async submitPayment(
    eventId: string,
    userId: string,
    dto: SubmitPaymentDto,
    file?: Express.Multer.File,
  ) {
    const event = await this.eventModel
      .findById(eventId)
      .select(
        'title groupId createdBy price additionalPrice takeAdditionalPrice updatedPrice type checkInEnabled',
      )
      .lean();
    if (!event) throw new NotFoundException('Event not found');

    // Only someone actually on the roster can owe for the event.
    const player = await this.playerModel.findOne({
      eventId: new Types.ObjectId(eventId),
      userId: new Types.ObjectId(userId),
      status: 'joined',
    });
    if (!player) {
      throw new BadRequestException(
        'Only players who joined this event can submit a payment',
      );
    }
    if (usesCheckIn(event) && !player.checkInTime) {
      throw new BadRequestException(
        'You did not check in to this event, so you are not charged',
      );
    }

    if (dto.method === 'bank_transfer' && !file) {
      throw new BadRequestException(
        'A receipt image (`file`) is required for a bank transfer payment',
      );
    }

    const existing = await this.paymentModel.findOne({
      eventId: new Types.ObjectId(eventId),
      memberId: new Types.ObjectId(userId),
    });
    const feeCents = feePerPlayerCents(event);
    const balance = memberBalance(
      existing,
      pricePerPlayerCents(event),
      feeCents,
    );
    if (existing?.status === 'approved' && balance.owedCents === 0) {
      throw new BadRequestException(
        'This payment is already approved — nothing left to submit',
      );
    }
    // A top-up on an approved row keeps that approval's receipt: it is the
    // evidence for money already counted, and the row has one proof slot.
    const keepPreviousProof = existing?.status === 'approved';

    // Proof only for bank transfers; a stray file on a cash claim is ignored
    // rather than stored, so a cash row can never carry a misleading image.
    let proofUrl: string | null = null;
    let proofFileId: string | null = null;
    if (dto.method === 'bank_transfer' && file) {
      const uploaded = await this.imagekit.upload(
        file.buffer,
        `${eventId}-payment-${userId}-${Date.now()}`,
        'payment-proofs',
      );
      proofUrl = uploaded.url;
      proofFileId = uploaded.fileId;
    }
    // The replaced proof is deleted AFTER the new upload succeeded, so a
    // failed resubmission never leaves the row pointing at a dead file.
    if (existing?.proofFileId && !keepPreviousProof) {
      try {
        await this.imagekit.deleteFile(existing.proofFileId);
      } catch (err) {
        this.logger.warn(
          `Failed to delete replaced payment proof ${existing.proofFileId}: ${err}`,
        );
      }
    }

    const row = await this.paymentModel.findOneAndUpdate(
      {
        eventId: new Types.ObjectId(eventId),
        memberId: new Types.ObjectId(userId),
      },
      {
        $set: {
          method: dto.method,
          status: 'submitted',
          proofUrl,
          proofFileId,
          submittedAt: new Date(),
          amount: fromCents(balance.owedCents),
          paidAmount: fromCents(balance.paidCents),
          // A fresh submission voids the previous verdict.
          reviewedBy: null,
          reviewedAt: null,
          rejectReason: null,
        },
      },
      { new: true, upsert: true },
    );

    // Tell whoever reviews — the cashier, or the creator for a non-group
    // event. Best-effort: a notification failure must not lose the payment.
    const reviewerId = event.groupId
      ? (
          await this.groupModel
            .findById(event.groupId)
            .select('cashierId')
            .lean()
        )?.cashierId?.toString()
      : event.createdBy.toString();
    if (reviewerId && reviewerId !== userId) {
      try {
        await this.notificationsService.create({
          userId: reviewerId,
          title: 'Payment submitted',
          body:
            `A ${dto.method === 'cash' ? 'cash' : 'bank transfer'} payment ` +
            `for '${event.title}' is waiting for review`,
          type: 'event',
          refId: eventId,
        });
      } catch (err) {
        this.logger.warn(`Payment-submitted notification failed: ${err}`);
      }
    }

    return row;
  }

  /**
   * The cashier's verdict on one member's submission.
   *
   * Cashier only for group events (BLOCKED — not falling back to anyone —
   * while the group has no cashier); event creator for non-group events.
   * Re-reviewing is allowed in both directions so a mistaken verdict can be
   * corrected without a resubmission; every verdict stamps who and when.
   */
  async reviewPayment(
    eventId: string,
    requesterId: string,
    memberId: string,
    dto: ReviewPaymentDto,
  ) {
    const event = await this.eventModel.findById(eventId);
    if (!event) throw new NotFoundException('Event not found');
    await this.assertPaymentReviewer(event, requesterId);

    if (!Types.ObjectId.isValid(memberId)) {
      throw new BadRequestException('Invalid member id');
    }
    const row = await this.paymentModel.findOne({
      eventId: new Types.ObjectId(eventId),
      memberId: new Types.ObjectId(memberId),
    });
    if (!row) {
      throw new NotFoundException(
        'That member has not submitted a payment for this event',
      );
    }

    // Money bookkeeping: approving adds this submission's amount to the
    // row's paid total; un-approving (approved -> rejected) takes it back.
    // Re-confirming the same verdict moves nothing.
    const feeCents = feePerPlayerCents(event);
    const paidBefore = paidCents(row, feeCents);
    const submitted = submissionCents(
      row,
      pricePerPlayerCents(event),
      feeCents,
    );
    let paidAfter = paidBefore;
    if (dto.action === 'approve' && row.status !== 'approved') {
      paidAfter = paidBefore + submitted;
    } else if (dto.action === 'reject' && row.status === 'approved') {
      paidAfter = Math.max(0, paidBefore - submitted);
    }

    row.status = dto.action === 'approve' ? 'approved' : 'rejected';
    row.rejectReason = dto.action === 'reject' ? (dto.reason ?? null) : null;
    row.reviewedBy = new Types.ObjectId(requesterId);
    row.reviewedAt = new Date();
    row.amount = fromCents(submitted);
    row.paidAmount = fromCents(paidAfter);

    if (event.groupId) {
      // On a SETTLED event the verdict also posts to the group fund
      // (LATE_PAYMENT / PAYMENT_REVERSAL) — in one transaction with the row,
      // so the ledger never disagrees with the payment.
      const memberName = await this.memberDisplayName(memberId);
      await this.financeService.runInTransaction(async (session) => {
        await row.save({ session });
        await this.financeService.onPaymentReviewed(session, {
          eventId,
          memberId,
          memberName,
          paidBeforeCents: paidBefore,
          paidAfterCents: paidAfter,
          reviewerId: requesterId,
        });
      });
    } else {
      await row.save();
    }

    try {
      await this.notificationsService.create({
        userId: memberId,
        title:
          dto.action === 'approve' ? 'Payment approved' : 'Payment rejected',
        body:
          dto.action === 'approve'
            ? `Your payment for '${event.title}' has been approved`
            : `Your payment for '${event.title}' was rejected: ${dto.reason}`,
        type: 'event',
        refId: eventId,
      });
    } catch (err) {
      this.logger.warn(`Payment-review notification failed: ${err}`);
    }

    return row;
  }

  // --- Group challenge -------------------------------------------------------

  /** Owner/admin gate on one specific group, with a caller-facing message. */
  private async assertSideAdmin(
    groupId: Types.ObjectId,
    userId: string,
    message: string,
  ) {
    const member = await this.memberModel.findOne({
      groupId,
      userId: new Types.ObjectId(userId),
      status: 'approved',
      role: { $in: ['owner', 'admin'] },
    });
    if (!member) throw new ForbiddenException(message);
  }

  /**
   * Challenge-team guard for `assignTeamPlayers`.
   *
   *  - Caller: a side's owner/admin edits only the team of their own side.
   *    The event creator with no side role left keeps control of both, in
   *    line with `assertOrganizer`.
   *  - Players: every id must have been assigned FOR this team's side
   *    (`EventPlayer.groupId`), so the clubs are never mixed by hand.
   */
  private async assertChallengeTeamSide(
    event: EventDocument,
    team: { name: string; groupId: Types.ObjectId | null },
    userId: string,
    roster: string[],
    skipCallerSideCheck: boolean,
  ) {
    const teamSide = team.groupId!.toString();

    if (!skipCallerSideCheck) {
      const side = await this.callerSide(event, userId);
      if (side && side.toString() !== teamSide) {
        throw new ForbiddenException(
          `${team.name} belongs to the other group — you can only edit your own group's team`,
        );
      }
    }

    if (!roster.length) return;
    const rows = await this.playerModel
      .find({
        eventId: event._id,
        userId: { $in: roster.map((id) => new Types.ObjectId(id)) },
        status: 'joined',
      })
      .select('userId groupId')
      .lean();
    const sideOf = new Map(
      rows.map((r) => [r.userId?.toString(), r.groupId?.toString()]),
    );
    const wrongSide = roster.find((id) => sideOf.get(id) !== teamSide);
    if (wrongSide) {
      throw new BadRequestException(
        `Player ${wrongSide} plays for the other group and cannot join ${team.name}`,
      );
    }
  }

  /**
   * The group (of the event's two sides) where the caller is owner/admin —
   * their SIDE. Null when they hold neither seat.
   */
  private async callerSide(
    event: EventDocument,
    userId: string,
  ): Promise<Types.ObjectId | null> {
    const sides = [event.groupId, event.opponentGroupId].filter(
      Boolean,
    ) as Types.ObjectId[];
    const member = await this.memberModel.findOne({
      groupId: { $in: sides },
      userId: new Types.ObjectId(userId),
      status: 'approved',
      role: { $in: ['owner', 'admin'] },
    });
    return member?.groupId ?? null;
  }

  /**
   * 400 while a challenge event's proposal is not yet accepted — the match
   * only exists on paper, so nothing downstream (roster, teams, shuffle,
   * lifecycle) may run. A no-op for normal events.
   */
  private assertProposalAccepted(event: {
    type?: string;
    proposedStatus?: string | null;
  }) {
    if (event.type === 'challenge' && event.proposedStatus !== 'accepted') {
      throw new BadRequestException(
        'The match proposal has not been accepted by the other group yet',
      );
    }
  }

  /**
   * Best-effort app notification to every owner/admin of one group: persisted
   * in-app row, live socket emit and FCM push (via `notifyUsers`). `create`
   * alone only stores the row, so the other side's phone never buzzes on a
   * proposal verdict or resubmission.
   */
  private async notifySideAdmins(
    groupId: Types.ObjectId,
    title: string,
    body: string,
    eventId: string,
  ) {
    try {
      const admins = await this.memberModel
        .find({
          groupId,
          status: 'approved',
          role: { $in: ['owner', 'admin'] },
        })
        .select('userId')
        .lean();
      await this.notificationsService.notifyUsers(
        admins.map((admin) => admin.userId.toString()),
        { title, body, type: 'event', refId: eventId },
      );
    } catch (err) {
      this.logger.warn(`Challenge event notification failed: ${err}`);
    }
  }

  /**
   * `POST /challenges/:id/event` — the proposal event for an ACCEPTED
   * challenge. One challenge, one event: the challenge stamps `eventId` and
   * refuses a second; a rematch is a new challenge.
   *
   * Either side's owner/admin may propose. The event belongs to the
   * proposer's group (`groupId`) with the other side on `opponentGroupId`,
   * is forced private, and starts with `proposedStatus: 'proposed'` — inert
   * until the other side accepts. Reuses the normal create(), so sportType
   * inheritance and validation apply — but NOT the weekly plan limit: a
   * challenge match is unlimited and does not use up a normal-event slot.
   */
  async createChallengeEvent(
    challengeId: string,
    userId: string,
    dto: CreateChallengeEventDto,
  ) {
    if (!Types.ObjectId.isValid(challengeId)) {
      throw new NotFoundException('Challenge not found');
    }
    const challenge = await this.challengeModel.findById(challengeId);
    if (!challenge) throw new NotFoundException('Challenge not found');
    if (challenge.status !== 'accepted') {
      throw new BadRequestException(
        challenge.status === 'proposed'
          ? 'The challenge has not been accepted yet'
          : 'This challenge was rejected',
      );
    }
    if (challenge.eventId) {
      throw new BadRequestException(
        'This challenge already has its match event — one challenge, one match',
      );
    }

    const side = await this.memberModel.findOne({
      groupId: {
        $in: [challenge.challengerGroupId, challenge.challengedGroupId],
      },
      userId: new Types.ObjectId(userId),
      status: 'approved',
      role: { $in: ['owner', 'admin'] },
    });
    if (!side) {
      throw new ForbiddenException(
        'Only an owner/admin of one of the two groups can propose the match event',
      );
    }
    const proposerGroupId = side.groupId;
    const opponentGroupId = proposerGroupId.equals(challenge.challengerGroupId)
      ? challenge.challengedGroupId
      : challenge.challengerGroupId;

    const { challengerColor, challengedColor, ...eventDto } = dto;
    const event = await this.create(
      userId,
      {
        ...eventDto,
        groupId: proposerGroupId.toString(),
        // Forced regardless of what was sent — a challenge match is the two
        // groups' business.
        isPublic: false,
      } as CreateEventDto,
      { skipPlanLimit: true },
    );

    event.type = 'challenge';
    event.challengeId = challenge._id;
    event.opponentGroupId = opponentGroupId;
    event.proposedStatus = 'proposed';
    event.proposalRejectReason = null;
    event.challengeColors = { challengerColor, challengedColor };
    event.isPublic = false;
    // No cap unless the proposer set one: the roster is admin-assigned with
    // no min/max by spec, so the schema default (12, for self-join events)
    // must not sneak in and make the match read as "full".
    if (eventDto.maxPlayers === undefined) {
      event.maxPlayers = null;
    }
    await event.save();

    challenge.eventId = event._id;
    await challenge.save();

    await this.notifySideAdmins(
      opponentGroupId,
      'Match proposal',
      `A match has been proposed for your challenge: '${event.title}' — review it`,
      event._id.toString(),
    );

    return event;
  }

  /**
   * The OTHER side's verdict on the proposal. Review rights live with the
   * opponent of the proposing group — the proposer cannot accept their own
   * terms. Accept unlocks the normal event lifecycle; reject stores the
   * reason the proposer will edit against.
   */
  async reviewProposal(
    eventId: string,
    userId: string,
    dto: ReviewProposalDto,
  ) {
    const event = await this.eventModel.findById(eventId);
    if (!event) throw new NotFoundException('Event not found');
    if (event.type !== 'challenge' || !event.opponentGroupId) {
      throw new BadRequestException(
        'Only a challenge event has a proposal to review',
      );
    }
    if (event.proposedStatus !== 'proposed') {
      throw new BadRequestException(
        `This proposal has already been ${event.proposedStatus}`,
      );
    }
    await this.assertSideAdmin(
      event.opponentGroupId,
      userId,
      'Only an owner/admin of the opposing group can review the proposal',
    );

    event.proposedStatus = dto.action === 'accept' ? 'accepted' : 'rejected';
    const rejecting = dto.action === 'reject';
    event.proposalRejectReason = rejecting ? (dto.reason ?? null) : null;
    event.proposalRejectLocationId =
      rejecting && dto.locationId ? new Types.ObjectId(dto.locationId) : null;
    event.proposalRejectDatetime =
      rejecting && dto.datetime ? new Date(dto.datetime) : null;
    await event.save();

    // The match is on: both side teams exist from this moment, so each
    // group's admins invite players straight into their own team.
    if (dto.action === 'accept') await this.ensureChallengeTeamsSafely(event);

    await this.notifySideAdmins(
      event.groupId as Types.ObjectId,
      dto.action === 'accept'
        ? 'Match proposal accepted'
        : 'Match proposal rejected',
      dto.action === 'accept'
        ? `'${event.title}' is on — assign your players`
        : `The proposal for '${event.title}' was rejected` +
            (dto.reason ? `: ${dto.reason}` : '') +
            ' — adjust the event and propose again',
      event._id.toString(),
    );

    return event;
  }

  /**
   * After a rejection, the proposer edits the event (both sides' admins are
   * organizers) and resubmits — EXPLICITLY, so an ordinary edit after
   * acceptance never silently reopens review.
   */
  async resubmitProposal(
    eventId: string,
    userId: string,
    dto: ResubmitProposalDto = {},
  ) {
    const event = await this.eventModel.findById(eventId);
    if (!event) throw new NotFoundException('Event not found');
    if (event.type !== 'challenge' || !event.opponentGroupId) {
      throw new BadRequestException('Only a challenge event has a proposal');
    }
    if (event.proposedStatus !== 'rejected') {
      throw new BadRequestException(
        event.proposedStatus === 'accepted'
          ? 'The proposal is already accepted'
          : 'The proposal is still awaiting review',
      );
    }
    await this.assertOrganizer(eventId, userId);

    // "date change need" is the most common rejection, so the fix can ride
    // the resubmission itself instead of needing a separate PATCH first.
    if (dto.date !== undefined) {
      event.date = new Date(dto.date);
    }
    event.proposedStatus = 'proposed';
    event.proposalRejectReason = null;
    event.proposalRejectLocationId = null;
    event.proposalRejectDatetime = null;
    await event.save();

    await this.notifySideAdmins(
      event.opponentGroupId,
      'Match proposal updated',
      `The proposal for '${event.title}' has been revised — review it again`,
      event._id.toString(),
    );

    return event;
  }

  /**
   * A challenge event's roster is ASSIGNED, side by side: each group's
   * owner/admin places their own approved members, and the row records which
   * group the player plays for. No minimum, no maximum — the spec leaves
   * squad size to the admins. Already-joined players are skipped rather than
   * erred, so assigning a corrected list is idempotent.
   */
  async assignPlayers(eventId: string, userId: string, dto: AssignPlayersDto) {
    const event = await this.eventModel.findById(eventId);
    if (!event) throw new NotFoundException('Event not found');
    if (event.type !== 'challenge') {
      throw new BadRequestException(
        'Players are assigned only on challenge events — this event uses POST /events/:id/join',
      );
    }
    this.assertProposalAccepted(event);
    if (!canJoin(event.status)) {
      throw new BadRequestException(
        'This event is no longer open for roster changes',
      );
    }

    const sideGroupId = await this.callerSide(event, userId);
    if (!sideGroupId) {
      throw new ForbiddenException(
        'Only an owner/admin of one of the two groups can assign players',
      );
    }

    // Assignment is an INVITATION (2026-10-14): rows start `invited` and the
    // player answers via POST /events/:id/invitation/respond. Until they
    // accept, they are not on the roster — not counted, not dealt into teams,
    // and the event stays out of their lists.
    const invited: string[] = [];
    const skipped: string[] = [];
    for (const targetId of dto.userIds) {
      const member = await this.memberModel.findOne({
        groupId: sideGroupId,
        userId: new Types.ObjectId(targetId),
        status: 'approved',
      });
      if (!member) {
        throw new BadRequestException(
          `'${targetId}' is not an approved member of your group`,
        );
      }

      const existing = await this.playerModel.findOne({
        eventId: event._id,
        userId: new Types.ObjectId(targetId),
      });
      if (existing?.status === 'joined' || existing?.status === 'invited') {
        skipped.push(targetId);
        continue;
      }
      if (existing) {
        // A declined (or unassigned) player can be invited again.
        existing.status = 'invited';
        existing.groupId = sideGroupId;
        existing.inviteRejectReason = null;
        await existing.save();
      } else {
        await this.playerModel.create({
          eventId: event._id,
          userId: new Types.ObjectId(targetId),
          status: 'invited',
          groupId: sideGroupId,
        });
      }
      invited.push(targetId);
    }

    // App notification to every newly invited player — in-app row, live
    // socket emit and FCM push in one fan-out (`create` alone only stores the
    // row, so the phone never buzzes). Skipped players were already invited
    // or joined and are not re-notified. `notifyUsers` never throws.
    if (invited.length) {
      await this.notificationsService.notifyUsers(invited, {
        title: 'Challenge match invitation',
        body:
          `You have been invited to the challenge match '${event.title}' — ` +
          'accept or decline',
        type: 'event',
        refId: event._id.toString(),
      });
    }

    // New invitations reopen the squad: the side is no longer ready.
    if (invited.length) await this.clearSideReady(event, sideGroupId);

    // Events accepted before side teams were pre-built get theirs here.
    await this.ensureChallengeTeamsSafely(event);
    const team = await this.teamModel
      .findOne({ eventId: event._id, groupId: sideGroupId })
      .select('_id name')
      .lean();

    return {
      message: `${invited.length} player(s) invited`,
      invited,
      skipped,
      teamId: team?._id ?? null,
      teamName: team?.name ?? null,
    };
  }

  /**
   * A challenge side declares its squad final — `POST /events/:id/side/ready`.
   *
   * Each side's owner/admin marks their OWN side. Marking ready needs at least
   * one accepted player on that side; any invitations on that side still
   * unanswered are withdrawn (cancelled, players notified), since marking
   * ready finalises the squad. When the second side marks ready
   * the server moves the event `join -> ready_to_play` and builds the two side
   * teams from the roster — nobody creates teams by hand.
   *
   * `ready: false` takes it back while the event is still in `join`.
   */
  async setSideReady(eventId: string, userId: string, dto: SideReadyDto) {
    const ready = dto.ready ?? true;
    const event = await this.eventModel.findById(eventId);
    if (!event) throw new NotFoundException('Event not found');
    if (event.type !== 'challenge' || !event.opponentGroupId) {
      throw new BadRequestException(
        'Only a challenge event has sides to mark ready',
      );
    }
    this.assertProposalAccepted(event);
    if (event.status !== 'join') {
      throw new BadRequestException(
        `Readiness can only change while the event is in join (event is '${event.status}')`,
      );
    }

    const sideGroupId = await this.resolveCallerSide(
      event,
      userId,
      dto.groupId,
    );
    const field = this.readyFieldFor(event, sideGroupId);
    const otherField =
      field === 'hostReadyAt' ? 'opponentReadyAt' : 'hostReadyAt';
    const otherSide =
      field === 'hostReadyAt'
        ? event.opponentGroupId
        : (event.groupId as Types.ObjectId);

    if (!ready) {
      await this.eventModel.updateOne(
        { _id: event._id, status: 'join' },
        { $set: { [field]: null } },
      );
      if (event[field]) {
        await this.notifySideAdmins(
          otherSide,
          'Opponent not ready',
          `The other group is no longer ready for '${event.title}'`,
          event._id.toString(),
        );
      }
      return { message: 'Your side is no longer ready', ready: false };
    }

    const joined = await this.playerModel.countDocuments({
      eventId: event._id,
      groupId: sideGroupId,
      status: 'joined',
    });
    if (joined < 1) {
      throw new BadRequestException(
        'At least one of your players must accept the invitation before your side can be ready',
      );
    }

    // Marking ready finalises the squad: invitations nobody answered are
    // withdrawn so they cannot be accepted later (which would clear the flag).
    const withdrawn = await this.withdrawPendingInvitations(event, sideGroupId);

    // Atomic: two admins marking ready at once must not both miss each other.
    const updated = await this.eventModel.findOneAndUpdate(
      { _id: event._id, status: 'join' },
      { $set: { [field]: new Date() } },
      { new: true },
    );
    if (!updated) {
      throw new BadRequestException('The event is no longer in join');
    }

    if (!updated[otherField]) {
      await this.notifySideAdmins(
        otherSide,
        'Opponent is ready',
        `The other group is ready for '${event.title}' — assign your players and mark your side ready`,
        event._id.toString(),
      );
      return {
        message: 'Your side is ready — waiting for the other group',
        ready: true,
        status: 'join',
        withdrawn,
      };
    }

    // Both ready. Only ONE caller wins this guarded transition.
    const moved = await this.eventModel.findOneAndUpdate(
      {
        _id: event._id,
        status: 'join',
        hostReadyAt: { $ne: null },
        opponentReadyAt: { $ne: null },
      },
      { $set: { status: 'ready_to_play' } },
      { new: true },
    );
    if (!moved) {
      return {
        message: 'Your side is ready',
        ready: true,
        status: updated.status,
        withdrawn,
      };
    }

    await this.notifyRosterOfStatus(moved, 'join', userId);
    await this.notifySideAdmins(
      otherSide,
      'Match is ready to play',
      `Both groups are ready — '${event.title}' is ready to play`,
      event._id.toString(),
    );

    // The two side teams already exist (built on proposal accept and kept in
    // step with each side's accepted roster) — finalise them in place and add
    // the fixtures, so team ids, captaincies and formations survive. Falls
    // back to a full rebuild if that fails. Best-effort: the status move
    // stands either way, and an organizer can still generate/shuffle by hand
    // in ready_to_play.
    try {
      await this.finalizeChallengeTeams(moved);
    } catch (err) {
      this.logger.warn(`Challenge team finalise failed for ${eventId}: ${err}`);
      try {
        await this.shuffleTeams(eventId, userId);
      } catch (err2) {
        this.logger.warn(`Auto team build failed for ${eventId}: ${err2}`);
      }
    }

    return {
      message: 'Both groups are ready — the match is ready to play',
      ready: true,
      status: 'ready_to_play',
      withdrawn,
    };
  }

  /**
   * Cancels every still-`invited` row on one side of a challenge and tells
   * those players their invitation was withdrawn. Returns their user ids.
   * Invited rows never counted toward joinedCount, so nothing to decrement.
   */
  private async withdrawPendingInvitations(
    event: EventDocument,
    sideGroupId: Types.ObjectId,
  ): Promise<string[]> {
    const pending = await this.playerModel
      .find({ eventId: event._id, groupId: sideGroupId, status: 'invited' })
      .select('_id userId')
      .lean();
    if (!pending.length) return [];

    // Guarded on status so a row accepted in the meantime is left alone.
    await this.playerModel.updateMany(
      { _id: { $in: pending.map((r) => r._id) }, status: 'invited' },
      { $set: { status: 'cancelled' } },
    );

    const userIds = pending
      .map((r) => r.userId?.toString())
      .filter(Boolean) as string[];
    for (const uid of userIds) {
      try {
        await this.notificationsService.create({
          userId: uid,
          title: 'Invitation withdrawn',
          body: `Your side finalised its squad for '${event.title}' — your invitation was withdrawn`,
          type: 'event',
          refId: event._id.toString(),
        });
      } catch (err) {
        this.logger.warn(`Withdrawal notification failed: ${err}`);
      }
    }
    return userIds;
  }

  /**
   * The caller's side for a side-scoped action. `requested` disambiguates a
   * caller who runs BOTH groups; otherwise the single side they admin.
   */
  private async resolveCallerSide(
    event: EventDocument,
    userId: string,
    requested?: string,
  ): Promise<Types.ObjectId> {
    if (requested) {
      const sides = [event.groupId, event.opponentGroupId].map(String);
      if (!sides.includes(requested)) {
        throw new BadRequestException(
          'groupId must be one of the two groups in this challenge',
        );
      }
      const gid = new Types.ObjectId(requested);
      await this.assertSideAdmin(
        gid,
        userId,
        'Only an owner/admin of that group can act for its side',
      );
      return gid;
    }
    const side = await this.callerSide(event, userId);
    if (!side) {
      throw new ForbiddenException(
        'Only an owner/admin of one of the two groups can mark a side ready',
      );
    }
    return side;
  }

  private readyFieldFor(
    event: { groupId?: Types.ObjectId | null },
    sideGroupId: Types.ObjectId,
  ): 'hostReadyAt' | 'opponentReadyAt' {
    return String(event.groupId) === String(sideGroupId)
      ? 'hostReadyAt'
      : 'opponentReadyAt';
  }

  /** A roster change on one side reopens it: that side is no longer ready. */
  private async clearSideReady(
    event: EventDocument,
    sideGroupId: Types.ObjectId,
  ) {
    if (event.type !== 'challenge') return;
    const field = this.readyFieldFor(event, sideGroupId);
    await this.eventModel.updateOne(
      { _id: event._id, status: 'join' },
      { $set: { [field]: null } },
    );
  }

  /**
   * [challenger, challenged] group ids — the order the side teams and their
   * fixtures use. From the CHALLENGE, since the proposer (`groupId`) may be
   * either side; falls back to the event's two groups.
   */
  private async challengeSidesOf(
    event: EventDocument,
  ): Promise<[Types.ObjectId, Types.ObjectId]> {
    const challenge = event.challengeId
      ? await this.challengeModel
          .findById(event.challengeId)
          .select('challengerGroupId challengedGroupId')
          .lean()
      : null;
    if (challenge) {
      return [challenge.challengerGroupId, challenge.challengedGroupId];
    }
    return [event.groupId as Types.ObjectId, event.opponentGroupId!];
  }

  /**
   * Group challenge teams (2026-11-20): the two side teams exist from the
   * moment the proposal is accepted — not only once both sides mark ready —
   * so each group's admins invite their members straight into their own team
   * and the app can show "your side vs opponent" from the start.
   *
   * Idempotent. A side that already has its team keeps it (id, captaincies,
   * formation survive); only a missing one is created, named by the agreed
   * jersey color. Each team's players are then synced from that side's
   * ACCEPTED roster — invited players are not on the team until they accept.
   */
  private async ensureChallengeTeams(event: EventDocument): Promise<void> {
    if (event.type !== 'challenge' || event.proposedStatus !== 'accepted') {
      return;
    }
    const sides = await this.challengeSidesOf(event);
    const names = [
      event.challengeColors?.challengerColor ?? String(TEAM_COLOURS[0]),
      event.challengeColors?.challengedColor ?? String(TEAM_COLOURS[1]),
    ];
    for (const [index, side] of sides.entries()) {
      await this.teamModel.updateOne(
        { eventId: event._id, groupId: side },
        {
          $setOnInsert: {
            name: names[index],
            players: [],
            guests: [],
            playerRoles: [],
            numberOfPlayers: 1,
            status: 'pending',
          },
        },
        { upsert: true },
      );
      await this.syncChallengeTeam(event, side);
    }
  }

  /** `ensureChallengeTeams` for side paths whose own work must not fail on it. */
  private async ensureChallengeTeamsSafely(event: EventDocument) {
    try {
      await this.ensureChallengeTeams(event);
    } catch (err) {
      this.logger.warn(`Challenge team sync failed for ${event._id}: ${err}`);
    }
  }

  /**
   * Makes one side's team match that side's accepted roster: `players`,
   * the squad size (a challenge squad has no cap, so the target IS the
   * squad), status, roles of players who left, `EventPlayer.team`, and the
   * team chat room.
   */
  private async syncChallengeTeam(
    event: EventDocument,
    side: Types.ObjectId,
  ): Promise<void> {
    const team = await this.teamModel.findOne({
      eventId: event._id,
      groupId: side,
    });
    if (!team) return;

    const rows = await this.playerModel
      .find({
        eventId: event._id,
        groupId: side,
        status: 'joined',
        userId: { $ne: null },
      })
      .select('userId')
      .sort({ joinedAt: 1 })
      .lean();
    const ids = rows.map((r) => r.userId as Types.ObjectId);
    const keep = new Set(ids.map(String));

    team.players = ids;
    team.numberOfPlayers = Math.max(1, ids.length);
    team.status = ids.length ? 'ready' : 'pending';
    team.playerRoles = (team.playerRoles ?? []).filter((entry) =>
      keep.has(entry.userId.toString()),
    );
    await team.save();

    await this.playerModel.updateMany(
      { eventId: event._id, team: team.name, userId: { $nin: ids } },
      { $set: { team: null } },
    );
    if (ids.length) {
      await this.playerModel.updateMany(
        { eventId: event._id, userId: { $in: ids } },
        { $set: { team: team.name } },
      );
    }
    await this.teamChatModel.updateOne(
      { eventId: event._id, team: team.name },
      {
        $setOnInsert: {
          eventId: event._id,
          team: team.name,
          archived: false,
        },
      },
      { upsert: true },
    );
  }

  /**
   * Both sides are ready: the side teams are final. Re-syncs them and adds the
   * fixtures (challenger first) if there are none yet. Throws when the two
   * side teams cannot be found, so the caller can fall back to a rebuild.
   */
  private async finalizeChallengeTeams(event: EventDocument): Promise<void> {
    await this.ensureChallengeTeams(event);
    const sides = (await this.challengeSidesOf(event)).map(String);
    const teams = await this.teamModel
      .find({ eventId: event._id })
      .select('name groupId')
      .lean();
    const ordered = sides.map((side) =>
      teams.find((t) => String(t.groupId) === side),
    );
    if (teams.length !== 2 || ordered.some((t) => !t)) {
      throw new Error(`expected 2 side teams, found ${teams.length}`);
    }

    if (await this.matchModel.exists({ eventId: event._id })) return;
    const eventId = event._id.toString();
    const duration =
      (await this.scheduledMatchDuration(eventId)) ??
      Math.max(
        1,
        Math.floor(
          (event.duration - MATCH_BUFFER_MINUTES) / DEFAULT_SHUFFLE_MATCHES,
        ),
      );
    const matchCount = matchCountFor(event.duration, duration);
    if (matchCount < 1) return;
    const fixtures = generateFixturesFilling(
      ordered.map((t) => t!.name),
      matchCount,
    );
    await this.matchModel.insertMany(
      fixtures.map((fixture) => ({
        ...fixture,
        eventId: event._id,
        duration,
      })),
    );
  }

  /**
   * The invited player's answer — `POST /events/:id/invitation/respond`.
   *
   * Accept puts them on the roster (status `joined`, joinedCount bumped) and
   * is what makes the event VISIBLE in their lists. Decline cancels the row,
   * keeping the optional reason for the admins; their side's admins are
   * notified so they can invite someone else.
   */
  async respondInvitation(
    eventId: string,
    userId: string,
    dto: RespondInvitationDto,
  ) {
    const event = await this.eventModel.findById(eventId);
    if (!event) throw new NotFoundException('Event not found');
    if (event.type !== 'challenge') {
      throw new BadRequestException('Only challenge events carry invitations');
    }

    const row = await this.playerModel.findOne({
      eventId: event._id,
      userId: new Types.ObjectId(userId),
      status: 'invited',
    });
    if (!row) {
      throw new NotFoundException(
        'You have no pending invitation for this event',
      );
    }

    if (dto.action === 'accept') {
      row.status = 'joined';
      row.joinedAt = new Date();
      row.inviteRejectReason = null;
      await row.save();
      await this.eventModel.updateOne(
        { _id: event._id },
        { $inc: { joinedCount: 1 } },
      );
      if (row.groupId) {
        await this.clearSideReady(event, row.groupId);
        // Accepting puts the player straight onto their side's team.
        await this.ensureChallengeTeamsSafely(event);
      }
      return { message: 'Invitation accepted — you are on the squad' };
    }

    row.status = 'cancelled';
    row.inviteRejectReason = dto.reason ?? null;
    await row.save();

    // Their side's admins hear about it so the slot can be refilled.
    if (row.groupId) {
      await this.notifySideAdmins(
        row.groupId,
        'Invitation declined',
        `A player declined the invitation to '${event.title}'` +
          (dto.reason ? `: ${dto.reason}` : ''),
        event._id.toString(),
      );
    }
    return { message: 'Invitation declined' };
  }

  /** The mirror of assignPlayers, for corrections. Either side's organizer. */
  async unassignPlayer(eventId: string, userId: string, targetUserId: string) {
    const event = await this.assertOrganizer(eventId, userId);
    if (event.type !== 'challenge') {
      throw new BadRequestException(
        'Players are unassigned only on challenge events',
      );
    }
    // The side teams are built from the roster on entering ready_to_play, so
    // the roster is frozen from then on — revert to join to change it.
    if (!canLeave(event.status)) {
      throw new BadRequestException(
        'The roster is frozen once the match is ready — move the event back to join to change it',
      );
    }
    if (!Types.ObjectId.isValid(targetUserId)) {
      throw new BadRequestException('Invalid user id');
    }

    // Joined AND still-invited rows both unassign — withdrawing an unanswered
    // invitation is the same administrative act.
    const row = await this.playerModel.findOne({
      eventId: event._id,
      userId: new Types.ObjectId(targetUserId),
      status: { $in: ['joined', 'invited'] },
    });
    if (!row) {
      throw new NotFoundException('That player is not assigned to this event');
    }

    const wasJoined = row.status === 'joined';
    row.status = 'cancelled';
    row.team = null;
    await row.save();
    if (row.groupId) {
      await this.clearSideReady(event, row.groupId);
      if (wasJoined) await this.ensureChallengeTeamsSafely(event);
    }
    // Only an ACCEPTED player ever counted.
    if (wasJoined) {
      await this.eventModel.updateOne(
        { _id: event._id, joinedCount: { $gt: 0 } },
        { $inc: { joinedCount: -1 } },
      );
    }

    return { message: 'Player unassigned' };
  }

  // --- Team member roles ---------------------------------------------------

  /**
   * Set one player's role within one team.
   *
   * Owner, admin or group captain. Only meaningful once players are assigned,
   * so the target must already be in `team.players` — a role on someone who is
   * not in the squad would be invisible and would linger if they never joined.
   *
   * `player` is the default and is stored as ABSENCE: setting it removes the
   * entry rather than writing `role: 'player'`. That keeps one representation
   * for the common case, so a player cannot be both absent and explicitly
   * default at once.
   */
  async setTeamMemberRole(
    eventId: string,
    teamId: string,
    targetUserId: string,
    requesterId: string,
    dto: SetTeamMemberRoleDto,
  ) {
    const event = await this.assertOrganizer(
      eventId,
      requesterId,
      TEAM_ROLE_MANAGER_ROLES,
    );
    if (!canModify(event.status)) {
      throw new BadRequestException(
        'This event is archived; team roles can no longer be changed',
      );
    }

    // The sport decides which special role exists: football names a captain,
    // badminton/tennis/other court sports name a referee.
    const leadRole = teamLeadRoleFor(event.sportType);
    if (dto.role !== DEFAULT_TEAM_MEMBER_ROLE && dto.role !== leadRole) {
      throw new BadRequestException(
        `'${dto.role}' is not a team role for ${event.sportType ?? 'this sport'} ` +
          `— use '${leadRole}'`,
      );
    }

    if (!Types.ObjectId.isValid(teamId)) {
      throw new BadRequestException('Invalid team id');
    }
    if (!Types.ObjectId.isValid(targetUserId)) {
      throw new BadRequestException('Invalid user id');
    }

    const team = await this.teamModel.findOne({
      _id: new Types.ObjectId(teamId),
      eventId: new Types.ObjectId(eventId),
    });
    if (!team) throw new NotFoundException('Team not found for this event');

    const isInSquad = team.players.some(
      (playerId) => playerId.toString() === targetUserId,
    );
    if (!isInSquad) {
      throw new BadRequestException(
        'That player is not in this team — assign them first',
      );
    }

    // One captain (or referee) per team: naming a new one hands the role over
    // — the previous holder is demoted to the default `player` (stored as
    // absence) in the same save, so there is never a moment with two.
    let replacedUserId: string | null = null;
    if (dto.role !== DEFAULT_TEAM_MEMBER_ROLE) {
      const previous = team.playerRoles.find(
        (entry) =>
          entry.role === dto.role && entry.userId.toString() !== targetUserId,
      );
      if (previous) replacedUserId = previous.userId.toString();
    }

    // Drop the target's existing entry (and the replaced holder's), then
    // re-add only if the role is non-default.
    team.playerRoles = team.playerRoles.filter((entry) => {
      const id = entry.userId.toString();
      return id !== targetUserId && id !== replacedUserId;
    });
    if (dto.role !== DEFAULT_TEAM_MEMBER_ROLE) {
      team.playerRoles.push({
        userId: new Types.ObjectId(targetUserId),
        role: dto.role,
      });
    }
    await team.save();

    return {
      message: `Role updated to '${dto.role}'`,
      teamId: String(team._id),
      userId: targetUserId,
      role: dto.role,
      // Set when this call demoted a previous holder of the same role, so the
      // client can update both players without refetching the team.
      replacedUserId,
      // Kept for existing football clients: the same id, only for captains.
      replacedCaptainId: dto.role === 'captain' ? replacedUserId : null,
    };
  }

  /**
   * Remove a player's team role, returning them to the default `player`.
   * Same permission, archive and squad checks as `setTeamMemberRole` — it is
   * that call with the default role, which is stored as absence.
   */
  removeTeamMemberRole(
    eventId: string,
    teamId: string,
    targetUserId: string,
    requesterId: string,
  ) {
    return this.setTeamMemberRole(eventId, teamId, targetUserId, requesterId, {
      role: DEFAULT_TEAM_MEMBER_ROLE,
    });
  }

  // --- Team formation -------------------------------------------------------

  /** True when `userId` holds the captain role on this team. */
  private isTeamCaptain(team: TeamDocument, userId: string): boolean {
    return team.playerRoles.some(
      (entry) => entry.userId.toString() === userId && entry.role === 'captain',
    );
  }

  /**
   * Set (or replace) a team's formation. Organizer or THIS team's captain.
   *
   * A full replace rather than a patch: a formation is one coherent picture —
   * swapping the shape without restating who stands where has no sensible
   * meaning, so partial edits would only invite layouts that disagree with
   * their own arithmetic.
   *
   * The layout rules live in `events.formation.ts`; this method adds what
   * needs the database — permission, the archived gate, and membership:
   * everyone placed must already be ON the team, as a registered player
   * (`players`) or a guest roster row (`guests`).
   */
  async setTeamFormation(
    eventId: string,
    requesterId: string,
    teamId: string,
    dto: SetTeamFormationDto,
  ) {
    if (!Types.ObjectId.isValid(teamId)) {
      throw new BadRequestException('Invalid team id');
    }
    const event = await this.eventModel.findById(eventId);
    if (!event) throw new NotFoundException('Event not found');
    if (!canModify(event.status)) {
      throw new BadRequestException(
        'This event is archived; the formation can no longer be changed',
      );
    }

    const team = await this.teamModel.findOne({
      _id: new Types.ObjectId(teamId),
      eventId: event._id,
    });
    if (!team) throw new NotFoundException('Team not found for this event');

    // The captain outranks nobody outside their own line-up: captaincy on
    // THIS team authorizes, anything else falls through to the organizer
    // check (group owner/admin, or the event creator).
    if (!this.isTeamCaptain(team, requesterId)) {
      try {
        await this.assertOrganizer(eventId, requesterId);
      } catch (error) {
        if (error instanceof ForbiddenException) {
          throw new ForbiddenException(
            'Only the group owner/admin, the event creator or this ' +
              "team's captain can set the formation",
          );
        }
        throw error;
      }
    }

    const layoutError = validateFormationLayout(
      dto.formation,
      dto.players,
      dto.playerCount,
    );
    if (layoutError) throw new BadRequestException(layoutError);

    const members = new Set([
      ...team.players.map((id) => id.toString()),
      ...team.guests.map((id) => id.toString()),
    ]);
    for (const id of placedIds(dto.players)) {
      if (!members.has(id)) {
        throw new BadRequestException(
          `'${id}' is not assigned to this team — assign them first`,
        );
      }
    }

    team.formation = {
      name: dto.name ?? null,
      formation: dto.formation,
      playerCount: dto.playerCount,
      goalkeeper: new Types.ObjectId(dto.players.goalkeeper),
      defenders: dto.players.defenders.map((id) => new Types.ObjectId(id)),
      midfielders: dto.players.midfielders.map((id) => new Types.ObjectId(id)),
      forwards: dto.players.forwards.map((id) => new Types.ObjectId(id)),
      setBy: new Types.ObjectId(requesterId),
      setAt: new Date(),
    };
    await team.save();

    return this.getTeamFormation(eventId, teamId);
  }

  /**
   * A team's formation with each slot resolved to `{ id, name, isGuest }`,
   * position arrays in the exact order the setter submitted — the order IS
   * the formation.
   *
   * Names resolve from two places because a slot can hold either kind of
   * member: a User id (looked up in `users`) or a guest's roster-row id
   * (the guest's display name lives on the EventPlayer row — guests have no
   * account). Readable by any authenticated user, like the team list.
   */
  async getTeamFormation(eventId: string, teamId: string) {
    if (!Types.ObjectId.isValid(eventId)) {
      throw new BadRequestException('Invalid event id');
    }
    if (!Types.ObjectId.isValid(teamId)) {
      throw new BadRequestException('Invalid team id');
    }

    const team = await this.teamModel
      .findOne({
        _id: new Types.ObjectId(teamId),
        eventId: new Types.ObjectId(eventId),
      })
      .lean();
    if (!team) throw new NotFoundException('Team not found for this event');
    if (!team.formation) {
      throw new NotFoundException('No formation has been set for this team');
    }

    const layout = team.formation;
    const guestRowIds = new Set(team.guests.map((id) => id.toString()));
    const all = [
      layout.goalkeeper,
      ...layout.defenders,
      ...layout.midfielders,
      ...layout.forwards,
    ].map(String);

    const userIds = all.filter((id) => !guestRowIds.has(id));
    const guestIds = all.filter((id) => guestRowIds.has(id));

    const [users, guests] = await Promise.all([
      userIds.length
        ? this.userModel
            .find({ _id: { $in: userIds } })
            .select('name username displayName profileImage')
            .lean()
        : [],
      guestIds.length
        ? this.playerModel
            .find({ _id: { $in: guestIds } })
            .select('guestName')
            .lean()
        : [],
    ]);

    const resolved = new Map<
      string,
      { name: string | null; isGuest: boolean }
    >();
    for (const user of users as any[]) {
      resolved.set(user._id.toString(), {
        name: user.name ?? user.displayName ?? user.username ?? null,
        isGuest: false,
      });
    }
    for (const guest of guests as any[]) {
      resolved.set(guest._id.toString(), {
        // The roster row's display name lives in `guestName` (guests and
        // anonymous players alike).
        name: guest.guestName ?? null,
        isGuest: true,
      });
    }

    const entry = (id: Types.ObjectId) => {
      const hit = resolved.get(id.toString());
      return {
        id: id.toString(),
        // Null rather than dropping the slot: a since-removed member leaves
        // a hole the client can show as "unknown", not a shifted line-up.
        name: hit?.name ?? null,
        isGuest: hit?.isGuest ?? guestRowIds.has(id.toString()),
      };
    };

    return {
      teamId: team._id.toString(),
      name: layout.name ?? null,
      formation: layout.formation,
      playerCount: layout.playerCount,
      setBy: layout.setBy,
      setAt: layout.setAt,
      players: {
        goalkeeper: entry(layout.goalkeeper),
        defenders: layout.defenders.map(entry),
        midfielders: layout.midfielders.map(entry),
        forwards: layout.forwards.map(entry),
      },
    };
  }

  /** True when the caller may act as the event's organizer, without throwing. */
  private async isOrganizer(eventId: string, userId: string): Promise<boolean> {
    try {
      await this.assertOrganizer(eventId, userId);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The match length already scheduled for an event, or `null` if none is.
   *
   * Read from the fixtures rather than the teams, which is where it used to
   * live. Returns the first fixture's value: generation writes one duration
   * across the whole schedule, and reading one row keeps this cheap.
   */
  /**
   * Team names currently on an event, in creation order.
   *
   * The name counterpart to `scheduledMatchDuration`, and it exists for the
   * same reason: a shuffle takes no body, so it has no names of its own — but
   * it must not invent them either. It used to fall through to `TEAM_COLOURS`
   * and rewrite deliberate names (`Lions`/`Tigers`) as `Red`/`Yellow`.
   *
   * Ordered by `_id` because Team has no explicit position field, so creation
   * order IS the order — the same order `listTeams` returns and the shuffle
   * deals into.
   */
  private async existingTeamNames(eventId: string): Promise<string[]> {
    const teams = await this.teamModel
      .find({ eventId: new Types.ObjectId(eventId) })
      .select('name')
      .sort({ _id: 1 })
      .lean();
    return teams.map((team) => team.name).filter(Boolean);
  }

  /**
   * Names for `count` teams, keeping as much of `existing` as still fits.
   *
   * Growing pads from the defaults; shrinking truncates. Padding skips any
   * default already taken — `{eventId, name}` is uniquely indexed, so reusing
   * a preserved name would fail the insert rather than merely look odd.
   *
   * Falls back to a pure default list when nothing exists yet, which is a
   * genuine first-time default rather than a clobber.
   */
  private namesForShuffle(existing: string[], count: number): string[] {
    const kept = existing.slice(0, count);
    if (kept.length === count) return kept;

    const taken = new Set(kept.map((name) => name.toLowerCase()));
    const names = [...kept];
    for (const colour of TEAM_COLOURS) {
      if (names.length === count) break;
      if (!taken.has(String(colour).toLowerCase())) {
        names.push(String(colour));
        taken.add(String(colour).toLowerCase());
      }
    }

    // More teams than distinct colours available: number the remainder so the
    // unique index still holds. Only reachable if teamCount exceeds the colour
    // list, which MAX_TEAMS normally prevents.
    let n = names.length + 1;
    while (names.length < count) {
      const candidate = `Team ${n}`;
      if (!taken.has(candidate.toLowerCase())) {
        names.push(candidate);
        taken.add(candidate.toLowerCase());
      }
      n += 1;
    }
    return names;
  }

  private async scheduledMatchDuration(
    eventId: string,
  ): Promise<number | null> {
    const first = await this.matchModel
      .findOne({ eventId: new Types.ObjectId(eventId) })
      .select('duration')
      .sort({ matchNumber: 1 })
      .lean();
    return first?.duration ?? null;
  }

  /**
   * Roster-row ids of the ACCOUNTLESS players on an event, oldest first:
   * approved guests and anonymous walk-ins.
   *
   * The counterpart to `joinedPlayerIds`. Returns roster-row ids rather than
   * user ids because neither kind has a user account — those ids are what
   * `team.guests` holds, so both are dealt into teams the same way.
   * (Anonymous rows default to `approval: 'approved'`, so the approved
   * filter admits them unchanged.)
   */
  private async approvedGuestIds(eventId: string): Promise<string[]> {
    const guests = await this.playerModel
      .find({
        eventId: new Types.ObjectId(eventId),
        type: { $in: ['guest', 'anonymous'] },
        status: 'joined',
        approval: 'approved',
      })
      .select('_id')
      .sort({ joinedAt: 1 })
      .lean();
    return guests.map((guest) => String(guest._id));
  }

  /**
   * Group ids the caller is an APPROVED member of.
   *
   * Approved only, same as every other membership gate on this branch: a
   * pending requester is a stranger until someone accepts them, and a private
   * group's events must not leak into their discovery list beforehand.
   */
  private async approvedGroupIds(userId: string): Promise<unknown[]> {
    // Same guard and reasoning as joinedEventIds below.
    if (!Types.ObjectId.isValid(userId)) return [];

    const rows = await this.memberModel
      .find({ userId: new Types.ObjectId(userId), status: 'approved' })
      .select('groupId')
      .lean();
    return rows.map((row) => row.groupId);
  }

  /** Groups where the caller is an approved OWNER or ADMIN. */
  private async adminGroupIds(userId: string): Promise<unknown[]> {
    if (!Types.ObjectId.isValid(userId)) return [];

    const rows = await this.memberModel
      .find({
        userId: new Types.ObjectId(userId),
        status: 'approved',
        role: { $in: ['owner', 'admin'] },
      })
      .select('groupId')
      .lean();
    return rows.map((row) => row.groupId);
  }

  /**
   * Event ids the caller is on the roster of OR holds a pending invitation to
   * (challenge assignments start `invited`). Used where an invitation alone
   * should grant visibility of the event, e.g. GET /events/group/:groupId.
   */
  private async rosterEventIds(userId: string): Promise<unknown[]> {
    if (!Types.ObjectId.isValid(userId)) return [];

    const rows = await this.playerModel
      .find({
        userId: new Types.ObjectId(userId),
        status: { $in: ['joined', 'invited'] },
      })
      .select('eventId')
      .lean();
    return rows.map((row) => row.eventId);
  }

  /**
   * The caller's live roster rows, split by state: events they JOINED and
   * events they hold a pending INVITATION to (challenge assignments start
   * `invited`). Cancelled rows — left events, declined/withdrawn invitations
   * — are in neither. Backs the Home lists GET /events and GET /events/joined.
   */
  private async myRoster(
    userId: string,
  ): Promise<{ joinedIds: unknown[]; invitedIds: unknown[] }> {
    if (!Types.ObjectId.isValid(userId))
      return { joinedIds: [], invitedIds: [] };

    const rows = await this.playerModel
      .find({
        userId: new Types.ObjectId(userId),
        status: { $in: ['joined', 'invited'] },
      })
      .select('eventId status')
      .lean();

    const joinedIds: unknown[] = [];
    const invitedIds: unknown[] = [];
    for (const row of rows as { eventId: unknown; status?: string }[]) {
      (row.status === 'invited' ? invitedIds : joinedIds).push(row.eventId);
    }
    return { joinedIds, invitedIds };
  }

  /** Event ids the caller is currently on the roster of (a left event is not one). */
  private async joinedEventIds(userId: string): Promise<unknown[]> {
    // The id comes from the verified token, so a malformed one means something
    // upstream is broken — but a roster row can only ever key on a real
    // ObjectId, so the honest answer is "no joined events" rather than letting
    // the driver throw a BSONError up as a 500.
    if (!Types.ObjectId.isValid(userId)) return [];

    const rows = await this.playerModel
      .find({
        userId: new Types.ObjectId(userId),
        // A cancelled row survives for reactivation, so filter on the status
        // rather than mere presence — otherwise an event you left comes back.
        status: 'joined',
      })
      .select('eventId')
      .lean();
    return rows.map((row) => row.eventId);
  }

  /**
   * User ids of the REGISTERED players on the roster, oldest first.
   *
   * Guests are EXCLUDED. These ids flow into `team.players`, which references
   * `User`, and into notifications — a guest has neither an account to
   * reference nor a device to notify, and a guest row carries no `userId` at
   * all, so including them here would dereference undefined.
   *
   * Phrased as an EXCLUSION (`$nin`) rather than `type: 'registered'`, for
   * the same reason `PLAYABLE_APPROVAL` is one: `type` was added with a
   * default, and Mongoose defaults apply on WRITE, not on read. Every roster
   * row created before that field existed has no `type` at all, so a positive
   * match found none of them and shuffle reported an empty roster on every
   * pre-existing event. `anonymous` joined the exclusion with the guests —
   * same reason, no `userId` to dereference.
   */
  // --- Waitlist -------------------------------------------------------------

  /**
   * Puts a registered user on a full event's waitlist (or reactivates their
   * cancelled row as waitlisted). FIFO by `waitlistedAt`.
   *
   * Right after queueing, tries a promotion: a spot may have freed between the
   * failed capacity guard in `join` and this write, and with nobody queued at
   * that moment the leaver's promotion would have found no one — leaving a
   * free spot AND a waiting user. Re-running promotion closes that gap.
   */
  private async addToWaitlist(
    eventId: string,
    userId: string,
    existing: EventPlayerDocument | null,
  ) {
    const now = new Date();
    if (existing) {
      // Only a cancelled row reaches here (joined/waitlisted are rejected
      // earlier, invited only exists on challenges).
      existing.status = 'waitlisted';
      existing.waitlistedAt = now;
      existing.team = null;
      // Same as a rejoin: no stale arrival survives into the new spot.
      existing.checkInTime = null;
      existing.checkedInBy = null;
      await existing.save();
    } else {
      await this.playerModel.create({
        eventId: new Types.ObjectId(eventId),
        userId: new Types.ObjectId(userId),
        status: 'waitlisted',
        waitlistedAt: now,
      });
    }

    const promoted = await this.promoteFromWaitlist(eventId);
    if (promoted.includes(userId)) {
      return { message: 'Joined event successfully', waitlisted: false };
    }

    const position = await this.waitlistPosition(eventId, userId);
    return {
      message: 'Event is full — you have been added to the waitlist',
      waitlisted: true,
      waitlistPosition: position,
    };
  }

  /**
   * Fills every free spot from the head of the waitlist and notifies each
   * promoted user. Returns the promoted user ids.
   *
   * Seat first, then person: the capacity guard ($expr) is claimed atomically
   * on the event, THEN the oldest waitlisted row is popped atomically. If the
   * queue turns out empty, the claimed seat is handed back. Doing it the other
   * way round could promote someone into a seat that a concurrent join took.
   *
   * Only while registration is open (`join`) and never on challenge events,
   * whose rosters are curated. Never throws — promotion is a side effect of
   * the request that freed the spot, which must not fail because of it.
   */
  private async promoteFromWaitlist(
    eventId: string | Types.ObjectId,
  ): Promise<string[]> {
    const id = new Types.ObjectId(String(eventId));
    const promoted: string[] = [];
    let title = '';

    try {
      // Bounded: one iteration per free seat; the cap is just a safety net.
      for (let i = 0; i < 500; i++) {
        const claimed = await this.eventModel.findOneAndUpdate(
          {
            _id: id,
            status: 'join',
            type: { $ne: 'challenge' },
            $expr: { $lt: ['$joinedCount', '$maxPlayers'] },
          },
          { $inc: { joinedCount: 1 } },
          { new: true },
        );
        if (!claimed) break;

        const row = await this.playerModel.findOneAndUpdate(
          { eventId: id, status: 'waitlisted' },
          { $set: { status: 'joined', joinedAt: new Date() } },
          { sort: { waitlistedAt: 1, _id: 1 }, new: true },
        );
        if (!row) {
          // Nobody waiting: give the seat back.
          await this.eventModel.updateOne(
            { _id: id, joinedCount: { $gt: 0 } },
            { $inc: { joinedCount: -1 } },
          );
          break;
        }
        title = claimed.title;
        if (row.userId) promoted.push(String(row.userId));
      }
    } catch (err) {
      this.logger.error(`Waitlist promotion failed for ${id}: ${err}`);
    }

    if (promoted.length) {
      try {
        await this.notificationsService.notifyUsers(promoted, {
          title: `You're in! A spot opened up`,
          body: `A spot opened in ${title} and you've been moved from the waitlist onto the roster.`,
          type: 'event',
          refId: String(id),
        });
      } catch (err) {
        this.logger.error(`Waitlist promotion notification failed: ${err}`);
      }
    }
    return promoted;
  }

  /** 1-based queue position of a user, or null when they are not waiting. */
  private async waitlistPosition(
    eventId: string | Types.ObjectId,
    userId: string,
  ): Promise<number | null> {
    const eid = new Types.ObjectId(String(eventId));
    const mine = await this.playerModel
      .findOne({
        eventId: eid,
        userId: new Types.ObjectId(userId),
        status: 'waitlisted',
      })
      .select('waitlistedAt')
      .lean();
    if (!mine) return null;
    const ahead = await this.playerModel.countDocuments({
      eventId: eid,
      status: 'waitlisted',
      $or: [
        { waitlistedAt: { $lt: mine.waitlistedAt } },
        { waitlistedAt: mine.waitlistedAt, _id: { $lt: mine._id } },
      ],
    });
    return ahead + 1;
  }

  /**
   * `GET /events/:id/waitlist` — the queue in order, with user names, plus
   * the caller's own position.
   */
  async getWaitlist(eventId: string, userId: string) {
    if (!Types.ObjectId.isValid(eventId)) {
      throw new NotFoundException('Event not found');
    }
    const exists = await this.eventModel.exists({ _id: eventId });
    if (!exists) throw new NotFoundException('Event not found');

    const rows = await this.playerModel
      .find({ eventId: new Types.ObjectId(eventId), status: 'waitlisted' })
      .sort({ waitlistedAt: 1, _id: 1 })
      .populate('userId', 'name profileImage')
      .lean();

    const items = rows.map((row, i) => ({
      position: i + 1,
      waitlistedAt: row.waitlistedAt,
      user: row.userId,
    }));
    const mineIdx = rows.findIndex(
      (row: any) => String(row.userId?._id ?? row.userId) === userId,
    );
    return {
      count: items.length,
      myPosition: mineIdx === -1 ? null : mineIdx + 1,
      items,
    };
  }

  private async joinedPlayerIds(eventId: string): Promise<string[]> {
    const players = await this.playerModel
      .find({
        eventId: new Types.ObjectId(eventId),
        status: 'joined',
        type: { $nin: ['guest', 'anonymous'] },
        approval: PLAYABLE_APPROVAL,
      })
      .select('userId')
      .sort({ joinedAt: 1 })
      .lean();
    return players
      .filter((player) => player.userId)
      .map((player) => String(player.userId));
  }
}

/**
 * Attaches the derived `isFull` flag to a lean event row.
 *
 * The schema declares `isFull` as a virtual, but virtuals are absent from
 * `.lean()` results — and every read path here is lean for speed. Rather than
 * drop lean(), compute the same rule in one place.
 */
function withIsFull<
  T extends { joinedCount?: number; maxPlayers?: number | null },
>(event: T): T & { isFull: boolean } {
  return {
    ...event,
    // No cap (challenge events may leave maxPlayers null) means never full.
    isFull:
      event.maxPlayers != null && (event.joinedCount ?? 0) >= event.maxPlayers,
  };
}

/**
 * Midnight local time today.
 *
 * Expiry is measured by DAY, not by timestamp: an event earlier this afternoon
 * has not "expired" from a user's point of view while the day is still running,
 * and cutting at `new Date()` would drop it from the list mid-event.
 */
function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

/**
 * The push for one lifecycle move, or null for one that announces nothing.
 *
 * Keyed on direction as well as target: `preparation` reached from `join`
 * means registration closed, but reached from `ready_to_play` it means the
 * teams the roster was just told about are being reshuffled.
 */
function statusChangeMessage(
  eventTitle: string,
  from: string,
  to: string,
): { title: string; body: string } | null {
  switch (to) {
    case 'join':
      return {
        title: 'Registration reopened',
        body: `${eventTitle} — registration is open again and teams will be rebuilt.`,
      };
    case 'preparation':
      return from === 'ready_to_play'
        ? {
            title: 'Teams are being changed',
            body: `${eventTitle} — the organizer is reshuffling the teams.`,
          }
        : {
            title: 'Registration closed',
            body: `${eventTitle} — the roster is set and teams are being prepared.`,
          };
    case 'ready_to_play':
      return {
        title: 'Teams are ready',
        body: `${eventTitle} — check your team and get ready to play.`,
      };
    case 'playing':
      return {
        title: 'Kick-off',
        body: `${eventTitle} has started.`,
      };
    case 'after_match':
      return {
        title: 'Match finished',
        body: `${eventTitle} — the match is over.`,
      };
    case 'done':
      return {
        title: `${eventTitle} is complete`,
        body: 'Results are final.',
      };
    default:
      return null;
  }
}

/** Escapes user input so it can be embedded in a RegExp literally. */
function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Default page size for `search`, when the caller supplies none. */

/**
 * Clamps a caller-supplied page size into 1-50, falling back to `fallback`.
 *
 * `?limit=abc` reaches us as NaN, and a bare Math.min/Math.max clamp cannot
 * reject it — every comparison against NaN is false, so the NaN flows straight
 * through to Mongoose's .limit(). Hence the explicit isFinite check.
 */
