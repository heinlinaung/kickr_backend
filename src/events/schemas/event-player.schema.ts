// src/events/schemas/event-player.schema.ts
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type EventPlayerDocument = HydratedDocument<EventPlayer>;

/**
 * A roster row is a registered user, a guest brought by one, or — since
 * 2026-10-14 — an ANONYMOUS player: someone with no account who joined a
 * PUBLIC event themselves with just a name (`POST /events/:id/join-anonymous`).
 *
 * Anonymous differs from guest in who vouches: a guest is somebody's plus-one
 * (sponsor, approval flow); an anonymous player walked in off the street —
 * no sponsor, no approval, approved on arrival. Both have no `userId`, so
 * both live in `team.guests` when dealt into teams.
 */
export const EVENT_PLAYER_TYPES = ['registered', 'guest', 'anonymous'] as const;
export type EventPlayerType = (typeof EVENT_PLAYER_TYPES)[number];

/**
 * Guest approval state.
 *
 * A SECOND axis from `status`, not a widening of it. The two are orthogonal:
 * an approved guest can still leave (`status: 'cancelled'`), and a pending
 * guest is not on the roster yet. Folding them into one field would make
 * "approved but left" unrepresentable.
 *
 * Registered rows default to `approved`, so a playable query needs no branch on
 * `type` — see `PLAYABLE_APPROVAL` for why it is phrased as an exclusion.
 */
export const GUEST_APPROVALS = ['pending', 'approved', 'rejected'] as const;
export type GuestApproval = (typeof GUEST_APPROVALS)[number];

/**
 * Query fragment for "counts as playing".
 *
 * Excludes the two non-playable states rather than requiring `approved`,
 * because rows written before this field existed have NO `approval` at all —
 * Mongoose defaults apply on write, not on read, so `{ approval: 'approved' }`
 * would silently exclude every pre-existing roster row and empty every event.
 * Phrased as an exclusion, legacy rows pass and no backfill migration is
 * needed.
 */
export const PLAYABLE_APPROVAL = { $nin: ['pending', 'rejected'] } as const;

/** Guests a single member may bring. */
export const MAX_GUESTS_PER_MEMBER = 2;

@Schema({ timestamps: true })
export class EventPlayer {
  @Prop({ required: true, type: Types.ObjectId, ref: 'Event' })
  eventId: Types.ObjectId;

  /**
   * The registered user this row belongs to — **absent for a guest**, who has
   * no application account by definition.
   *
   * Was `required: true`. Relaxing it is the widest-reaching part of the guest
   * feature: every read that treated this as non-null had to be audited. The
   * alternative — minting a placeholder user per guest — was rejected outright:
   * a guest must never be representable as an application user, or they would
   * leak into auth, search and profiles.
   */
  @Prop({ type: Types.ObjectId, ref: 'User' })
  userId?: Types.ObjectId;

  @Prop({ default: 'registered', enum: EVENT_PLAYER_TYPES })
  type: string;

  /**
   * Display name for an accountless row — a guest or an anonymous player.
   * Absent on registered rows, which have a user.
   */
  @Prop({ trim: true })
  guestName?: string;

  /**
   * The member who brought this guest — their sponsor.
   *
   * Load-bearing rather than informational: it caps guests per member, decides
   * who may withdraw one, and drives the cascade that removes a guest when
   * their sponsor leaves.
   */
  @Prop({ type: Types.ObjectId, ref: 'User' })
  addedByUserId?: Types.ObjectId;

  @Prop({ default: 'approved', enum: GUEST_APPROVALS })
  approval: string;

  @Prop({ sparse: true })
  joinedAt: Date;

  @Prop({ type: String, default: null })
  team: string | null;

  @Prop()
  position: string;

  /**
   * `invited` exists only on CHALLENGE events: an admin's assignment is an
   * INVITATION the player must answer, so the row starts `invited` and
   * becomes `joined` on accept or `cancelled` on reject. An invited row is
   * not on the roster — it counts toward nothing and plays in nothing.
   *
   * `waitlisted` (2026-12-11): a registered user who tried to join a FULL
   * event. Like `invited`, a waitlisted row is not on the roster and does not
   * count toward `joinedCount`. When a spot frees up the oldest waitlisted row
   * (by `waitlistedAt`) is promoted to `joined` automatically and notified.
   */
  @Prop({
    default: 'joined',
    enum: ['joined', 'cancelled', 'invited', 'waitlisted'],
  })
  status: string;

  /** When the row joined the waitlist — the queue order. FIFO. */
  @Prop({ type: Date, default: null })
  waitlistedAt: Date | null;

  /**
   * When the player was marked arrived — only meaningful on an event with
   * `checkInEnabled`, where it decides whether they are charged. Null until
   * checked in; cleared again if the organizer unticks them.
   */
  @Prop({ type: Date, default: null })
  checkInTime: Date | null;

  /** Who recorded the check-in: the player themselves (QR) or an organizer. */
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  checkedInBy: Types.ObjectId | null;

  /**
   * Which SIDE of a challenge event this player plays for — set when a
   * group's admin assigns them (`POST /events/:id/players/assign`). Null on
   * normal events, where a roster row has no side.
   */
  @Prop({ type: Types.ObjectId, ref: 'Group', default: null })
  groupId: Types.ObjectId | null;

  /** Why a challenge invitation was declined — optional, shown to admins. */
  @Prop({ type: String, default: null })
  inviteRejectReason: string | null;
}

export const EventPlayerSchema = SchemaFactory.createForClass(EventPlayer);

/**
 * One roster row per registered user per event.
 *
 * `partialFilterExpression` rather than a plain unique index: guests carry no
 * `userId`, so without it every guest on an event would collide with every
 * other on the key `(eventId, null)` and only the first could be inserted.
 * Uniqueness is a rule about registered users, so the index says so.
 */
EventPlayerSchema.index(
  { eventId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { userId: { $exists: true } } },
);

/** Counting and cascading a sponsor's guests are both per-event lookups. */
EventPlayerSchema.index({ eventId: 1, addedByUserId: 1 });

/** Popping the head of an event's waitlist (oldest `waitlistedAt` first). */
EventPlayerSchema.index({ eventId: 1, status: 1, waitlistedAt: 1 });
