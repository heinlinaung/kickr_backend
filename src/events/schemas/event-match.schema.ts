// src/events/schemas/event-match.schema.ts
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type EventMatchDocument = HydratedDocument<EventMatch>;

/**
 * One fixture in a multi-team event.
 *
 * Its own collection rather than an array on Event, so each fixture has a
 * stable `_id` that other collections can reference — player ratings (spec §8)
 * hang off a specific match, and an embedded subdocument gives them nothing
 * durable to point at. It also lets fixtures be queried across events
 * ("everything kicking off this weekend") without loading whole events.
 *
 * Scores are `null` until entered — NOT 0, which is a real scoreline. Standings
 * skip any fixture with a null score on either side, so the distinction is
 * load-bearing rather than cosmetic.
 */
@Schema({ timestamps: true })
export class EventMatch {
  @Prop({ required: true, type: Types.ObjectId, ref: 'Event' })
  eventId: Types.ObjectId;

  /** 1..N within the event, assigned at generation time. */
  @Prop({ required: true })
  matchNumber: number;

  @Prop({ required: true })
  teamA: string;

  @Prop({ required: true })
  teamB: string;

  @Prop({ type: Number, default: null })
  scoreA: number | null;

  @Prop({ type: Number, default: null })
  scoreB: number | null;

  @Prop({ type: Date, default: null })
  playedAt: Date | null;

  /**
   * Minutes this fixture is scheduled to last.
   *
   * Lives here rather than on the team, which is where it used to sit: it is a
   * property of a MATCH, not of a squad. Every team in an event carried the
   * same value, so storing it per team was redundant and could drift if one
   * team were ever edited alone — and a fixture list could not report its own
   * length without joining back through a team.
   *
   * Set from the `duration` sent to `POST /events/:id/teams/generate`, and
   * per-fixture, so a one-off longer final becomes possible later without a
   * schema change.
   */
  @Prop({ required: true, min: 1 })
  duration: number;

  // --- Court sports (src/racket/) ------------------------------------------
  // All optional with NO default, so a football fixture is stored exactly as
  // before — these fields only exist on matches the racket endpoints create.
  // For a racket match, `scoreA`/`scoreB` hold GAMES won and `duration` is
  // the scheduling estimate, so every existing reader still works.

  /** 1-based court number; court 1 is the top court in king of the court. */
  @Prop({ type: Number })
  court?: number;

  /** Time slot: every court plays one match per round, at the same time. */
  @Prop({ type: Number })
  round?: number;

  /** Points of each game, in order, e.g. [{a:21,b:18},{a:19,b:21}]. */
  @Prop({
    type: [{ a: { type: Number }, b: { type: Number }, _id: false }],
    default: undefined,
  })
  games?: { a: number; b: number }[];

  /** Name of the winning side once scored; absent until then. */
  @Prop({ type: String })
  winner?: string;

  // --- Basketball pickup games (src/basketball/) ----------------------------
  // Optional, no default: only matches the basketball endpoints create have
  // them. `round` is the game number, `court` is 1, and `scoreA`/`scoreB`
  // stay null until the game is FINAL (then they hold the points), so live
  // games never show up as 0-0 draws in the football standings.

  /** `live` while being scored, `final` once ended. */
  @Prop({ type: String, enum: ['live', 'final'] })
  gameStatus?: 'live' | 'final';

  /** Current period (quarter / half); always 1 in a first-to-N game. */
  @Prop({ type: Number })
  period?: number;

  /** Every basket and foul, oldest first. The live score is their sum. */
  @Prop({
    type: [
      {
        side: { type: String, enum: ['A', 'B'], required: true },
        type: { type: String, enum: ['score', 'foul'], required: true },
        points: { type: Number, default: 0 },
        period: { type: Number, default: 1 },
        playerId: { type: String, default: null },
        playerName: { type: String, default: null },
        by: { type: Types.ObjectId, ref: 'User', default: null },
        at: { type: Date, default: Date.now },
      },
    ],
    default: undefined,
  })
  plays?: {
    _id?: Types.ObjectId;
    side: 'A' | 'B';
    type: 'score' | 'foul';
    points: number;
    period: number;
    playerId: string | null;
    playerName: string | null;
    by: Types.ObjectId | null;
    at: Date;
  }[];

  /** `target` = reached first-to-N (win by X); `manual` = "End game". */
  @Prop({ type: String, enum: ['target', 'manual'] })
  endReason?: 'target' | 'manual';

  /**
   * The rotation state just before this game ended, so "Undo last" can
   * reopen it (and take back the next game it created).
   */
  @Prop({
    type: {
      queue: [String],
      streakTeam: { type: String, default: null },
      streakWins: { type: Number, default: 0 },
      _id: false,
    },
    default: undefined,
  })
  stateBefore?: {
    queue: string[];
    streakTeam: string | null;
    streakWins: number;
  };
}

export const EventMatchSchema = SchemaFactory.createForClass(EventMatch);

// The fixture list is always read per event in match order.
EventMatchSchema.index({ eventId: 1, matchNumber: 1 }, { unique: true });
// Cross-event fixture queries — "what is being played this weekend".
EventMatchSchema.index({ playedAt: -1 });
