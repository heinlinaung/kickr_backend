import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  GroupMember,
  GroupMemberDocument,
} from '../groups/schemas/group-member.schema';
import { Group, GroupDocument } from '../groups/schemas/group.schema';
import { tournamentError } from './tournaments.errors';

/** The fields an access check reads off a tournament. */
export interface TournamentOwnership {
  createdBy: Types.ObjectId | string;
  groupId?: Types.ObjectId | string | null;
}

/**
 * Who may create and manage tournaments.
 *
 * Tournaments belong to groups, and a group runs them only once a superadmin
 * has approved its request (`Group.tournamentEnabled`). While it is on, every
 * approved owner/admin of the group is an organizer of all the group's
 * tournaments, not just the one who created it; when a superadmin revokes it,
 * nobody can change them.
 *
 * Tournaments created before groups were required (no `groupId`) stay with
 * their creator.
 */
@Injectable()
export class TournamentAccessService {
  constructor(
    @InjectModel(Group.name) private groupModel: Model<GroupDocument>,
    @InjectModel(GroupMember.name)
    private memberModel: Model<GroupMemberDocument>,
  ) {}

  async isGroupAdmin(
    groupId: Types.ObjectId | string,
    userId: string,
  ): Promise<boolean> {
    if (!Types.ObjectId.isValid(String(groupId))) return false;
    const row = await this.memberModel.exists({
      groupId: new Types.ObjectId(String(groupId)),
      userId: new Types.ObjectId(userId),
      status: 'approved',
      role: { $in: ['owner', 'admin'] },
    });
    return !!row;
  }

  /** The group, or `404 GROUP_NOT_FOUND`. */
  async loadGroup(groupId: string) {
    const group = Types.ObjectId.isValid(groupId)
      ? await this.groupModel.findById(groupId).lean()
      : null;
    if (!group) throw tournamentError('GROUP_NOT_FOUND', 'Group not found');
    return group;
  }

  /** `403 NOT_GROUP_ADMIN` unless the caller is an approved owner/admin. */
  async assertGroupAdmin(groupId: string, userId: string, action: string) {
    const group = await this.loadGroup(groupId);
    if (!(await this.isGroupAdmin(group._id, userId))) {
      throw tournamentError(
        'NOT_GROUP_ADMIN',
        `Only the group owner or an admin can ${action}`,
      );
    }
    return group;
  }

  /** Creating a tournament for `groupId`: group admin + approved permission. */
  async assertCanCreate(groupId: string, userId: string) {
    const group = await this.assertGroupAdmin(
      groupId,
      userId,
      'create tournaments',
    );
    if (!group.tournamentEnabled) {
      throw tournamentError(
        'TOURNAMENT_PERMISSION_REQUIRED',
        'This group is not allowed to run tournaments yet. Ask for permission first.',
        { groupId: String(group._id) },
      );
    }
    return group;
  }

  /**
   * Every organizer-only action: format, draw, results, status, invitations.
   *
   * - Group tournament: caller is an approved owner/admin of the group AND the
   *   group's permission is on.
   * - Legacy tournament without a group: caller is its creator.
   */
  async assertCanManage(t: TournamentOwnership, userId: string) {
    if (!t.groupId) {
      if (String(t.createdBy) !== userId) throw this.notOrganizer();
      return;
    }
    if (!(await this.isGroupAdmin(t.groupId, userId))) {
      throw this.notOrganizer();
    }
    const group = await this.groupModel
      .findById(t.groupId)
      .select('tournamentEnabled')
      .lean();
    if (!group?.tournamentEnabled) {
      throw tournamentError(
        'TOURNAMENT_PERMISSION_REQUIRED',
        "This group's tournament permission has been revoked",
        { groupId: String(t.groupId) },
      );
    }
  }

  private notOrganizer() {
    return tournamentError(
      'NOT_ORGANIZER',
      'Only an owner or admin of the tournament’s group can do this',
    );
  }
}
