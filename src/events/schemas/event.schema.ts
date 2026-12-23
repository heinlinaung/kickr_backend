// src/events/schemas/event.schema.ts
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { EVENT_STATUSES } from '../events.lifecycle';

export type EventDocument = HydratedDocument<Event>;

/**
 * Fixtures used to be embedded here as `matches[]`. They now live in their own
 * collection — see `./event-match.schema.ts` — so each has a stable `_id` that
 * player ratings (spec §8) can reference. `scripts/extract-event-matches.ts`
 * migrates existing embedded arrays across.
 */

/** An after-match photo. `fileId` is kept so the file can be deleted. */
@Schema({ _id: false })
export class EventPhoto {
  @Prop({ required: true })
  url: string;

  @Prop({ required: true })
  fileId: string;
}

export const EventPhotoSchema = SchemaFactory.createForClass(EventPhoto);

/**
 * Overall result. `scoreA`/`scoreB` are for simple 2-team events only.
 *
 * The MVP pair is written by `POST /events/:id/mvp` (2026-09-19 — it moved
 * out of `POST /events/:id/result`, which now records only the score); the
 * two endpoints preserve each other's fields, so either can be submitted
 * first or re-submitted alone.
 */
@Schema({ _id: false })
export class EventResult {
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  mvpUserId: Types.ObjectId | null;

  /**
   * Goals scored by the MVP. `null` on results recorded before the field
   * existed — "not reported", not zero.
   */
  @Prop({ type: Number, default: null })
  mvpGoal: number | null;

  /**
   * Assists made by the MVP. `null` on results recorded before the field
   * existed — "not reported", not zero.
   */
  @Prop({ type: Number, default: null })
  mvpAssist: number | null;

  @Prop({ type: Number, default: null })
  scoreA: number | null;

  @Prop({ type: Number, default: null })
  scoreB: number | null;
}

export const EventResultSchema = SchemaFactory.createForClass(EventResult);

@Schema({ timestamps: true })
export class Event {
  @Prop({ required: true })
  title: string;

  @Prop()
  description: string;

  @Prop({ required: true })
  date: Date;

  @Prop({ type: Types.ObjectId, ref: 'Group', default: null })
  groupId: Types.ObjectId | null;

  @Prop({ default: false })
  isPublic: boolean;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  createdBy: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Location', default: null })
  locationId: Types.ObjectId | null;

  /**
   * Roster cap for self-join events. NULLABLE since 2026-10-14 for CHALLENGE
   * events: their rosters are admin-assigned with no min/max by spec, so an
   * unset cap stays unset (null) instead of inheriting the default — and a
   * null cap means "never full". Normal events keep the default of 12.
   */
  @Prop({ type: Number, default: 12 })
  maxPlayers: number | null;

  @Prop({ default: 0 })
  joinedCount: number;

  /**
   * A plain value from the `sporttypes` collection (seeded by
   * `scripts/seed-sport-types.ts`) — deliberately NOT an ObjectId ref. No
   * schema-level enum: the old inline lists here, on the group schema and in
   * the DTOs had already drifted apart, so the collection is now the single
   * source of truth and the services validate writes against it.
   *
   * A grouped event does not choose this: an event with a `groupId` always
   * carries its GROUP's sportType. EventsService copies it on create, rejects
   * a conflicting value on update, and propagates a group sportType change to
   * every event under the group. Only a standalone event (`groupId: null`)
   * sets it freely.
   */
  @Prop({ default: 'football' })
  sportType: string;

  /**
   * The format of a FOOTBALL event: `futsal` or `stadium`.
   *
   * Only meaningful when the sport has formats at all — the allowed values
   * are the `subTypes` of this event's sportType row in the `sporttypes`
   * collection, and only football has any. The create/update paths reject a
   * subType the row does not carry, so it cannot be set on a futsal or padel
   * event where it would mean nothing. A football GROUP's events keep
   * `sportType: 'football'` and pick their format here.
   *
   * `null` by default, which is what every event created before this field
   * existed reads as: the organizer did not say. Treat it as "unspecified",
   * NOT as a synonym for stadium.
   *
   * ⚠️ Note the overlap: `futsal` is ALSO a top-level `sportType`, here and on
   * groups and user profiles. So an event can be `sportType: 'futsal'` or
   * `sportType: 'football'` + `subType: 'futsal'`, and nothing reconciles the
   * two. That was accepted deliberately — the alternative was a breaking
   * migration of existing futsal events — but a client filtering for futsal
   * must check both.
   */
  @Prop({ type: String, default: null })
  subType: string | null;

  @Prop({ default: 'beginner', enum: ['beginner', 'intermediate', 'advanced'] })
  skillLevel: string;

  @Prop({ default: 0 })
  price: number;

  /**
   * A surcharge on top of `price`, charged only when `takeAdditionalPrice` is
   * true.
   *
   * Kept as its own field rather than folded into `price` so the base fee and
   * the surcharge stay separately reportable — a client can show "20 + 5" and
   * the organizer can switch the surcharge off without losing its amount.
   */
  @Prop({ default: 0, min: 0 })
  additionalPrice: number;

  /**
   * Whether `additionalPrice` actually applies.
   *
   * Separate from the amount being non-zero so an organizer can keep a
   * configured surcharge and toggle it off between events without retyping it.
   */
  @Prop({ default: false })
  takeAdditionalPrice: boolean;

  /**
   * The cashier's replacement price per player (Event Funds,
   * `PATCH /events/:id/fee`), in baht; null = charge the event's own fee
   * (`price` + `additionalPrice` when taken). The full price, not a top-up.
   * Its history lives in `eventfeeadjustments`; this is the current value so
   * reads need no history lookup.
   */
  @Prop({ type: Number, default: null })
  updatedPrice: number | null;

  /**
   * Whether members may bring guests (`+1` / `+2`) to this event.
   *
   * Defaults to **false**: a capability switch stays off until an organizer
   * asks for it. That also makes the rollout safe without a migration — events
   * created before this field existed have no value, which reads as false, so
   * no event silently starts accepting guests.
   *
   * Only gates ADDING a guest. Flipping it off later does not remove guests
   * already approved, in the same way that closing registration does not
   * expel players who already joined.
   */
  @Prop({ default: false })
  isAllowExtraPlayer: boolean;

  /**
   * Check-in & attendance (2026-12-14). When on, players are marked arrived
   * (`EventPlayer.checkInTime`) by scanning the venue QR or by the organizer,
   * and ONLY checked-in players are charged or have prepaid deducted. Off by
   * default; ignored on challenge events. See `../check-in.ts`.
   */
  @Prop({ default: false })
  checkInEnabled: boolean;

  /**
   * Lifecycle state (spec §4.1). Replaces the old `open|full|done`.
   * There is no `full` — capacity is derived via the `isFull` virtual.
   */
  @Prop({ default: 'join', enum: EVENT_STATUSES })
  status: string;

  /**
   * Why the event was cancelled — the message players see. Written only by
   * `POST /events/:id/cancel` together with `status: 'cancelled'`; `null` on
   * every live event. Never editable afterwards: the cancellation is a
   * record, and canModify() is false once it exists.
   */
  @Prop({ type: String, default: null })
  cancelReason: string | null;

  @Prop({ type: Date, default: null })
  cancelledAt: Date | null;

  /** Which organizer called it off — cheap to record now, unattributable later. */
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  cancelledBy: Types.ObjectId | null;

  /**
   * The status the event held when it was cancelled, so
   * `POST /events/:id/restore` can put a wrongly-cancelled event BACK rather
   * than reset it — a match cancelled mid-`playing` resumes as `playing`,
   * not at registration. Cleared (with the fields above) on restore.
   */
  @Prop({ type: String, default: null })
  statusBeforeCancel: string | null;

  // --- Group Challenge (spec: Group Challenge) ------------------------------

  /**
   * 'challenge' for the match event born of a group-vs-group challenge;
   * 'normal' for everything that existed before. A challenge event is always
   * private, players are ASSIGNED by the two sides' admins rather than
   * self-joining, and teams/shuffle are locked to exactly two sides.
   */
  @Prop({ default: 'normal', enum: ['normal', 'challenge'] })
  type: string;

  /** The handshake this event settles; null for normal events. */
  @Prop({ type: Types.ObjectId, ref: 'Challenge', default: null })
  challengeId: Types.ObjectId | null;

  /**
   * The OTHER group of the challenge — `groupId` holds the proposer's side.
   * Denormalised so visibility and the both-sides organizer check are one
   * query instead of a challenge lookup each time.
   */
  @Prop({ type: Types.ObjectId, ref: 'Group', default: null })
  opponentGroupId: Types.ObjectId | null;

  /**
   * Where the PROPOSAL stands — the event's own lifecycle `status` only
   * means anything once this is 'accepted'. Null for normal events.
   */
  @Prop({
    type: String,
    enum: ['proposed', 'accepted', 'rejected', null],
    default: null,
  })
  proposedStatus: string | null;

  /** Why the reviewing side rejected the proposal; cleared on resubmit. */
  @Prop({ type: String, default: null })
  proposalRejectReason: string | null;

  /**
   * The venue / kick-off the reviewing side suggested when rejecting
   * (optional). Suggestions only — the proposer applies them by editing the
   * event; both are cleared on accept and on resubmit.
   */
  @Prop({ type: Types.ObjectId, ref: 'Location', default: null })
  proposalRejectLocationId: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  proposalRejectDatetime: Date | null;

  /**
   * Challenge readiness (2026-11-13): when each side's owner/admin declared
   * their squad final via POST /events/:id/side/ready. `host` is `groupId`'s
   * side, `opponent` is `opponentGroupId`'s. Once BOTH are set the server
   * moves the event `join -> ready_to_play` and builds the two side teams.
   * A roster change on a side clears that side's flag; a revert to `join`
   * clears both. Null on normal events.
   */
  @Prop({ type: Date, default: null })
  hostReadyAt: Date | null;

  @Prop({ type: Date, default: null })
  opponentReadyAt: Date | null;

  /**
   * Each side's kit for this match, agreed in the proposal (the "color
   * conflict" a reviewer may reject over). Doubles as the two team names at
   * generation time.
   */
  @Prop({
    type: {
      challengerColor: { type: String, default: null },
      challengedColor: { type: String, default: null },
      _id: false,
    },
    default: null,
  })
  challengeColors: {
    challengerColor: string | null;
    challengedColor: string | null;
  } | null;

  // --- Fields landed by build-order step 1, filled by steps 2-3 ------------
  // These ship empty so the status migration is the only pass over every
  // event document. Presence here does NOT mean the behaviour exists yet.

  @Prop({ type: Date, default: null })
  startTime: Date | null;

  @Prop({ type: Date, default: null })
  endTime: Date | null;

  /** How many colour teams the organizer intends to split into. */
  @Prop({ default: 4, min: 2, max: 6 })
  teamCount: number;

  /**
   * Total event length in MINUTES, minimum 60.
   *
   * Drives fixture generation: the schedule is built from
   * `(duration - MATCH_BUFFER_MINUTES) / team.duration`, so a match list can
   * never overrun the time actually booked (spec §4.3.4).
   */
  @Prop({ default: 90, min: 60 })
  duration: number;

  /**
   * How long before kick-off registration closes, in **MINUTES**.
   *
   * Distinct from `duration` above, which is how long the event RUNS. Same
   * unit, opposite direction: `duration` measures forward from the start,
   * this measures backward from it.
   *
   *   registrationClosingDuration: 120  ->  registration closes 2h before
   *   registrationClosingDuration: 0    ->  open right up to kick-off
   *
   * `0` is the default because it is the previous behaviour: an event created
   * before this field existed has no value, and "registration never closes
   * early" is what that should read as.
   *
   * Stored as an OFFSET rather than an absolute closing timestamp, so moving
   * the event moves the deadline with it instead of leaving a stale one behind.
   */
  @Prop({ default: 0, min: 0 })
  registrationClosingDuration: number;

  @Prop({ type: String, default: null })
  coverImage: string | null;

  /** ImageKit fileId for `coverImage`, needed to delete on replace. */
  @Prop({ type: String, default: null })
  coverImageFileId: string | null;

  /**
   * @deprecated Photos moved to the shared `photos` collection on 2026-09-13,
   * so an event's photo can also appear in its group's gallery without being
   * copied. Nothing reads or writes this any more — use
   * `GET /events/:id/photos`, which is served by `PhotosService`.
   *
   * Kept only so any pre-existing documents are not silently orphaned by a
   * schema change. Safe to drop once a query confirms no event still carries
   * one; `scripts/` is the place for that check.
   */
  @Prop({ type: [EventPhotoSchema], default: [] })
  photos: EventPhoto[];

  @Prop({ type: EventResultSchema, default: null })
  result: EventResult | null;

  @Prop({ type: Types.ObjectId, ref: 'EventTemplate', default: null })
  templateId: Types.ObjectId | null;

  /** Denormalised counter for the EventLike collection. */
  @Prop({ default: 0 })
  likeCount: number;

  /**
   * Court-sport match setup (badminton, padel, tennis…), written ONLY by the
   * racket endpoints under `/events/:id/racket` (see `src/racket/`).
   *
   * No default on purpose: football and every event that never used those
   * endpoints simply have no such field, so nothing about them changes.
   * Absent / null = "not a racket event", and every existing code path
   * ignores it.
   */
  @Prop({
    type: {
      format: { type: String, required: true },
      playersPerSide: { type: Number, required: true },
      courtCount: { type: Number, required: true },
      rotationMode: { type: String, required: true },
      raceTo: { type: Number, required: true },
      bestOf: { type: Number, required: true },
      matchMinutes: { type: Number, required: true },
      /** Winner-stays: pairs waiting, in order. King: pairs off court. */
      queue: { type: [String], default: [] },
      /** Highest round created so far (open-ended modes). */
      currentRound: { type: Number, default: 0 },
      /** Bumped on every progression write — guards concurrent scoring. */
      stateVersion: { type: Number, default: 0 },
      /** On: each court may have a referee who scores that court's matches. */
      useReferees: { type: Boolean, default: false },
      /** One referee per court; a court absent here has none. */
      courtReferees: {
        type: [
          {
            court: { type: Number, required: true },
            userId: { type: Types.ObjectId, ref: 'User', required: true },
            _id: false,
          },
        ],
        default: [],
      },
      updatedBy: { type: Types.ObjectId, ref: 'User', default: null },
      _id: false,
    },
    default: undefined,
  })
  racketSetup?: {
    format: string;
    playersPerSide: number;
    courtCount: number;
    rotationMode: string;
    raceTo: number;
    bestOf: number;
    matchMinutes: number;
    queue: string[];
    currentRound: number;
    stateVersion: number;
    useReferees: boolean;
    courtReferees: { court: number; userId: Types.ObjectId }[];
    updatedBy: Types.ObjectId | null;
  } | null;

  /**
   * Basketball pickup setup + rotation state, written ONLY by the endpoints
   * under `/events/:id/basketball` (see `src/basketball/`). No default: every
   * other event simply has no such field.
   */
  @Prop({
    type: {
      format: { type: String, required: true },
      playersPerSide: { type: Number, required: true },
      endMode: { type: String, required: true },
      target: { type: Number, default: null },
      winBy: { type: Number, default: 1 },
      periods: { type: Number, required: true },
      periodMinutes: { type: Number, default: null },
      nextGame: { type: String, required: true },
      maxWins: { type: Number, default: null },
      gameMinutes: { type: Number, required: true },
      /** Teams waiting to play, in order. */
      queue: { type: [String], default: [] },
      /** Team on a winning run, and how many in a row (winner stays). */
      streakTeam: { type: String, default: null },
      streakWins: { type: Number, default: 0 },
      /** Bumped on every rotation write — guards concurrent "End game". */
      stateVersion: { type: Number, default: 0 },
      updatedBy: { type: Types.ObjectId, ref: 'User', default: null },
      _id: false,
    },
    default: undefined,
  })
  basketballSetup?: {
    format: string;
    playersPerSide: number;
    endMode: string;
    target: number | null;
    winBy: number;
    periods: number;
    periodMinutes: number | null;
    nextGame: string;
    maxWins: number | null;
    gameMinutes: number;
    queue: string[];
    streakTeam: string | null;
    streakWins: number;
    stateVersion: number;
    updatedBy: Types.ObjectId | null;
  } | null;
}

export const EventSchema = SchemaFactory.createForClass(Event);
EventSchema.index({ groupId: 1, date: 1 });
EventSchema.index({ isPublic: 1, date: 1 });
EventSchema.index({ createdBy: 1, date: -1 });
// Lifecycle-filtered listing, e.g. "open events, soonest first".
EventSchema.index({ status: 1, date: 1 });

/**
 * Capacity is derived, never stored — there is no `full` status to drift out
 * of sync with `joinedCount`. Declared as a virtual so it rides along on
 * `toJSON`/`toObject` reads.
 *
 * NOTE: virtuals do not exist on `.lean()` results. Service reads that use
 * lean() compute this explicitly; see EventsService.
 */
EventSchema.virtual('isFull').get(function (this: {
  joinedCount?: number;
  maxPlayers?: number | null;
}) {
  // No cap (challenge events may leave maxPlayers null) means never full —
  // comparing against a null coerced to 0 would read as full immediately.
  if (this.maxPlayers == null) return false;
  return (this.joinedCount ?? 0) >= this.maxPlayers;
});

EventSchema.set('toJSON', { virtuals: true });
EventSchema.set('toObject', { virtuals: true });
