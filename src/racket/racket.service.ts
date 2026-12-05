// src/racket/racket.service.ts
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Event, EventDocument } from '../events/schemas/event.schema';
import {
  EventMatch,
  EventMatchDocument,
} from '../events/schemas/event-match.schema';
import {
  EventPlayer,
  EventPlayerDocument,
} from '../events/schemas/event-player.schema';
import {
  Participant,
  loadParticipants,
  stampTeam,
} from '../events/event-participants';
import {
  EventTeamChat,
  EventTeamChatDocument,
} from '../events/schemas/event-team-chat.schema';
import { Team, TeamDocument } from '../events/schemas/team.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { EventsService } from '../events/events.service';
import {
  buildStageFor,
  canEnterScore,
  canModify,
  canShuffle,
} from '../events/events.lifecycle';
import { shuffled } from '../events/events.fixtures';
import { RatingsService } from '../ratings/ratings.service';
import { SportTypesService } from '../sport-types/sport-types.service';
import {
  RacketSportRules,
  RotationMode,
  decideMatch,
  describeRules,
  estimatedMatchMinutes,
  rulesFor,
} from './racket.rules';
import {
  CourtResult,
  PlannedMatch,
  balancedPairs,
  kingOfCourtNext,
  kingOfCourtStart,
  pairLetter,
  racketStandings,
  roundRobinOnCourts,
  roundsThatFit,
  winnerStaysNext,
  winnerStaysStart,
} from './racket.schedule';
import {
  ChangeCourtRefereeDto,
  RacketPreviewQueryDto,
  RacketSetupDto,
} from './dto/racket-setup.dto';
import {
  invalidCourtReferees,
  refereeScoringDenial,
} from './racket.referees';
import {
  CreateRacketPairsDto,
  SwapRacketPlayersDto,
} from './dto/racket-pairs.dto';
import { RacketScoreDto } from './dto/racket-score.dto';

/** Most sides one event can hold (Pair A … Pair AF). */
const MAX_SIDES = 32;

/** Minutes held back from the booking, same as the football schedule. */
const BUFFER_MINUTES = 10;

type Setup = NonNullable<Event['racketSetup']>;

/**
 * Court sports — formats, courts, rotation and points scoring.
 *
 * Entirely additive: it works on the same `teams` / `eventmatches`
 * collections as the football flow (a pair IS a team, so team chat, the
 * players list and `GET /events/:id/teams|matches` all keep working), but
 * through its own endpoints, and only for sports listed in
 * `racket.rules.ts`. Football events are refused here, and nothing in
 * EventsService was changed to make this work.
 */
@Injectable()
export class RacketService {
  constructor(
    @InjectModel(Event.name) private eventModel: Model<EventDocument>,
    @InjectModel(Team.name) private teamModel: Model<TeamDocument>,
    @InjectModel(EventMatch.name)
    private matchModel: Model<EventMatchDocument>,
    @InjectModel(EventPlayer.name)
    private playerModel: Model<EventPlayerDocument>,
    @InjectModel(EventTeamChat.name)
    private teamChatModel: Model<EventTeamChatDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private readonly eventsService: EventsService,
    private readonly ratingsService: RatingsService,
    private readonly sportTypesService: SportTypesService,
  ) {}

  // ------------------------------------------------------------- reads

  /** `GET /events/:id/racket/rules` — the options the setup sheet offers. */
  async rules(eventId: string) {
    const event = await this.findEvent(eventId);
    const rules = this.requireRules(event);
    return {
      rules: describeRules(rules),
      setup: event.racketSetup ?? null,
    };
  }

  /**
   * `GET /events/:id/racket/preview` — the "10 pairs · 45 matches · about
   * 3h" footer. Saved setup, overridden by whatever the query sends, so the
   * sheet can recalculate on every tap without saving.
   */
  async preview(eventId: string, userId: string, query: RacketPreviewQueryDto) {
    const event = await this.eventsService.assertOrganizer(eventId, userId);
    const rules = this.requireRules(event);
    const setup = this.resolveSetup(rules, {
      ...(event.toObject().racketSetup ?? {}),
      ...stripUndefined(query),
    } as Partial<RacketSetupDto>);
    const participants = await this.participants(eventId);
    return this.estimate(event, setup, participants.length);
  }

  /** `GET /events/:id/racket/pairs` — pairs with player levels. */
  async listPairs(eventId: string) {
    const event = await this.findEvent(eventId);
    this.requireRules(event);

    const teams = await this.teamModel
      .find({ eventId: event._id })
      .sort({ _id: 1 })
      .lean();
    const participants = await this.participants(eventId);
    const byId = new Map(participants.map((p) => [p.id, p]));

    const pairs = teams.map((team) => {
      const members = [
        ...(team.players ?? []).map((id) => byId.get(String(id))),
        ...(team.guests ?? []).map((id) => byId.get(String(id))),
      ].filter((p): p is Participant => !!p);
      return {
        _id: team._id,
        name: team.name,
        size: team.numberOfPlayers,
        players: members.map(({ id, kind, name, rating }) => ({
          id,
          kind,
          name,
          rating,
        })),
        level: round1(average(members.map((m) => m.level))),
      };
    });

    const assigned = new Set(
      pairs.flatMap((pair) => pair.players.map((p) => p.id)),
    );
    return {
      pairs,
      unassigned: participants
        .filter((p) => !assigned.has(p.id))
        .map(({ id, kind, name, rating }) => ({ id, kind, name, rating })),
    };
  }

  /** `GET /events/:id/racket/schedule` — matches grouped by round, then court. */
  async schedule(eventId: string) {
    const event = await this.findEvent(eventId);
    this.requireRules(event);
    const matches = await this.matchModel
      .find({ eventId: event._id })
      .sort({ round: 1, court: 1, matchNumber: 1 })
      .lean();

    const rounds = new Map<number, typeof matches>();
    for (const match of matches) {
      const round = match.round ?? 0;
      if (!rounds.has(round)) rounds.set(round, []);
      rounds.get(round)!.push(match);
    }
    return {
      setup: event.racketSetup ?? null,
      waiting: event.racketSetup?.queue ?? [],
      rounds: [...rounds.entries()].map(([round, list]) => ({
        round,
        matches: list,
      })),
    };
  }

  /** `GET /events/:id/racket/standings` — wins, game diff, point diff. */
  async standings(eventId: string) {
    const event = await this.findEvent(eventId);
    this.requireRules(event);
    const [matches, teams] = await Promise.all([
      this.matchModel.find({ eventId: event._id }).lean(),
      this.teamModel.find({ eventId: event._id }).select('name').lean(),
    ]);
    const table = racketStandings(
      matches,
      teams.map((t) => t.name),
    );

    // King of the court: where each side stands right now is part of the
    // result — court 1 at the end is the "king".
    if (event.racketSetup?.rotationMode === 'king_of_court') {
      const latest = new Map<string, { round: number; court: number }>();
      for (const m of matches) {
        for (const side of [m.teamA, m.teamB]) {
          const seen = latest.get(side);
          if (!seen || (m.round ?? 0) > seen.round) {
            latest.set(side, { round: m.round ?? 0, court: m.court ?? 0 });
          }
        }
      }
      return {
        rotationMode: 'king_of_court',
        standings: table.map((row) => ({
          ...row,
          currentCourt: latest.get(row.team)?.court ?? null,
        })),
      };
    }
    return { rotationMode: event.racketSetup?.rotationMode ?? null, standings: table };
  }

  // ------------------------------------------------------------- writes

  /** `PUT /events/:id/racket/setup` — save the setup sheet. */
  async saveSetup(eventId: string, userId: string, dto: RacketSetupDto) {
    const event = await this.eventsService.assertOrganizer(eventId, userId);
    const rules = this.requireRules(event);
    if (!['join', 'preparation'].includes(event.status)) {
      throw new BadRequestException(
        `The match setup can only be changed before play starts (event is '${event.status}')`,
      );
    }

    const resolved = this.resolveSetup(rules, dto);
    const referees = await this.resolveReferees(event, dto, resolved.courtCount);
    const racketSetup: Setup = {
      ...resolved,
      ...referees,
      queue: [],
      currentRound: 0,
      stateVersion: (event.racketSetup?.stateVersion ?? 0) + 1,
      updatedBy: new Types.ObjectId(userId),
    };
    // A targeted $set: a full save() would re-validate every legacy field on
    // the event, which is not this endpoint's business.
    await this.eventModel.updateOne(
      { _id: event._id },
      { $set: { racketSetup } },
    );

    const participants = await this.participants(eventId);
    const existingSides = await this.teamModel.countDocuments({
      eventId: event._id,
    });
    return {
      setup: racketSetup,
      preview: this.estimate(event, resolved, participants.length),
      // Pairs built for the old format no longer fit the new one.
      pairsNeedRebuild:
        existingSides > 0 &&
        event.racketSetup?.playersPerSide !== resolved.playersPerSide,
    };
  }

  /**
   * `POST /events/:id/racket/pairs` — "Create 10 pairs" and "Shuffle".
   *
   * Replaces every team on the event (and its matches), the same way
   * `POST /teams/generate` does: rebuilding is legal during preparation, and
   * leftover teams would have no fixtures.
   */
  async createPairs(eventId: string, userId: string, dto: CreateRacketPairsDto) {
    const event = await this.eventsService.assertOrganizer(eventId, userId);
    this.requireRules(event);
    await this.assertBuildStage(event, 'Pairs can only be created');
    const setup = this.requireSetup(event);
    const perSide = setup.playersPerSide;

    const participants = await this.participants(eventId);
    const sideCount = Math.floor(participants.length / perSide);
    if (sideCount < 2) {
      throw new BadRequestException(
        `At least ${perSide * 2} joined players are needed for ${setup.format}`,
      );
    }
    if (sideCount > MAX_SIDES) {
      throw new BadRequestException(
        `At most ${MAX_SIDES} sides per event; ${participants.length} players ` +
          `make ${sideCount}.`,
      );
    }

    // Balanced also SEEDS: sides come out strongest first, which is the order
    // king of the court puts them on the courts.
    let sides: Participant[][];
    if ((dto.mode ?? 'balanced') === 'balanced') {
      sides = balancedPairs(participants, perSide).sort(
        (x, y) =>
          average(y.map((p) => p.level)) - average(x.map((p) => p.level)),
      );
    } else {
      const mixed = shuffled(participants);
      sides = Array.from({ length: sideCount }, (_, i) =>
        mixed.slice(i * perSide, i * perSide + perSide),
      );
    }

    const label = perSide === 1 ? 'Player' : 'Pair';
    const names = sides.map((_, i) => `${label} ${pairLetter(i)}`);

    await this.matchModel.deleteMany({ eventId: event._id });
    await this.teamModel.deleteMany({ eventId: event._id });
    await this.playerModel.updateMany(
      { eventId: event._id },
      { $set: { team: null } },
    );

    await this.teamModel.insertMany(
      sides.map((side, i) => ({
        eventId: event._id,
        groupId: event.groupId ?? null,
        name: names[i],
        players: side
          .filter((p) => p.kind === 'user')
          .map((p) => new Types.ObjectId(p.id)),
        guests: side
          .filter((p) => p.kind === 'guest')
          .map((p) => new Types.ObjectId(p.id)),
        numberOfPlayers: perSide,
        status: 'ready',
      })),
    );
    await Promise.all(
      sides.map((side, i) => this.stampTeam(event._id, side, names[i])),
    );
    await Promise.all(
      names.map((team) =>
        this.teamChatModel.updateOne(
          { eventId: event._id, team },
          { $setOnInsert: { eventId: event._id, team, archived: false } },
          { upsert: true },
        ),
      ),
    );
    await this.resetProgress(event._id);

    return this.listPairs(eventId);
  }

  /**
   * `POST /events/:id/racket/pairs/swap` — swap two players between pairs,
   * or swap a benched (unpaired) player in for a paired one.
   */
  async swapPlayers(eventId: string, userId: string, dto: SwapRacketPlayersDto) {
    const event = await this.eventsService.assertOrganizer(eventId, userId);
    this.requireRules(event);
    await this.assertBuildStage(event, 'Players can only be swapped');
    if (dto.playerA === dto.playerB) {
      throw new BadRequestException('Pick two different players');
    }

    const participants = await this.participants(eventId);
    const byId = new Map(participants.map((p) => [p.id, p]));
    const a = byId.get(dto.playerA);
    const b = byId.get(dto.playerB);
    if (!a || !b) {
      throw new BadRequestException(
        'Both players must be joined (or approved guests) on this event',
      );
    }

    const teams = await this.teamModel.find({ eventId: event._id });
    const teamOf = (p: Participant) =>
      teams.find((t) =>
        (p.kind === 'user' ? t.players : t.guests).some(
          (id) => String(id) === p.id,
        ),
      ) ?? null;
    const teamA = teamOf(a);
    const teamB = teamOf(b);
    if (!teamA && !teamB) {
      throw new BadRequestException('Neither player is in a pair');
    }
    if (teamA && teamB && teamA._id.equals(teamB._id)) {
      throw new BadRequestException('Those two players are already partners');
    }

    const remove = (team: TeamDocument, p: Participant) => {
      if (p.kind === 'user') {
        team.players = team.players.filter((id) => String(id) !== p.id);
        // A role belongs to the player in THIS team — it does not travel.
        team.playerRoles = (team.playerRoles ?? []).filter(
          (r) => String(r.userId) !== p.id,
        );
      } else {
        team.guests = team.guests.filter((id) => String(id) !== p.id);
      }
    };
    const add = (team: TeamDocument, p: Participant) => {
      (p.kind === 'user' ? team.players : team.guests).push(
        new Types.ObjectId(p.id),
      );
    };

    if (teamA) {
      remove(teamA, a);
      add(teamA, b);
    }
    if (teamB) {
      remove(teamB, b);
      add(teamB, a);
    }
    await Promise.all([teamA?.save(), teamB?.save()]);
    await this.stampTeam(event._id, [b], teamA?.name ?? null);
    await this.stampTeam(event._id, [a], teamB?.name ?? null);

    return this.listPairs(eventId);
  }

  /**
   * `POST /events/:id/racket/matches/generate` — "Confirm pairs".
   *
   * round_robin: every match, laid out on the courts round by round.
   * winner_stays / king_of_court: round 1 only; later rounds are created as
   * results come in (see `scoreMatch`).
   */
  async generateMatches(eventId: string, userId: string) {
    const event = await this.eventsService.assertOrganizer(eventId, userId);
    this.requireRules(event);
    await this.assertBuildStage(event, 'Matches can only be generated');
    const setup = this.requireSetup(event);

    const teams = await this.teamModel
      .find({ eventId: event._id })
      .sort({ _id: 1 })
      .select('name')
      .lean();
    if (teams.length < 2) {
      throw new BadRequestException(
        'Create the pairs first (POST /events/:id/racket/pairs)',
      );
    }
    // Creation order = seeding order (balanced pairs are created strongest
    // first), which king of the court relies on.
    const names = teams.map((t) => t.name);

    let planned: PlannedMatch[];
    let queue: string[] = [];
    switch (setup.rotationMode as RotationMode) {
      case 'winner_stays': {
        const start = winnerStaysStart(names, setup.courtCount);
        planned = start.matches;
        queue = start.queue;
        break;
      }
      case 'king_of_court': {
        const start = kingOfCourtStart(names, setup.courtCount);
        planned = start.matches;
        queue = start.waiting;
        break;
      }
      default:
        planned = roundRobinOnCourts(names, setup.courtCount);
    }

    await this.matchModel.deleteMany({ eventId: event._id });
    const matches = await this.matchModel.insertMany(
      planned.map((m, i) => this.matchRow(event._id, setup, m, i + 1)),
    );
    await this.eventModel.updateOne(
      { _id: event._id },
      {
        $set: {
          'racketSetup.queue': queue,
          'racketSetup.currentRound': 1,
        },
        $inc: { 'racketSetup.stateVersion': 1 },
      },
    );

    const rounds = Math.max(0, ...planned.map((m) => m.round));
    return {
      message: 'Matches generated successfully',
      rotationMode: setup.rotationMode,
      matchCount: matches.length,
      rounds,
      waiting: queue,
      estimatedMinutes:
        setup.rotationMode === 'round_robin'
          ? rounds * setup.matchMinutes
          : null,
      matches,
    };
  }

  /**
   * `PATCH /events/:id/racket/matches/:matchNumber` — enter the points of
   * each game. Validated against the event's race-to / best-of / win-by;
   * games won become scoreA/scoreB so every existing reader still works.
   *
   * In winner_stays and king_of_court a FIRST result also creates what comes
   * next. A correction that changes the winner is refused once a later match
   * was built from it (409), because that match would be against the wrong
   * side.
   */
  async scoreMatch(
    eventId: string,
    userId: string,
    matchNumber: number,
    dto: RacketScoreDto,
  ) {
    const event = await this.findEvent(eventId);
    const rules = this.requireRules(event);
    const setup = this.requireSetup(event);

    const match = await this.matchModel.findOne({
      eventId: event._id,
      matchNumber,
    });
    if (!match) throw new NotFoundException(`No match numbered ${matchNumber}`);
    await this.assertCanScore(event, setup, match, userId);

    if (!canEnterScore(event.status)) {
      throw new BadRequestException(
        `Scores can only be entered once the match is underway (event is '${event.status}')`,
      );
    }

    let outcome;
    try {
      outcome = decideMatch(
        dto.games,
        setup.raceTo,
        setup.bestOf,
        rules.winBy,
        rules.capFor(setup.raceTo),
      );
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
    const winner = outcome.winner === 'A' ? match.teamA : match.teamB;
    const loser = outcome.winner === 'A' ? match.teamB : match.teamA;
    const firstResult = !match.winner;
    const mode = setup.rotationMode as RotationMode;

    if (!firstResult && match.winner !== winner && mode !== 'round_robin') {
      const later = await this.matchModel.exists({
        eventId: event._id,
        round: { $gt: match.round ?? 0 },
        ...(mode === 'winner_stays' ? { court: match.court } : {}),
      });
      if (later) {
        throw new ConflictException(
          'This result already decided the next match, so its winner can no ' +
            'longer change. Correct the points without changing the winner.',
        );
      }
    }

    match.games = dto.games.map(({ a, b }) => ({ a, b }));
    match.scoreA = outcome.gamesA;
    match.scoreB = outcome.gamesB;
    match.winner = winner;
    match.playedAt = match.playedAt ?? new Date();
    await match.save();

    let next: unknown[] = [];
    if (firstResult && mode === 'winner_stays') {
      next = await this.advanceWinnerStays(event, setup, match, winner, loser);
    } else if (firstResult && mode === 'king_of_court') {
      next = await this.advanceKingOfCourt(event, setup, match.round ?? 1);
    }
    return { match: match.toJSON(), next };
  }

  /**
   * `PATCH /events/:id/racket/courts/:court/referee` — "Change referee".
   * Owner/admin only, at any point before the event is archived (including
   * while games are running). `userId: null` leaves the court without one,
   * so only the owner/admin can score it.
   */
  async changeCourtReferee(
    eventId: string,
    userId: string,
    court: number,
    dto: ChangeCourtRefereeDto,
  ) {
    const event = await this.eventsService.assertOrganizer(eventId, userId);
    this.requireRules(event);
    const setup = this.requireSetup(event);
    if (!canModify(event.status)) {
      throw new BadRequestException(
        'This event is archived; referees can no longer be changed',
      );
    }
    if (!setup.useReferees) {
      throw new BadRequestException(
        'Referees are off for this event — turn on useReferees in the setup',
      );
    }

    const others = (setup.courtReferees ?? [])
      .filter((r) => r.court !== court)
      .map((r) => ({ court: r.court, userId: String(r.userId) }));
    const next = dto.userId ? [...others, { court, userId: dto.userId }] : others;
    const error = invalidCourtReferees(
      next,
      setup.courtCount,
      await this.eligibleRefereeIds(eventId),
    );
    if (error) throw new BadRequestException(error);

    const courtReferees = next
      .sort((a, b) => a.court - b.court)
      .map((r) => ({ court: r.court, userId: new Types.ObjectId(r.userId) }));
    await this.eventModel.updateOne(
      { _id: event._id },
      { $set: { 'racketSetup.courtReferees': courtReferees } },
    );
    return { court, userId: dto.userId, useReferees: true, courtReferees };
  }

  /**
   * Owner/admin (or the creator) score any court. Anyone else only when
   * referees are on, they are the referee of this match's court, and they
   * are not playing in it. A court with no referee: owner/admin only.
   */
  private async assertCanScore(
    event: EventDocument,
    setup: Setup,
    match: EventMatchDocument,
    userId: string,
  ) {
    try {
      await this.eventsService.assertOrganizer(String(event._id), userId);
      return;
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
    }

    const sides = await this.teamModel
      .find({ eventId: event._id, name: { $in: [match.teamA, match.teamB] } })
      .select('players')
      .lean();
    const playing = sides.flatMap((t) => (t.players ?? []).map(String));
    const denial = refereeScoringDenial(setup, match.court, userId, playing);
    if (denial) throw new ForbiddenException(denial);
  }

  /** useReferees + courtReferees for a setup save, validated. */
  private async resolveReferees(
    event: EventDocument,
    dto: RacketSetupDto,
    courtCount: number,
  ) {
    const saved = event.racketSetup;
    const useReferees = dto.useReferees ?? saved?.useReferees ?? false;
    if (!useReferees) return { useReferees, courtReferees: [] };

    let list: { court: number; userId: string }[];
    if (dto.courtReferees) {
      list = dto.courtReferees.map((r) => ({
        court: r.court,
        userId: r.userId,
      }));
      const error = invalidCourtReferees(
        list,
        courtCount,
        await this.eligibleRefereeIds(String(event._id)),
      );
      if (error) throw new BadRequestException(error);
    } else {
      // Keep what was saved, minus courts that no longer exist.
      list = (saved?.courtReferees ?? [])
        .filter((r) => r.court <= courtCount)
        .map((r) => ({ court: r.court, userId: String(r.userId) }));
    }
    return {
      useReferees,
      courtReferees: list
        .sort((a, b) => a.court - b.court)
        .map((r) => ({ court: r.court, userId: new Types.ObjectId(r.userId) })),
    };
  }

  /** Who may referee a court: registered players who joined the event. */
  private async eligibleRefereeIds(eventId: string) {
    const participants = await this.participants(eventId);
    return new Set(
      participants.filter((p) => p.kind === 'user').map((p) => p.id),
    );
  }

  // ------------------------------------------------------- progression

  private async advanceWinnerStays(
    event: EventDocument,
    setup: Setup,
    match: EventMatchDocument,
    winner: string,
    loser: string,
  ) {
    const round = (match.round ?? 1) + 1;
    if (round > this.roundCap(event, setup)) return [];

    // Compare-and-set on stateVersion: two courts finishing at the same
    // moment must not both take the head of the queue.
    for (let attempt = 0; attempt < 5; attempt++) {
      const fresh = await this.eventModel
        .findById(event._id)
        .select('racketSetup')
        .lean();
      const state = fresh?.racketSetup;
      if (!state) return [];
      const { challenger, queue } = winnerStaysNext(winner, loser, state.queue);
      const won = await this.eventModel.updateOne(
        { _id: event._id, 'racketSetup.stateVersion': state.stateVersion },
        {
          $set: {
            'racketSetup.queue': queue,
            'racketSetup.currentRound': Math.max(state.currentRound, round),
          },
          $inc: { 'racketSetup.stateVersion': 1 },
        },
      );
      if (won.modifiedCount === 1) {
        return [
          await this.appendMatch(event._id, setup, {
            round,
            court: match.court ?? 1,
            teamA: winner,
            teamB: challenger,
          }),
        ];
      }
    }
    throw new ConflictException('Scores are being entered too fast — retry');
  }

  private async advanceKingOfCourt(
    event: EventDocument,
    setup: Setup,
    round: number,
  ) {
    const roundMatches = await this.matchModel
      .find({ eventId: event._id, round })
      .lean();
    if (roundMatches.some((m) => !m.winner)) return [];
    if (round + 1 > this.roundCap(event, setup)) return [];

    // Only the request that moves currentRound from `round` builds the next
    // round, so two last-results arriving together cannot build it twice.
    const fresh = await this.eventModel.findOneAndUpdate(
      { _id: event._id, 'racketSetup.currentRound': round },
      {
        $set: { 'racketSetup.currentRound': round + 1 },
        $inc: { 'racketSetup.stateVersion': 1 },
      },
      { returnDocument: 'before' },
    );
    if (!fresh?.racketSetup) return [];

    const results: CourtResult[] = roundMatches.map((m) => ({
      court: m.court ?? 1,
      winner: m.winner!,
      loser: m.winner === m.teamA ? m.teamB : m.teamA,
    }));
    const { matches, waiting } = kingOfCourtNext(
      results,
      fresh.racketSetup.queue ?? [],
      round + 1,
    );
    await this.eventModel.updateOne(
      { _id: event._id },
      { $set: { 'racketSetup.queue': waiting } },
    );

    const created: unknown[] = [];
    for (const m of matches) {
      created.push(await this.appendMatch(event._id, setup, m));
    }
    return created;
  }

  /** Inserts after the highest matchNumber, retrying on a concurrent clash. */
  private async appendMatch(
    eventId: Types.ObjectId,
    setup: Setup,
    planned: PlannedMatch,
  ) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const last = await this.matchModel
        .findOne({ eventId })
        .sort({ matchNumber: -1 })
        .select('matchNumber')
        .lean();
      try {
        const created = await this.matchModel.create(
          this.matchRow(eventId, setup, planned, (last?.matchNumber ?? 0) + 1),
        );
        return created.toJSON();
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
      }
    }
    throw new ConflictException('Could not number the next match — retry');
  }

  private matchRow(
    eventId: Types.ObjectId,
    setup: Setup,
    planned: PlannedMatch,
    matchNumber: number,
  ) {
    return {
      eventId,
      matchNumber,
      teamA: planned.teamA,
      teamB: planned.teamB,
      round: planned.round,
      court: planned.court,
      scoreA: null,
      scoreB: null,
      playedAt: null,
      // The estimate: what the schedule and every football-era reader use.
      duration: setup.matchMinutes,
    };
  }

  /** Open-ended modes stop creating rounds once the booking is used up. */
  private roundCap(event: EventDocument, setup: Setup) {
    return roundsThatFit(event.duration, setup.matchMinutes, BUFFER_MINUTES);
  }

  private async resetProgress(eventId: Types.ObjectId) {
    await this.eventModel.updateOne(
      { _id: eventId, racketSetup: { $type: 'object' } },
      {
        $set: { 'racketSetup.queue': [], 'racketSetup.currentRound': 0 },
        $inc: { 'racketSetup.stateVersion': 1 },
      },
    );
  }

  // ------------------------------------------------------------ helpers

  private async findEvent(eventId: string) {
    if (!Types.ObjectId.isValid(eventId)) {
      throw new NotFoundException('Event not found');
    }
    const event = await this.eventModel.findById(eventId);
    if (!event) throw new NotFoundException('Event not found');
    return event;
  }

  /** The sport's rules — refuses football and every non-court sport. */
  private requireRules(event: EventDocument): RacketSportRules {
    if (event.type === 'challenge') {
      throw new BadRequestException(
        'Challenge events use the regular team flow',
      );
    }
    const rules = rulesFor(event.sportType);
    if (!rules) {
      throw new BadRequestException(
        `'${event.sportType}' is not a court sport — use the regular ` +
          'teams/matches endpoints',
      );
    }
    return rules;
  }

  private requireSetup(event: EventDocument): Setup {
    if (!event.racketSetup) {
      throw new BadRequestException(
        'Save the match setup first (PUT /events/:id/racket/setup)',
      );
    }
    return event.racketSetup;
  }

  /** Same stage gate as the football team/match builders. */
  private async assertBuildStage(event: EventDocument, action: string) {
    const sport = await this.sportTypesService.findByValue(event.sportType);
    const matchProvided = sport?.matchProvided;
    if (!canShuffle(event.status, matchProvided, event.type)) {
      throw new BadRequestException(
        `${action} during ${buildStageFor(matchProvided, event.type)} ` +
          `(event is '${event.status}')`,
      );
    }
  }

  /** Fills in sport defaults and rejects options the sport does not offer. */
  private resolveSetup(
    rules: RacketSportRules,
    input: Partial<RacketSetupDto>,
  ) {
    const format =
      rules.formats.find((f) => f.value === input.format) ??
      (input.format ? null : rules.formats[rules.formats.length - 1]);
    if (!format) {
      throw new BadRequestException(
        `format must be one of: ${rules.formats.map((f) => f.value).join(', ')}`,
      );
    }
    const raceTo = input.raceTo ?? rules.defaultRaceTo;
    if (!rules.raceToOptions.includes(raceTo)) {
      throw new BadRequestException(
        `raceTo must be one of: ${rules.raceToOptions.join(', ')}`,
      );
    }
    const bestOf = input.bestOf ?? rules.defaultBestOf;
    if (!rules.bestOfOptions.includes(bestOf)) {
      throw new BadRequestException(
        `bestOf must be one of: ${rules.bestOfOptions.join(', ')}`,
      );
    }
    const courtCount = input.courtCount ?? 1;
    if (courtCount < 1 || courtCount > rules.maxCourts) {
      throw new BadRequestException(
        `courtCount must be between 1 and ${rules.maxCourts}`,
      );
    }
    return {
      format: format.value,
      playersPerSide: format.playersPerSide,
      courtCount,
      rotationMode: (input.rotationMode ?? 'round_robin') as string,
      raceTo,
      bestOf,
      matchMinutes: estimatedMatchMinutes(rules, raceTo, bestOf),
    };
  }

  /** The footer numbers, for a given setup and player count. */
  private estimate(
    event: EventDocument,
    setup: ReturnType<RacketService['resolveSetup']>,
    playerCount: number,
  ) {
    const pairs = Math.floor(playerCount / setup.playersPerSide);
    const activeCourts = Math.max(
      0,
      Math.min(setup.courtCount, Math.floor(pairs / 2)),
    );

    let matches = 0;
    let rounds = 0;
    if (pairs >= 2) {
      if (setup.rotationMode === 'round_robin') {
        const names = Array.from({ length: pairs }, (_, i) => String(i));
        rounds = Math.max(
          0,
          ...roundRobinOnCourts(names, setup.courtCount).map((m) => m.round),
        );
        matches = (pairs * (pairs - 1)) / 2;
      } else {
        // Open-ended: as many rounds as the booking holds.
        rounds = roundsThatFit(event.duration, setup.matchMinutes, BUFFER_MINUTES);
        matches = rounds * activeCourts;
      }
    }
    const totalMinutes = rounds * setup.matchMinutes;
    return {
      ...setup,
      players: playerCount,
      pairs,
      unpairedPlayers: playerCount - pairs * setup.playersPerSide,
      activeCourts,
      playingAtOnce: activeCourts * setup.playersPerSide * 2,
      matches,
      rounds,
      totalMinutes,
      eventDuration: event.duration,
      fitsEventDuration: totalMinutes <= event.duration,
    };
  }

  /** Everyone who will play: joined players and approved guests, with a level. */
  private participants(eventId: string): Promise<Participant[]> {
    return loadParticipants(
      this.playerModel,
      this.userModel,
      this.ratingsService,
      eventId,
    );
  }

  /** Keeps EventPlayer.team in step with the team arrays. */
  private stampTeam(
    eventId: Types.ObjectId,
    people: Participant[],
    team: string | null,
  ) {
    return stampTeam(this.playerModel, eventId, people, team);
  }
}

function average(values: number[]): number {
  return values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}
