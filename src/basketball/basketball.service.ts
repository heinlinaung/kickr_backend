// src/basketball/basketball.service.ts
import {
  BadRequestException,
  ConflictException,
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
  EventTeamChat,
  EventTeamChatDocument,
} from '../events/schemas/event-team-chat.schema';
import { Team, TeamDocument } from '../events/schemas/team.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { EventsService } from '../events/events.service';
import {
  buildStageFor,
  canEnterScore,
  canShuffle,
} from '../events/events.lifecycle';
import { shuffled } from '../events/events.fixtures';
import {
  Participant,
  loadParticipants,
  stampTeam,
} from '../events/event-participants';
import { RatingsService } from '../ratings/ratings.service';
import { SportTypesService } from '../sport-types/sport-types.service';
import {
  MAX_TEAMS,
  NextGameMode,
  ResolvedSetup,
  SetupInput,
  RotationState,
  TEAM_FOUL_LIMIT,
  basketballStandings,
  buildTeams,
  describeRules,
  isBasketball,
  nextGame,
  reachedTarget,
  resolveSetup,
  tally,
  teamLetter,
  teamPlan,
} from './basketball.rules';
import {
  BasketballPlayDto,
  BasketballPreviewQueryDto,
  BasketballSetupDto,
  CreateBasketballTeamsDto,
  SwapBasketballPlayersDto,
} from './dto/basketball.dto';

type Setup = NonNullable<Event['basketballSetup']>;
type Play = NonNullable<EventMatch['plays']>[number];
type MatchLike = EventMatch & { _id: Types.ObjectId };

/** Owner/admin, plus the group referee — the same people who score football. */
const SCORER_ROLES = ['owner', 'admin', 'referee'] as const;

const COURT_NAME = 'Main court';

/**
 * Basketball pickup games — set up games, live scoring, winner-stays / both-out
 * rotation.
 *
 * Additive, like the court-sport module: teams live in the same `teams`
 * collection and each game is an `eventmatches` row (`round` = game number),
 * so team chat, the roster and `GET /events/:id/teams|matches` keep working.
 * Only `sportType: basketball` events are accepted.
 */
@Injectable()
export class BasketballService {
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

  // ================================================================ setup

  /** `GET rules` — options for the sheet, plus the saved setup (or null). */
  async rules(eventId: string) {
    const event = await this.findEvent(eventId);
    this.requireBasketball(event);
    return { rules: describeRules(), setup: event.basketballSetup ?? null };
  }

  /** `GET preview` — "17 players joined · 3 teams of 5 · 2 extra as subs". */
  async preview(
    eventId: string,
    userId: string,
    query: BasketballPreviewQueryDto,
  ) {
    const event = await this.eventsService.assertOrganizer(eventId, userId);
    this.requireBasketball(event);
    const saved = event.toObject().basketballSetup ?? {};
    const setup = this.resolve({ ...saved, ...stripUndefined(query) });
    const participants = await this.participants(eventId);
    return this.estimate(setup, participants.length);
  }

  /** `PUT setup` — save the sheet. Allowed until play starts. */
  async saveSetup(eventId: string, userId: string, dto: BasketballSetupDto) {
    const event = await this.eventsService.assertOrganizer(eventId, userId);
    this.requireBasketball(event);
    if (!['join', 'preparation', 'ready_to_play'].includes(event.status)) {
      throw new BadRequestException(
        `Games can only be set up before play starts (event is '${event.status}')`,
      );
    }
    const resolved = this.resolve({ ...dto });
    const basketballSetup: Setup = {
      ...resolved,
      queue: [],
      streakTeam: null,
      streakWins: 0,
      stateVersion: (event.basketballSetup?.stateVersion ?? 0) + 1,
      updatedBy: new Types.ObjectId(userId),
    };
    await this.eventModel.updateOne(
      { _id: event._id },
      { $set: { basketballSetup } },
    );

    const participants = await this.participants(eventId);
    const existingTeams = await this.teamModel
      .find({ eventId: event._id })
      .select('numberOfPlayers')
      .lean();
    return {
      setup: basketballSetup,
      preview: this.estimate(resolved, participants.length),
      // Teams built for another format no longer fit.
      teamsNeedRebuild:
        existingTeams.length > 0 &&
        existingTeams.some(
          (t) => t.numberOfPlayers !== resolved.playersPerSide,
        ),
    };
  }

  // ================================================================ teams

  /** `GET teams` — teams with their players (subs included) and who is left. */
  async listTeams(eventId: string) {
    const event = await this.findEvent(eventId);
    this.requireBasketball(event);
    const [teams, participants] = await Promise.all([
      this.teamModel.find({ eventId: event._id }).sort({ _id: 1 }).lean(),
      this.participants(eventId),
    ]);
    const byId = new Map(participants.map((p) => [p.id, p]));

    const list = teams.map((team) => {
      const members = this.membersOf(team, byId);
      return {
        _id: team._id,
        name: team.name,
        letter: letterOf(team.name),
        size: team.numberOfPlayers,
        subs: Math.max(0, members.length - team.numberOfPlayers),
        level: round1(average(members.map((m) => m.level))),
        players: members.map(publicPlayer),
      };
    });
    const assigned = new Set(list.flatMap((t) => t.players.map((p) => p.id)));
    return {
      teams: list,
      unassigned: participants
        .filter((p) => !assigned.has(p.id))
        .map(publicPlayer),
    };
  }

  /**
   * `POST teams` — build (or "Shuffle") the teams. Full teams of the format's
   * size; extra players join the first teams as subs. Replaces every team and
   * game on the event.
   */
  async createTeams(
    eventId: string,
    userId: string,
    dto: CreateBasketballTeamsDto,
  ) {
    const event = await this.eventsService.assertOrganizer(eventId, userId);
    this.requireBasketball(event);
    await this.assertBuildStage(event, 'Teams can only be built');
    const setup = this.requireSetup(event);
    const perSide = setup.playersPerSide;

    const participants = await this.participants(eventId);
    const plan = teamPlan(participants.length, perSide);
    if (plan.teams < 2) {
      throw new BadRequestException(
        `At least ${perSide * 2} joined players are needed for ${setup.format}`,
      );
    }
    if (plan.teams > MAX_TEAMS) {
      throw new BadRequestException(`At most ${MAX_TEAMS} teams per event`);
    }

    const mode = dto.mode ?? 'balanced';
    const sides = buildTeams(
      mode === 'random' ? shuffled(participants) : participants,
      plan.sizes,
      mode,
    );
    const names = sides.map((_, i) => `Team ${teamLetter(i)}`);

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
      sides.map((side, i) =>
        stampTeam(this.playerModel, event._id, side, names[i]),
      ),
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
    await this.resetRotation(event._id);
    return this.listTeams(eventId);
  }

  /** `POST teams/swap` — swap two players, or bring an unassigned one in. */
  async swapPlayers(
    eventId: string,
    userId: string,
    dto: SwapBasketballPlayersDto,
  ) {
    const event = await this.eventsService.assertOrganizer(eventId, userId);
    this.requireBasketball(event);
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
      throw new BadRequestException('Neither player is on a team');
    }
    if (teamA && teamB && teamA._id.equals(teamB._id)) {
      throw new BadRequestException('Those two players are already teammates');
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
    await stampTeam(this.playerModel, event._id, [b], teamA?.name ?? null);
    await stampTeam(this.playerModel, event._id, [a], teamB?.name ?? null);
    return this.listTeams(eventId);
  }

  // ================================================================ games

  /**
   * `POST games/start` — "Start games": game 1 is Team A vs Team B, every
   * other team waits in order. Replaces any games already played. Allowed in
   * the build stage or once playing.
   */
  async startGames(eventId: string, userId: string) {
    const event = await this.eventsService.assertOrganizer(eventId, userId);
    this.requireBasketball(event);
    const setup = this.requireSetup(event);
    const sport = await this.sportTypesService.findByValue(event.sportType);
    if (
      !canShuffle(event.status, sport?.matchProvided, event.type) &&
      event.status !== 'playing'
    ) {
      throw new BadRequestException(
        `Games can only be started during ${buildStageFor(sport?.matchProvided, event.type)} ` +
          `or playing (event is '${event.status}')`,
      );
    }

    const teams = await this.teamModel
      .find({ eventId: event._id })
      .sort({ _id: 1 })
      .select('name')
      .lean();
    if (teams.length < 2) {
      throw new BadRequestException(
        'Build the teams first (POST /events/:id/basketball/teams)',
      );
    }
    const names = teams.map((t) => t.name);

    await this.matchModel.deleteMany({ eventId: event._id });
    await this.eventModel.updateOne(
      { _id: event._id },
      {
        $set: {
          'basketballSetup.queue': names.slice(2),
          'basketballSetup.streakTeam': null,
          'basketballSetup.streakWins': 0,
        },
        $inc: { 'basketballSetup.stateVersion': 1 },
      },
    );
    await this.matchModel.create(
      this.gameRow(event._id, setup, names[0], names[1], 1),
    );
    return this.live(eventId);
  }

  /**
   * `GET games/live` — the Live tab: the game being played, the play log
   * (newest first), who is up next, and how many results there are.
   */
  async live(eventId: string) {
    const event = await this.findEvent(eventId);
    this.requireBasketball(event);
    const setup = this.requireSetup(event);
    const ctx = await this.context(event);

    const [current, results] = await Promise.all([
      this.matchModel
        .findOne({ eventId: event._id, gameStatus: 'live' })
        .sort({ matchNumber: -1 })
        .lean(),
      this.matchModel.countDocuments({
        eventId: event._id,
        gameStatus: 'final',
      }),
    ]);

    return {
      game: current ? this.gameView(current, setup, ctx) : null,
      upNext: {
        label:
          setup.nextGame === 'winner_stays' ? 'Plays the winner' : 'Next in',
        teams: (setup.queue ?? []).map((name) => ({
          name,
          letter: letterOf(name),
          players: ctx.playersOf(name).map((p) => p.name),
        })),
      },
      results,
    };
  }

  /** `GET games` — the Results tab: finished games, newest first. */
  async results(eventId: string) {
    const event = await this.findEvent(eventId);
    this.requireBasketball(event);
    const setup = this.requireSetup(event);
    const ctx = await this.context(event);
    const games = await this.matchModel
      .find({ eventId: event._id, gameStatus: 'final' })
      .sort({ matchNumber: -1 })
      .lean();
    return {
      count: games.length,
      games: games.map((g) => this.gameView(g as MatchLike, setup, ctx)),
    };
  }

  /** `GET games/:n` — one game in full. */
  async game(eventId: string, matchNumber: number) {
    const event = await this.findEvent(eventId);
    this.requireBasketball(event);
    const setup = this.requireSetup(event);
    const match = await this.findGame(event, matchNumber);
    return this.gameView(match.toObject(), setup, await this.context(event));
  }

  /**
   * `POST games/:n/plays` — +1 / +2 / +3 or a foul. In a first-to-N game the
   * basket that wins it ends the game and starts the next one.
   */
  async addPlay(
    eventId: string,
    userId: string,
    matchNumber: number,
    dto: BasketballPlayDto,
  ) {
    const { event, setup, match } = await this.forScoring(
      eventId,
      userId,
      matchNumber,
    );
    if (dto.type === 'score' && ![1, 2, 3].includes(dto.points ?? 0)) {
      throw new BadRequestException('points must be 1, 2 or 3');
    }

    let playerName: string | null = null;
    if (dto.playerId) {
      const team = dto.side === 'A' ? match.teamA : match.teamB;
      const ctx = await this.context(event);
      const player = ctx.playersOf(team).find((p) => p.id === dto.playerId);
      if (!player) {
        throw new BadRequestException(`That player is not on ${team}`);
      }
      playerName = player.name;
    }

    const play = {
      _id: new Types.ObjectId(),
      side: dto.side,
      type: dto.type,
      points: dto.type === 'score' ? dto.points! : 0,
      period: match.period ?? 1,
      playerId: dto.playerId ?? null,
      playerName,
      by: new Types.ObjectId(userId),
      at: new Date(),
    };
    const pushed = await this.matchModel.updateOne(
      { _id: match._id, gameStatus: 'live' },
      { $push: { plays: play } },
    );
    if (pushed.modifiedCount !== 1) {
      throw new ConflictException('This game has already ended');
    }

    const fresh = await this.matchModel.findById(match._id).lean();
    const t = tally(fresh!.plays ?? [], fresh!.period ?? 1);
    let ended = false;
    if (
      dto.type === 'score' &&
      reachedTarget(
        setup as Pick<ResolvedSetup, 'endMode' | 'target' | 'winBy'>,
        t.scoreA,
        t.scoreB,
      )
    ) {
      ended = await this.finishGame(event, fresh as MatchLike, 'target');
    }
    return {
      ended,
      play: { ...play, by: userId },
      ...(await this.live(eventId)),
    };
  }

  /**
   * `POST games/:n/undo` — "Undo last".
   *  · live game with plays: removes the last play
   *  · live game with no plays yet (just created): reopens the game before it
   *  · final game: reopens it, if the game it created has no plays yet
   * Reopening restores the waiting line and win streak, and — when the game
   * ended on its winning basket — also takes that basket back.
   */
  async undo(eventId: string, userId: string, matchNumber: number) {
    const event = await this.findEvent(eventId);
    this.requireBasketball(event);
    this.requireSetup(event);
    await this.assertScorer(eventId, userId);
    this.assertScoringStage(event);
    const match = await this.findGame(event, matchNumber);

    if (match.gameStatus === 'live' && (match.plays ?? []).length) {
      const last = match.plays![match.plays!.length - 1];
      const pulled = await this.matchModel.updateOne(
        { _id: match._id, gameStatus: 'live', 'plays._id': last._id },
        { $pull: { plays: { _id: last._id } } },
      );
      if (pulled.modifiedCount !== 1) {
        throw new ConflictException('The game changed — refresh and retry');
      }
      return { undone: 'play', ...(await this.live(eventId)) };
    }

    const toReopen =
      match.gameStatus === 'final'
        ? match
        : await this.matchModel
            .findOne({
              eventId: event._id,
              gameStatus: 'final',
              matchNumber: { $lt: matchNumber },
            })
            .sort({ matchNumber: -1 });
    if (!toReopen) throw new BadRequestException('Nothing to undo');
    await this.reopen(event, toReopen);
    return { undone: 'game_end', ...(await this.live(eventId)) };
  }

  /**
   * `POST games/:n/end` — "End game". Required for timed games, allowed in
   * first-to-N too (e.g. the court time ran out). A tied game cannot end.
   */
  async endGame(eventId: string, userId: string, matchNumber: number) {
    const { event, match } = await this.forScoring(
      eventId,
      userId,
      matchNumber,
    );
    await this.finishGame(event, match.toObject(), 'manual');
    return { ended: true, ...(await this.live(eventId)) };
  }

  /** `POST games/:n/next-period` — next quarter / half (team fouls reset). */
  async nextPeriod(eventId: string, userId: string, matchNumber: number) {
    const { event, setup, match } = await this.forScoring(
      eventId,
      userId,
      matchNumber,
    );
    const period = match.period ?? 1;
    if (setup.endMode === 'points') {
      throw new BadRequestException('A first-to-N game has no periods');
    }
    if (period >= setup.periods) {
      throw new BadRequestException(
        `Already in the last period — end the game instead`,
      );
    }
    await this.matchModel.updateOne(
      { _id: match._id, gameStatus: 'live', period },
      { $set: { period: period + 1 } },
    );
    return this.game(String(event._id), matchNumber);
  }

  /** `GET standings` — wins, point difference, best win streak. */
  async standings(eventId: string) {
    const event = await this.findEvent(eventId);
    this.requireBasketball(event);
    const [games, teams] = await Promise.all([
      this.matchModel.find({ eventId: event._id }).lean(),
      this.teamModel
        .find({ eventId: event._id })
        .sort({ _id: 1 })
        .select('name')
        .lean(),
    ]);
    const setup = event.basketballSetup;
    return {
      streak: setup?.streakTeam
        ? { team: setup.streakTeam, wins: setup.streakWins }
        : null,
      standings: basketballStandings(
        games,
        teams.map((t) => t.name),
      ),
    };
  }

  // =========================================================== progression

  /**
   * Ends a live game and creates the next one. Returns true when this call
   * ended it (false if another request got there first).
   */
  private async finishGame(
    event: EventDocument,
    match: MatchLike,
    reason: 'target' | 'manual',
  ): Promise<boolean> {
    const { scoreA, scoreB } = tally(match.plays ?? [], match.period ?? 1);
    if (scoreA === scoreB) {
      throw new BadRequestException(
        `The game is tied ${scoreA}-${scoreB} — play on until someone leads`,
      );
    }
    const winner = scoreA > scoreB ? match.teamA : match.teamB;
    const loser = scoreA > scoreB ? match.teamB : match.teamA;

    // Only one request can move the game from live to final.
    const closed = await this.matchModel.updateOne(
      { _id: match._id, gameStatus: 'live', 'plays.0': { $exists: true } },
      {
        $set: {
          gameStatus: 'final',
          scoreA,
          scoreB,
          winner,
          endReason: reason,
          playedAt: new Date(),
        },
      },
    );
    if (closed.modifiedCount !== 1) {
      if (reason === 'target') return false;
      throw new ConflictException(
        'This game has already ended, or has no plays yet',
      );
    }

    // Compare-and-set on stateVersion so the waiting line is never consumed
    // twice by concurrent requests.
    for (let attempt = 0; attempt < 5; attempt++) {
      const fresh = await this.eventModel
        .findById(event._id)
        .select('basketballSetup')
        .lean();
      const state = fresh?.basketballSetup;
      if (!state) return true;
      const before: RotationState = {
        queue: state.queue ?? [],
        streakTeam: state.streakTeam ?? null,
        streakWins: state.streakWins ?? 0,
      };
      const next = nextGame(
        state.nextGame as NextGameMode,
        state.maxWins ?? null,
        before,
        winner,
        loser,
      );
      const won = await this.eventModel.updateOne(
        { _id: event._id, 'basketballSetup.stateVersion': state.stateVersion },
        {
          $set: {
            'basketballSetup.queue': next.state.queue,
            'basketballSetup.streakTeam': next.state.streakTeam,
            'basketballSetup.streakWins': next.state.streakWins,
          },
          $inc: { 'basketballSetup.stateVersion': 1 },
        },
      );
      if (won.modifiedCount === 1) {
        await this.matchModel.updateOne(
          { _id: match._id },
          { $set: { stateBefore: before } },
        );
        await this.appendGame(event._id, state, next.teamA, next.teamB);
        return true;
      }
    }
    throw new ConflictException('Scores are being entered too fast — retry');
  }

  /** Reopens a final game: takes back the game it created and its rotation. */
  private async reopen(event: EventDocument, match: EventMatchDocument) {
    const later = await this.matchModel
      .find({ eventId: event._id, matchNumber: { $gt: match.matchNumber } })
      .lean();
    if (
      later.length > 1 ||
      later.some((m) => m.gameStatus !== 'live' || (m.plays ?? []).length)
    ) {
      throw new BadRequestException(
        'Only the last finished game can be reopened, before the next game has any plays',
      );
    }
    if (later.length) {
      const removed = await this.matchModel.deleteOne({
        _id: later[0]._id,
        gameStatus: 'live',
        plays: { $size: 0 },
      });
      if (removed.deletedCount !== 1) {
        throw new ConflictException('The next game has started — refresh');
      }
    }

    if (match.stateBefore) {
      await this.eventModel.updateOne(
        { _id: event._id },
        {
          $set: {
            'basketballSetup.queue': match.stateBefore.queue ?? [],
            'basketballSetup.streakTeam': match.stateBefore.streakTeam ?? null,
            'basketballSetup.streakWins': match.stateBefore.streakWins ?? 0,
          },
          $inc: { 'basketballSetup.stateVersion': 1 },
        },
      );
    }
    await this.matchModel.updateOne(
      { _id: match._id },
      {
        $set: {
          gameStatus: 'live',
          scoreA: null,
          scoreB: null,
          playedAt: null,
        },
        $unset: { winner: 1, endReason: 1, stateBefore: 1 },
        // The basket that won it is taken back with the result.
        ...(match.endReason === 'target' ? { $pop: { plays: 1 } } : {}),
      },
    );
  }

  /** Inserts after the highest matchNumber, retrying on a concurrent clash. */
  private async appendGame(
    eventId: Types.ObjectId,
    setup: Setup,
    teamA: string,
    teamB: string,
  ) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const last = await this.matchModel
        .findOne({ eventId })
        .sort({ matchNumber: -1 })
        .select('matchNumber round')
        .lean();
      const number = (last?.matchNumber ?? 0) + 1;
      try {
        await this.matchModel.create(
          this.gameRow(eventId, setup, teamA, teamB, number),
        );
        return;
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
      }
    }
    throw new ConflictException('Could not number the next game — retry');
  }

  private gameRow(
    eventId: Types.ObjectId,
    setup: Setup,
    teamA: string,
    teamB: string,
    matchNumber: number,
  ) {
    return {
      eventId,
      matchNumber,
      teamA,
      teamB,
      round: matchNumber,
      court: 1,
      scoreA: null,
      scoreB: null,
      playedAt: null,
      duration: setup.gameMinutes,
      gameStatus: 'live' as const,
      period: 1,
      plays: [],
    };
  }

  private async resetRotation(eventId: Types.ObjectId) {
    await this.eventModel.updateOne(
      { _id: eventId, basketballSetup: { $type: 'object' } },
      {
        $set: {
          'basketballSetup.queue': [],
          'basketballSetup.streakTeam': null,
          'basketballSetup.streakWins': 0,
        },
        $inc: { 'basketballSetup.stateVersion': 1 },
      },
    );
  }

  // ================================================================ views

  /** One game as the Live / Results screens draw it. */
  private gameView(match: MatchLike, setup: Setup, ctx: ViewContext) {
    const period = match.period ?? 1;
    const plays = match.plays ?? [];
    const t = tally(plays, period);
    const live = match.gameStatus === 'live';
    const scoreA = live ? t.scoreA : (match.scoreA ?? t.scoreA);
    const scoreB = live ? t.scoreB : (match.scoreB ?? t.scoreB);

    const side = (
      name: string,
      score: number,
      fouls: number,
      oppFouls: number,
    ) => {
      const onStreak =
        live && setup.streakTeam === name && setup.streakWins > 0;
      const opponentOnStreak =
        live &&
        !!setup.streakTeam &&
        setup.streakTeam !== name &&
        [match.teamA, match.teamB].includes(setup.streakTeam);
      return {
        name,
        letter: letterOf(name),
        score,
        fouls,
        foulLimit: TEAM_FOUL_LIMIT,
        // The OTHER team shoots free throws once this side is at the limit.
        inBonus: oppFouls >= TEAM_FOUL_LIMIT,
        winsInRow: onStreak ? setup.streakWins : 0,
        label: onStreak
          ? `${setup.streakWins} win${setup.streakWins === 1 ? '' : 's'} in a row`
          : opponentOnStreak
            ? 'Challenger'
            : null,
        players: ctx.playersOf(name).map(publicPlayer),
      };
    };

    // Running score after each basket, newest first for the "Plays" list.
    let a = 0;
    let b = 0;
    const log = plays.map((p: Play) => {
      if (p.type === 'score') {
        if (p.side === 'A') a += p.points;
        else b += p.points;
      }
      return {
        _id: p._id,
        side: p.side,
        team: p.side === 'A' ? match.teamA : match.teamB,
        type: p.type,
        points: p.points,
        period: p.period,
        playerId: p.playerId,
        playerName: p.playerName,
        scoreA: a,
        scoreB: b,
        at: p.at,
      };
    });

    return {
      _id: match._id,
      matchNumber: match.matchNumber,
      gameNumber: match.round ?? match.matchNumber,
      court: COURT_NAME,
      status: match.gameStatus ?? 'live',
      format: setup.format,
      endMode: setup.endMode,
      target: setup.target,
      winBy: setup.winBy,
      period,
      periods: setup.periods,
      periodMinutes: setup.periodMinutes,
      rulesLabel: rulesLabel(setup),
      teamA: side(match.teamA, scoreA, t.foulsA, t.foulsB),
      teamB: side(match.teamB, scoreB, t.foulsB, t.foulsA),
      winner: match.winner ?? null,
      endReason: match.endReason ?? null,
      playedAt: match.playedAt ?? null,
      plays: log.reverse(),
    };
  }

  /** Team → players lookup for a view, built once per request. */
  private async context(event: EventDocument): Promise<ViewContext> {
    const [teams, participants] = await Promise.all([
      this.teamModel.find({ eventId: event._id }).lean(),
      this.participants(String(event._id)),
    ]);
    const byId = new Map(participants.map((p) => [p.id, p]));
    const byTeam = new Map(teams.map((t) => [t.name, this.membersOf(t, byId)]));
    return { playersOf: (name) => byTeam.get(name) ?? [] };
  }

  private membersOf(
    team: { players?: Types.ObjectId[]; guests?: Types.ObjectId[] },
    byId: Map<string, Participant>,
  ): Participant[] {
    return [
      ...(team.players ?? []).map((id) => byId.get(String(id))),
      ...(team.guests ?? []).map((id) => byId.get(String(id))),
    ].filter((p): p is Participant => !!p);
  }

  /** The footer numbers for a setup and player count. */
  private estimate(setup: ReturnType<typeof resolveSetup>, players: number) {
    const plan = teamPlan(players, setup.playersPerSide);
    return {
      ...setup,
      players,
      teams: plan.teams,
      teamSizes: plan.sizes,
      extraPlayers: plan.teams >= 2 ? plan.extraPlayers : 0,
      canStart: plan.teams >= 2,
      summary:
        plan.teams >= 2
          ? `${plan.teams} teams of ${setup.playersPerSide}`
          : `Need ${setup.playersPerSide * 2} players for ${setup.format}`,
      subsNote:
        plan.teams >= 2 && plan.extraPlayers > 0
          ? `${plan.extraPlayers} extra player${plan.extraPlayers === 1 ? '' : 's'} join the first teams as subs`
          : null,
    };
  }

  // ============================================================== helpers

  private async forScoring(
    eventId: string,
    userId: string,
    matchNumber: number,
  ) {
    const event = await this.findEvent(eventId);
    this.requireBasketball(event);
    const setup = this.requireSetup(event);
    await this.assertScorer(eventId, userId);
    this.assertScoringStage(event);
    const match = await this.findGame(event, matchNumber);
    if (match.gameStatus !== 'live') {
      throw new BadRequestException(
        `Game ${matchNumber} has ended — use undo to reopen it`,
      );
    }
    return { event, setup, match };
  }

  private assertScorer(eventId: string, userId: string) {
    return this.eventsService.assertOrganizer(eventId, userId, SCORER_ROLES);
  }

  private assertScoringStage(event: EventDocument) {
    if (!canEnterScore(event.status)) {
      throw new BadRequestException(
        `Scores can only be entered once play starts (event is '${event.status}')`,
      );
    }
  }

  private async findGame(event: EventDocument, matchNumber: number) {
    const match = await this.matchModel.findOne({
      eventId: event._id,
      matchNumber,
    });
    if (!match || !match.gameStatus) {
      throw new NotFoundException(`No game numbered ${matchNumber}`);
    }
    return match;
  }

  private async findEvent(eventId: string) {
    if (!Types.ObjectId.isValid(eventId)) {
      throw new NotFoundException('Event not found');
    }
    const event = await this.eventModel.findById(eventId);
    if (!event) throw new NotFoundException('Event not found');
    return event;
  }

  private requireBasketball(event: EventDocument) {
    if (event.type === 'challenge') {
      throw new BadRequestException(
        'Challenge events use the regular team flow',
      );
    }
    if (!isBasketball(event.sportType)) {
      throw new BadRequestException(
        `'${event.sportType}' is not basketball — use the regular teams/matches endpoints`,
      );
    }
  }

  private requireSetup(event: EventDocument): Setup {
    if (!event.basketballSetup) {
      throw new BadRequestException(
        'Set up the games first (PUT /events/:id/basketball/setup)',
      );
    }
    return event.basketballSetup;
  }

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

  private resolve(input: SetupInput) {
    try {
      return resolveSetup(input);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
  }

  private participants(eventId: string) {
    return loadParticipants(
      this.playerModel,
      this.userModel,
      this.ratingsService,
      eventId,
    );
  }
}

interface ViewContext {
  playersOf(team: string): Participant[];
}

function publicPlayer({ id, kind, name, rating }: Participant) {
  return { id, kind, name, rating };
}

/** "Team A" → "A". */
function letterOf(name: string): string {
  return name.replace(/^Team\s+/i, '');
}

/** "First to 21 · win by 2" / "4 × 10 min". */
function rulesLabel(setup: Setup): string {
  if (setup.endMode === 'points') {
    return (
      `First to ${setup.target}` +
      (setup.winBy > 1 ? ` · win by ${setup.winBy}` : '')
    );
  }
  return `${setup.periods} × ${setup.periodMinutes} min`;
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
