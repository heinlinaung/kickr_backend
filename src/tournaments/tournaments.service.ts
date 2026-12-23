import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { randomInt } from 'crypto';
import { Model, Types } from 'mongoose';
import { Tournament, TournamentDocument } from './schemas/tournament.schema';
import {
  TournamentTeam,
  TournamentTeamDocument,
} from './schemas/tournament-team.schema';
import {
  TournamentMatch,
  TournamentMatchDocument,
} from './schemas/tournament-match.schema';
import {
  GroupMember,
  GroupMemberDocument,
} from '../groups/schemas/group-member.schema';
import { Group, GroupDocument } from '../groups/schemas/group.schema';
import { CreateTournamentDto } from './dto/create-tournament.dto';
import { RegisterTeamDto } from './dto/register-team.dto';
import { TournamentPhasesService } from './tournament-phases.service';
import { TournamentAccessService } from './tournament-access.service';
import {
  TOURNAMENT_STATUSES,
  TournamentFormat,
  activeTournamentFilter,
  computeEndDate,
  computeRegistrationCloseAt,
  historyTournamentFilter,
  isRegistrationOpen,
  registrationDeadlineFilter,
  venueTypeForSport,
} from './tournament.constants';
import {
  normalizeSettings,
  playDaysOutsideTournament,
  validateSettings,
} from './tournament-engine';
import type { TournamentStatus } from './tournament.constants';
import { JoinTournamentByCodeDto } from './dto/join-by-code.dto';
import { tournamentError } from './tournaments.errors';
import { tournamentDeepLink } from '../common/deep-links';

/** No 0/O, 1/I/L: the code is also read off a poster and typed in. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

@Injectable()
export class TournamentsService {
  constructor(
    @InjectModel(Tournament.name)
    private tournamentModel: Model<TournamentDocument>,
    @InjectModel(TournamentTeam.name)
    private teamModel: Model<TournamentTeamDocument>,
    @InjectModel(TournamentMatch.name)
    private matchModel: Model<TournamentMatchDocument>,
    @InjectModel(GroupMember.name)
    private memberModel: Model<GroupMemberDocument>,
    @InjectModel(Group.name)
    private groupModel: Model<GroupDocument>,
    private phasesService: TournamentPhasesService,
    private config: ConfigService,
    private access: TournamentAccessService,
  ) {}

  async create(
    userId: string,
    dto: CreateTournamentDto,
  ): Promise<TournamentDocument> {
    // Group owner/admin, and the group's tournament permission is approved.
    const group = await this.access.assertCanCreate(dto.groupId, userId);
    const {
      format,
      type,
      league,
      qualification,
      knockout,
      venues,
      bestOf,
      ...rest
    } = dto;
    const sportType = (group as { sportType?: string } | null)?.sportType;
    // `type` is the pre-format field; LEAGUE / KNOCKOUT map one to one.
    const chosen =
      format ?? ((type?.toUpperCase() ?? 'KNOCKOUT') as TournamentFormat);
    const now = new Date();
    const startDate = dto.startDate ? new Date(dto.startDate) : undefined;
    if (dto.endDate && dto.totalDays) {
      throw tournamentError(
        'INVALID_REQUEST',
        'Send either endDate or totalDays, not both',
      );
    }
    // An explicit end date, or days counted from the start date (or now).
    const endDate = dto.endDate
      ? new Date(dto.endDate)
      : dto.totalDays
        ? computeEndDate(startDate ?? now, dto.totalDays)
        : null;
    if (dto.endDate && endDate! <= (startDate ?? now)) {
      throw tournamentError(
        'INVALID_REQUEST',
        startDate
          ? 'End date must be after the start date'
          : 'End date must be in the future',
      );
    }
    // Registration opens on creation, so its days count from now.
    const registrationCloseAt = dto.registerCloseDuration
      ? computeRegistrationCloseAt(now, dto.registerCloseDuration)
      : null;
    if (registrationCloseAt && startDate && registrationCloseAt > startDate) {
      throw tournamentError(
        'INVALID_REQUEST',
        'Registration must close on or before the start date',
      );
    }
    if (registrationCloseAt && endDate && registrationCloseAt > endDate) {
      throw tournamentError(
        'INVALID_REQUEST',
        'Registration must close on or before the tournament ends',
      );
    }
    // Format settings sent with create are checked against the planned field.
    const settings = normalizeSettings(
      chosen,
      { league, qualification, knockout, venues, bestOf },
      dto.maxTeams,
      sportType,
    );
    const invalid =
      validateSettings(chosen, settings, dto.maxTeams) ??
      playDaysOutsideTournament(
        { startDate: startDate ?? now, endDate },
        settings.league?.playDays,
      );
    if (invalid) throw tournamentError('INVALID_FORMAT_SETTINGS', invalid);
    const tournament = await this.tournamentModel.create({
      ...rest,
      sportType: sportType ?? null,
      venueType: venueTypeForSport(sportType),
      startDate,
      endDate,
      registrationCloseAt,
      groupId: new Types.ObjectId(dto.groupId),
      createdBy: new Types.ObjectId(userId),
    });
    await this.phasesService.initFormat(tournament, chosen, settings);
    return tournament;
  }

  async findById(tournamentId: string) {
    const tournament = await this.tournamentModel.findById(tournamentId).lean();
    if (!tournament) throw new NotFoundException('Tournament not found');
    const teams = await this.teamModel
      .find({ tournamentId: new Types.ObjectId(tournamentId) })
      .lean();
    const matches = await this.matchModel
      .find({ tournamentId: new Types.ObjectId(tournamentId) })
      .lean();
    return { tournament, teams, matches };
  }

  /**
   * A group's running tournaments, newest first, for the group detail
   * screen. Finished (COMPLETED / CANCELLED) and expired (past `endDate`)
   * ones are left out; they are in `listGroupHistory`.
   */
  async listByGroup(groupId: string, userId: string, status?: string) {
    return this.listGroupTournaments(
      groupId,
      userId,
      activeTournamentFilter(),
      status,
      { createdAt: -1 },
    );
  }

  /**
   * A group's past tournaments: COMPLETED, CANCELLED or past their
   * `endDate`. Most recently ended first.
   */
  async listGroupHistory(groupId: string, userId: string, status?: string) {
    return this.listGroupTournaments(
      groupId,
      userId,
      historyTournamentFilter(),
      status,
      { endDate: -1, updatedAt: -1 },
    );
  }

  /**
   * The home screen's tournaments for one user: running tournaments they
   * organize, play in (captain or player of a team not withdrawn or rejected),
   * or that belong to a group they are an approved member of. Newest first.
   *
   * Each row carries `createdByMe` and `myTeam` (`{ _id, name, isCaptain }`
   * or null) so the client can label it without another request.
   */
  async listForHome(userId: string, status?: string, limit = 20) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user id');
    }
    const uid = new Types.ObjectId(userId);
    const take = Math.min(Math.max(Math.trunc(limit) || 20, 1), 50);

    const filter: Record<string, unknown> = {};
    if (status !== undefined) {
      if (!TOURNAMENT_STATUSES.includes(status as TournamentStatus)) {
        throw new BadRequestException(`Unknown status '${status}'`);
      }
      filter.status = status;
    }

    const [myTeams, memberships] = await Promise.all([
      this.teamModel
        .find({
          $or: [{ captainId: uid }, { players: uid }],
          status: { $nin: ['WITHDRAWN', 'REJECTED'] },
        })
        .select('_id tournamentId name captainId')
        .lean(),
      this.memberModel
        .find({ userId: uid, status: 'approved' })
        .select('groupId')
        .lean(),
    ]);

    const teamByTournament = new Map<string, (typeof myTeams)[number]>();
    for (const t of myTeams) {
      const key = t.tournamentId.toString();
      // Prefer the team the user captains when they appear in more than one.
      if (!teamByTournament.has(key) || t.captainId?.equals(uid)) {
        teamByTournament.set(key, t);
      }
    }

    const reach: Record<string, unknown>[] = [{ createdBy: uid }];
    if (myTeams.length) {
      reach.push({ _id: { $in: myTeams.map((t) => t.tournamentId) } });
    }
    if (memberships.length) {
      reach.push({ groupId: { $in: memberships.map((m) => m.groupId) } });
    }

    const tournaments = await this.tournamentModel
      .find({ $and: [filter, activeTournamentFilter(), { $or: reach }] })
      .sort({ createdAt: -1 })
      .limit(take)
      .lean();

    return tournaments.map((t) => {
      const team = teamByTournament.get(t._id.toString());
      return {
        ...t,
        createdByMe: t.createdBy?.toString() === userId,
        myTeam: team
          ? {
              _id: team._id,
              name: team.name,
              isCaptain: !!team.captainId?.equals(uid),
            }
          : null,
      };
    });
  }

  /**
   * Same gate as the group's events: a private group's tournaments are only
   * visible to approved members (403 otherwise, so the client can show a
   * join prompt instead of an empty list).
   */
  private async listGroupTournaments(
    groupId: string,
    userId: string,
    scope: Record<string, unknown>,
    status: string | undefined,
    sort: Record<string, 1 | -1>,
  ) {
    if (!Types.ObjectId.isValid(groupId)) {
      throw new BadRequestException('Invalid group id');
    }

    const group = await this.groupModel
      .findById(groupId)
      .select('_id isPrivate')
      .lean();
    if (!group) throw new NotFoundException('Group not found');

    if (group.isPrivate) {
      const member = await this.memberModel.exists({
        groupId: new Types.ObjectId(groupId),
        userId: new Types.ObjectId(userId),
        status: 'approved',
      });
      if (!member) {
        throw new ForbiddenException(
          'This group is private — join it to see its tournaments',
        );
      }
    }

    const filter: Record<string, unknown> = {
      groupId: new Types.ObjectId(groupId),
    };
    if (status !== undefined) {
      if (!TOURNAMENT_STATUSES.includes(status as TournamentStatus)) {
        throw new BadRequestException(`Unknown status '${status}'`);
      }
      filter.status = status;
    }

    // `scope` may carry its own `status` / `$or`; AND it in so neither
    // overwrites the caller's status filter.
    return this.tournamentModel
      .find({ $and: [filter, scope] })
      .sort(sort)
      .lean();
  }

  async registerTeam(
    tournamentId: string,
    userId: string,
    dto: RegisterTeamDto,
  ) {
    // Atomic: only increment while registration is open (status and
    // deadline) and currentTeams < maxTeams
    const updated = await this.tournamentModel.findOneAndUpdate(
      {
        _id: tournamentId,
        status: 'REGISTRATION_OPEN',
        ...registrationDeadlineFilter(),
        $expr: { $lt: ['$currentTeams', '$maxTeams'] },
      },
      { $inc: { currentTeams: 1 } },
      { new: false }, // return old doc to check
    );
    if (!updated) {
      const t = await this.tournamentModel.findById(tournamentId).lean();
      if (!t) throw new NotFoundException('Tournament not found');
      throw new BadRequestException(
        !isRegistrationOpen(t)
          ? 'Tournament is not accepting registrations'
          : 'Tournament is full',
      );
    }

    // Check for duplicate captainId (same user can't register twice)
    const duplicateTeam = await this.teamModel.findOne({
      tournamentId: new Types.ObjectId(tournamentId),
      captainId: dto.captainId
        ? new Types.ObjectId(dto.captainId)
        : new Types.ObjectId(userId),
    });
    if (duplicateTeam) {
      // Roll back the slot increment
      await this.tournamentModel.findByIdAndUpdate(tournamentId, {
        $inc: { currentTeams: -1 },
      });
      throw new ConflictException(
        'You have already registered a team in this tournament',
      );
    }

    const team = await this.teamModel.create({
      tournamentId: new Types.ObjectId(tournamentId),
      name: dto.name,
      players: dto.players.map((id) => new Types.ObjectId(id)),
      captainId: dto.captainId
        ? new Types.ObjectId(dto.captainId)
        : new Types.ObjectId(userId),
      clubId: dto.clubId ? new Types.ObjectId(dto.clubId) : null,
    });

    return team;
  }

  /**
   * The tournament's QR / share link. Any authenticated user may fetch it:
   * the code only leads to `POST /tournaments/:id/teams`, which is already
   * open to everyone, so it is not a secret. The code is minted once and then
   * reused, so a shared or printed QR keeps working.
   */
  async getQr(tournamentId: string): Promise<{
    inviteCode: string;
    inviteLink: string;
    deepLink: string;
    tournamentId: string;
  }> {
    const t = Types.ObjectId.isValid(tournamentId)
      ? await this.tournamentModel
          .findById(tournamentId)
          .select('inviteCode')
          .lean()
      : null;
    if (!t) {
      throw tournamentError('TOURNAMENT_NOT_FOUND', 'Tournament not found');
    }
    const code = t.inviteCode ?? (await this.mintInviteCode(t._id));

    const base = this.config.get<string>('APP_BASE_URL') ?? '';
    return {
      inviteCode: code,
      // What the QR encodes: https works from any camera, app or not, and
      // GET /t/:code hops into the app from there.
      inviteLink: `${base}/t/${code}`,
      deepLink: tournamentDeepLink(tournamentId),
      tournamentId,
    };
  }

  /**
   * The tournament a QR / share code points at, with the card fields a
   * stranger may see (`GET /t/:code` is public), or `null` for an unknown code.
   */
  async resolveInviteCode(code: string) {
    const normalized = normalizeCode(code);
    if (!normalized) return null;
    const t = await this.tournamentModel
      .findOne({ inviteCode: normalized })
      .select(
        'title format status startDate registrationCloseAt maxTeams currentTeams groupId',
      )
      .lean();
    if (!t) return null;
    const host = t.groupId
      ? await this.groupModel.findById(t.groupId).select('name logo').lean()
      : null;
    return {
      _id: t._id,
      title: t.title,
      format: t.format,
      status: t.status,
      startDate: t.startDate ?? null,
      registrationCloseAt: t.registrationCloseAt ?? null,
      maxTeams: t.maxTeams,
      currentTeams: t.currentTeams,
      registrationOpen: isRegistrationOpen(t) && t.currentTeams < t.maxTeams,
      hostGroup: host
        ? { _id: host._id, name: host.name, logo: host.logo ?? null }
        : null,
    };
  }

  /**
   * `POST /tournaments/join-by-code`: registers the caller's team in the
   * tournament behind a scanned QR or opened link, exactly like
   * `POST /tournaments/:id/teams`.
   */
  async joinByCode(userId: string, dto: JoinTournamentByCodeDto) {
    const { code, ...team } = dto;
    const normalized = normalizeCode(code);
    const t = normalized
      ? await this.tournamentModel
          .findOne({ inviteCode: normalized })
          .select('_id')
          .lean()
      : null;
    if (!t) {
      throw tournamentError(
        'INVALID_INVITE_CODE',
        'This tournament link is not valid',
      );
    }
    return this.registerTeam(t._id.toString(), userId, team);
  }

  /**
   * Sets a fresh code unless one is already there (a concurrent first fetch
   * may have won; its code is the one kept). Retries on the rare collision
   * with another tournament's code.
   */
  private async mintInviteCode(id: Types.ObjectId): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = Array.from(
        { length: CODE_LENGTH },
        () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
      ).join('');
      try {
        const updated = await this.tournamentModel.findOneAndUpdate(
          { _id: id, inviteCode: { $exists: false } },
          { $set: { inviteCode: code } },
          { new: true, projection: { inviteCode: 1 } },
        );
        if (updated?.inviteCode) return updated.inviteCode;
        const current = await this.tournamentModel
          .findById(id)
          .select('inviteCode')
          .lean();
        if (current?.inviteCode) return current.inviteCode;
        throw tournamentError('TOURNAMENT_NOT_FOUND', 'Tournament not found');
      } catch (err) {
        if ((err as { code?: number })?.code !== 11000) throw err;
      }
    }
    throw new Error('Could not mint a unique tournament invite code');
  }
}

/** Codes are stored upper-case; people type them however. */
function normalizeCode(code: string | undefined): string | null {
  const c = (code ?? '').trim().toUpperCase();
  return /^[A-Z0-9]{4,32}$/.test(c) ? c : null;
}
