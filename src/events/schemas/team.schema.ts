// src/events/schemas/team.schema.ts
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { rulesFor } from '../../racket/racket.rules';

export type TeamDocument = HydratedDocument<Team>;

/**
 * Roles a player can hold inside a team.
 *
 * `player` is the default and is never stored — absence from `playerRoles`
 * means `player`, so the common case costs nothing and cannot drift.
 */
export const TEAM_MEMBER_ROLES = ['player', 'captain', 'referee'] as const;
export type TeamMemberRole = (typeof TEAM_MEMBER_ROLES)[number];
export const DEFAULT_TEAM_MEMBER_ROLE: TeamMemberRole = 'player';

/**
 * The one non-default role a team may hand out, decided by the event's sport.
 *
 * Football (and every sport without racket rules) names a `captain`; court
 * sports scored by points — badminton, tennis, padel, … (see
 * `RACKET_SPORT_RULES`) — name a `referee` instead. Either way there is at
 * most ONE holder per team.
 */
export function teamLeadRoleFor(
  sportType: string | null | undefined,
): Exclude<TeamMemberRole, 'player'> {
  return rulesFor(sportType) ? 'referee' : 'captain';
}

/**
 * One team within an event.
 *
 * Its own collection rather than a string on EventPlayer, because a team carries
 * state of its own — an intended squad size and a lifecycle `status`. A bare
 * team name could hold neither.
 *
 * `duration` used to live here too. It moved to `EventMatch` on 2026-09-02: it
 * describes a fixture, not a squad, and every team in an event held the same
 * value.
 *
 * Teams are created EMPTY by the generate call and populated afterwards: the
 * client shuffles locally and may hand-edit the result, so assignment is a
 * separate step from creation.
 *
 * `groupId` is denormalised from the event so a group's teams can be listed
 * without joining through events; it is null for events with no group.
 */
@Schema({ timestamps: true })
export class Team {
  @Prop({ required: true, type: Types.ObjectId, ref: 'Event' })
  eventId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Group', default: null })
  groupId: Types.ObjectId | null;

  @Prop({ required: true, trim: true })
  name: string;

  /** Assigned players. Empty until the organizer assigns them. */
  @Prop({ type: [{ type: Types.ObjectId, ref: 'User' }], default: [] })
  players: Types.ObjectId[];

  /**
   * Approved GUESTS assigned to this team, by their roster-row id.
   *
   * A separate field because `players` references `User` and a guest has no
   * account — there is no user id to put in that array, and minting one would
   * make a guest representable as an application user. So membership of a team
   * is the union of `players` (registered) and `guests` (roster rows).
   *
   * Referencing `EventPlayer` rather than a name string keeps the link to the
   * approval state and the sponsor, so a team read can still tell who brought
   * this person and whether they are still approved.
   */
  @Prop({ type: [{ type: Types.ObjectId, ref: 'EventPlayer' }], default: [] })
  guests: Types.ObjectId[];

  /**
   * Per-player roles within this team. Only NON-default roles are stored, so
   * a player absent from this list is a plain `player`.
   *
   * `players` deliberately stays a flat id array rather than becoming
   * `[{ userId, role }]`. That would be the tidier domain model — one source
   * of truth — but `players` is populated straight into user objects by
   * `GET /events/:id/teams`, so reshaping it changes the response for every
   * existing client, and the assign path, notifications and the shuffle all
   * read it as ids. Annotating is the cheaper half of that trade; the cost is
   * that the two fields have to be kept consistent, which
   * `assignTeamPlayers` does by pruning roles for players who left the team.
   */
  @Prop({
    type: [
      {
        userId: { type: Types.ObjectId, ref: 'User', required: true },
        role: { type: String, enum: TEAM_MEMBER_ROLES, required: true },
        _id: false,
      },
    ],
    default: [],
  })
  playerRoles: { userId: Types.ObjectId; role: string }[];

  /**
   * Intended squad size for this team.
   *
   * The organizer's target, not a constraint: `players` is filled in a separate
   * step and is NOT validated against this, so a team can sit under or over it
   * while the roster is being edited. The client uses it to show "4/5 assigned"
   * rather than to block a submission.
   */
  @Prop({ required: true, min: 1 })
  numberOfPlayers: number;

  /**
   * `pending` until players are assigned, `ready` once they are. Purely
   * derived from `players` today, but stored so the client can filter without
   * inspecting array lengths.
   */
  @Prop({ default: 'pending', enum: ['pending', 'ready'] })
  status: string;

  /**
   * The team's tactical line-up, or null until someone sets one.
   *
   * Position arrays keep the SUBMITTED order — the order is the formation,
   * so the left-back stays slot 0 of `defenders` however the read happens.
   *
   * The ids deliberately carry no `ref`: a slot may hold a User id (from
   * `players`) or an EventPlayer roster-row id (from `guests` — a guest has
   * no account), so a single ref would lie half the time. The read path
   * resolves each id against the two membership arrays instead.
   */
  @Prop({
    type: {
      /** Optional label, e.g. "My 4-4-2". */
      name: { type: String, default: null },
      formation: { type: String, required: true },
      playerCount: { type: Number, required: true },
      goalkeeper: { type: Types.ObjectId, required: true },
      defenders: { type: [Types.ObjectId], default: [] },
      midfielders: { type: [Types.ObjectId], default: [] },
      forwards: { type: [Types.ObjectId], default: [] },
      setBy: { type: Types.ObjectId, ref: 'User', default: null },
      setAt: { type: Date, default: null },
      _id: false,
    },
    default: null,
  })
  formation: {
    name: string | null;
    formation: string;
    playerCount: number;
    goalkeeper: Types.ObjectId;
    defenders: Types.ObjectId[];
    midfielders: Types.ObjectId[];
    forwards: Types.ObjectId[];
    setBy: Types.ObjectId | null;
    setAt: Date | null;
  } | null;
}

export const TeamSchema = SchemaFactory.createForClass(Team);

// Teams are always read per event, and a name identifies a team within one.
TeamSchema.index({ eventId: 1, name: 1 }, { unique: true });
TeamSchema.index({ groupId: 1 });
