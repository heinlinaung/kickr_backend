// src/groups/public-groups.controller.ts
import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { GroupsService } from './groups.service';

/**
 * The PUBLIC group read (2026-10-14): group detail needs no account and no
 * membership — a shared link must open for anyone, private groups included.
 * Auth is OPTIONAL rather than absent so a signed-in caller still gets
 * their flags (`userRole`, `memberStatus`, `isCashier`).
 *
 * Its own controller because GroupsController is class-guarded; registered
 * AFTER it in the module so `search` and the other static routes keep
 * matching before this `:id`.
 */
@ApiTags('Groups')
@ApiBearerAuth()
@Controller('groups')
@UseGuards(OptionalJwtAuthGuard)
export class PublicGroupsController {
  constructor(private readonly groupsService: GroupsService) {}

  @Get(':id')
  @ApiOperation({
    summary: 'Group detail (public)',
    description:
      'PUBLIC — no token required, and the full document is returned ' +
      'whether the group is private or not. With a valid token the response ' +
      "also carries the caller's `userRole`, `memberStatus` and `isCashier`;" +
      ' anonymous callers get null/false for those.\n\n' +
      "`hasTournament` / `tournamentCount` count the group's active " +
      'tournaments (any status but `COMPLETED` or `CANCELLED`), so the ' +
      'client can show a Tournaments entry without another call. List them ' +
      'with `GET /tournaments/group/{groupId}`.\n\n' +
      '`tournamentEnabled` is true once a superadmin has approved the ' +
      "group's tournament permission request. `canCreateTournament` adds " +
      'the caller: true only when the group is enabled AND the caller is an ' +
      'approved owner/admin. Use it to show the "Create tournament" button.',
  })
  @ApiResponse({
    status: 200,
    description: 'Group document plus caller flags and tournament summary',
    schema: {
      example: {
        data: {
          _id: '665f1c2e8b3a4d0012a3b4c5',
          name: 'Sunday Ballers',
          fund: null,
          hasTournament: true,
          tournamentCount: 2,
          tournamentEnabled: true,
          canCreateTournament: true,
          userRole: 'admin',
          memberStatus: 'approved',
          isCashier: false,
        },
      },
    },
  })
  @ApiResponse({ status: 404, description: 'No such group' })
  findOne(@Param('id') id: string, @CurrentUser() user: any) {
    return this.groupsService.findById(id, user?._id?.toString());
  }
}
