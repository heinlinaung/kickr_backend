import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Group, GroupDocument } from '../groups/schemas/group.schema';
import {
  GroupMember,
  GroupMemberDocument,
} from '../groups/schemas/group-member.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { NotificationsService } from '../notifications/notifications.service';
import {
  PERMISSION_REQUEST_STATUSES,
  PermissionRequestStatus,
  TournamentPermissionRequest,
  TournamentPermissionRequestDocument,
} from './schemas/tournament-permission-request.schema';
import { TournamentAccessService } from './tournament-access.service';
import { tournamentError } from './tournaments.errors';
import {
  RequestTournamentPermissionDto,
  DecideTournamentPermissionDto,
  ReviewTournamentPermissionDto,
} from './dto/tournament-permission.dto';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

/**
 * Groups asking to run tournaments, and superadmins deciding.
 *
 * The switch that matters is `Group.tournamentEnabled`; TournamentAccessService
 * reads it on every create and organizer action. Request rows are the history:
 * who asked, why, and who decided.
 */
@Injectable()
export class TournamentPermissionsService {
  constructor(
    @InjectModel(TournamentPermissionRequest.name)
    private requestModel: Model<TournamentPermissionRequestDocument>,
    @InjectModel(Group.name) private groupModel: Model<GroupDocument>,
    @InjectModel(GroupMember.name)
    private memberModel: Model<GroupMemberDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private readonly access: TournamentAccessService,
    private readonly notifications: NotificationsService,
  ) {}

  /** `POST /groups/:groupId/tournament-permission`: a group owner/admin asks. */
  async request(
    userId: string,
    groupId: string,
    dto: RequestTournamentPermissionDto,
  ) {
    const group = await this.access.assertGroupAdmin(
      groupId,
      userId,
      'request tournament permission',
    );
    if (group.tournamentEnabled) {
      throw tournamentError(
        'PERMISSION_ALREADY_GRANTED',
        'This group can already run tournaments',
      );
    }
    let created: TournamentPermissionRequestDocument;
    try {
      created = await this.requestModel.create({
        groupId: group._id,
        requestedBy: new Types.ObjectId(userId),
        message: dto.message ?? '',
      });
    } catch (err) {
      // The partial unique index allows one PENDING request per group.
      if ((err as { code?: number })?.code === 11000) throw this.pending();
      throw err;
    }

    const superadmins = await this.userModel
      .find({ role: 'superadmin', deletedAt: null })
      .select('_id')
      .lean();
    void this.notifications.notifyUsers(
      superadmins.map((u) => String(u._id)),
      {
        title: 'Tournament permission request',
        body: `${group.name} is asking to run tournaments.`,
        type: 'group',
        refId: String(group._id),
      },
    );
    return created;
  }

  /**
   * `GET /groups/:groupId/tournament-permission`: whether the group can run
   * tournaments, and its latest request. Group owners/admins only.
   */
  async getForGroup(userId: string, groupId: string) {
    const group = await this.access.assertGroupAdmin(
      groupId,
      userId,
      'view tournament permission',
    );
    const latestRequest = await this.requestModel
      .findOne({ groupId: group._id })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    return {
      groupId: String(group._id),
      tournamentEnabled: !!group.tournamentEnabled,
      tournamentEnabledAt: group.tournamentEnabledAt ?? null,
      latestRequest,
    };
  }

  /** `GET /tournament-permission-requests` (superadmin). */
  async list(status?: string, page = 1, limit = DEFAULT_LIMIT) {
    const filter: Record<string, unknown> = {};
    if (status) {
      const s = status.toUpperCase() as PermissionRequestStatus;
      if (!PERMISSION_REQUEST_STATUSES.includes(s)) {
        throw tournamentError(
          'INVALID_REQUEST',
          `status must be one of ${PERMISSION_REQUEST_STATUSES.join(', ')}`,
        );
      }
      filter.status = s;
    }
    const size = Math.min(
      Math.max(Number.isFinite(limit) ? Math.trunc(limit) : DEFAULT_LIMIT, 1),
      MAX_LIMIT,
    );
    const pageNo = Number.isFinite(page) && page >= 1 ? Math.trunc(page) : 1;

    const [items, total] = await Promise.all([
      this.requestModel
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((pageNo - 1) * size)
        .limit(size)
        .populate('groupId', 'name handle logo ownerId tournamentEnabled')
        .populate('requestedBy', 'name username profileImage')
        .populate('reviewedBy', 'name username')
        .lean(),
      this.requestModel.countDocuments(filter),
    ]);
    return {
      items,
      total,
      page: pageNo,
      limit: size,
      totalPages: Math.ceil(total / size),
    };
  }

  /** `POST /tournament-permission-requests/:id/review` (superadmin). */
  review(
    adminId: string,
    requestId: string,
    dto: DecideTournamentPermissionDto,
  ) {
    const { action, note } = dto;
    return action === 'APPROVE'
      ? this.approve(adminId, requestId, { note })
      : this.reject(adminId, requestId, { note });
  }

  /** `review` with `action: APPROVE`. */
  async approve(
    adminId: string,
    requestId: string,
    dto: ReviewTournamentPermissionDto,
  ) {
    const request = await this.decide(requestId, adminId, 'APPROVED', dto);
    await this.setGroupEnabled(request.groupId, true, adminId);
    await this.notifyGroup(request, {
      title: 'Tournaments approved',
      body: dto.note
        ? `Your group can now run tournaments. ${dto.note}`
        : 'Your group can now run tournaments.',
    });
    return request;
  }

  /** `review` with `action: REJECT`. */
  async reject(
    adminId: string,
    requestId: string,
    dto: ReviewTournamentPermissionDto,
  ) {
    const request = await this.decide(requestId, adminId, 'REJECTED', dto);
    await this.notifyGroup(request, {
      title: 'Tournament request declined',
      body: dto.note
        ? `Your tournament request was declined. ${dto.note}`
        : 'Your tournament request was declined.',
    });
    return request;
  }

  /**
   * `DELETE /groups/:groupId/tournament-permission` (superadmin). Turns the
   * permission off; the group's tournaments stay readable but nobody can
   * change them until a new request is approved.
   */
  async revoke(
    adminId: string,
    groupId: string,
    dto: ReviewTournamentPermissionDto,
  ) {
    const group = await this.access.loadGroup(groupId);
    if (!group.tournamentEnabled) {
      throw tournamentError(
        'PERMISSION_NOT_GRANTED',
        'This group cannot run tournaments',
      );
    }
    await this.setGroupEnabled(group._id, false, adminId);
    const request = await this.requestModel.findOneAndUpdate(
      { groupId: group._id, status: 'APPROVED' },
      {
        $set: {
          status: 'REVOKED',
          reviewedBy: new Types.ObjectId(adminId),
          reviewedAt: new Date(),
          reviewNote: dto.note ?? '',
        },
      },
      { sort: { createdAt: -1 }, new: true },
    );
    const admins = await this.groupAdminIds(group._id);
    void this.notifications.notifyUsers(admins, {
      title: 'Tournament permission removed',
      body: dto.note
        ? `${group.name} can no longer run tournaments. ${dto.note}`
        : `${group.name} can no longer run tournaments.`,
      type: 'group',
      refId: String(group._id),
    });
    return {
      groupId: String(group._id),
      tournamentEnabled: false,
      request,
    };
  }

  // --- Internals -------------------------------------------------------------

  /** Moves a PENDING request to `status`, atomically. */
  private async decide(
    requestId: string,
    adminId: string,
    status: 'APPROVED' | 'REJECTED',
    dto: ReviewTournamentPermissionDto,
  ) {
    if (!Types.ObjectId.isValid(requestId)) throw this.notFound();
    const updated = await this.requestModel.findOneAndUpdate(
      { _id: new Types.ObjectId(requestId), status: 'PENDING' },
      {
        $set: {
          status,
          reviewedBy: new Types.ObjectId(adminId),
          reviewedAt: new Date(),
          reviewNote: dto.note ?? '',
        },
      },
      { new: true },
    );
    if (updated) return updated;
    if (await this.requestModel.exists({ _id: requestId })) {
      throw tournamentError(
        'PERMISSION_REQUEST_NOT_PENDING',
        'This request has already been decided',
      );
    }
    throw this.notFound();
  }

  private async setGroupEnabled(
    groupId: Types.ObjectId,
    enabled: boolean,
    adminId: string,
  ) {
    await this.groupModel.updateOne(
      { _id: groupId },
      {
        $set: {
          tournamentEnabled: enabled,
          tournamentEnabledAt: new Date(),
          tournamentEnabledBy: new Types.ObjectId(adminId),
        },
      },
    );
  }

  /** Tells the requester and the group's owners/admins about a decision. */
  private async notifyGroup(
    request: TournamentPermissionRequestDocument,
    msg: { title: string; body: string },
  ) {
    const admins = await this.groupAdminIds(request.groupId);
    void this.notifications.notifyUsers(
      [String(request.requestedBy), ...admins],
      { ...msg, type: 'group', refId: String(request.groupId) },
    );
  }

  private async groupAdminIds(groupId: Types.ObjectId): Promise<string[]> {
    const ids = await this.memberModel.distinct('userId', {
      groupId,
      status: 'approved',
      role: { $in: ['owner', 'admin'] },
    });
    return ids.map(String);
  }

  private pending() {
    return tournamentError(
      'PERMISSION_REQUEST_PENDING',
      'This group already has a request waiting for review',
    );
  }

  private notFound() {
    return tournamentError(
      'PERMISSION_REQUEST_NOT_FOUND',
      'Permission request not found',
    );
  }
}
