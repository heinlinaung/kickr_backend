import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { SuperadminGuard } from '../common/guards/superadmin.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { TournamentPermissionsService } from './tournament-permissions.service';
import {
  DecideTournamentPermissionDto,
  RequestTournamentPermissionDto,
  ReviewTournamentPermissionDto,
} from './dto/tournament-permission.dto';

@ApiTags('Tournaments')
@ApiBearerAuth()
@Controller()
@UseGuards(JwtAuthGuard)
export class TournamentPermissionsController {
  constructor(private readonly permissions: TournamentPermissionsService) {}

  // --- Group side -------------------------------------------------------------

  @Post('groups/:groupId/tournament-permission')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Ask a superadmin to let the group run tournaments',
    description:
      'A group needs a superadmin’s approval before it can create tournaments. An approved owner or ' +
      'admin of the group files the request; superadmins get a notification.\n\n' +
      '- **message** (optional, ≤500 chars): why the group wants tournaments.\n' +
      '- One request can wait at a time. After a rejection or revocation the group can ask again.\n\n' +
      'Returns the request (`status: PENDING`).\n\n' +
      'Errors: `404 GROUP_NOT_FOUND`; `403 NOT_GROUP_ADMIN`; `409 PERMISSION_ALREADY_GRANTED`; ' +
      '`409 PERMISSION_REQUEST_PENDING`.',
  })
  request(
    @CurrentUser() user: any,
    @Param('groupId') groupId: string,
    @Body() dto: RequestTournamentPermissionDto,
  ) {
    return this.permissions.request(user._id.toString(), groupId, dto);
  }

  @Get('groups/:groupId/tournament-permission')
  @ApiOperation({
    summary: 'Whether the group can run tournaments',
    description:
      'Returns `{ groupId, tournamentEnabled, tournamentEnabledAt, latestRequest }`. ' +
      '`latestRequest` is the newest request of any status (`PENDING`, `APPROVED`, `REJECTED`, ' +
      '`REVOKED`, with `reviewNote`), or `null` if the group never asked. Use it to show ' +
      '"Request", "Waiting for approval" or the rejection note.\n\n' +
      'Group owners and admins only. Errors: `404 GROUP_NOT_FOUND`; `403 NOT_GROUP_ADMIN`.',
  })
  getForGroup(@CurrentUser() user: any, @Param('groupId') groupId: string) {
    return this.permissions.getForGroup(user._id.toString(), groupId);
  }

  @Delete('groups/:groupId/tournament-permission')
  @UseGuards(SuperadminGuard)
  @ApiOperation({
    summary: 'Revoke a group’s tournament permission (superadmin)',
    description:
      'Turns `tournamentEnabled` off and marks the approved request `REVOKED`. The group’s ' +
      'tournaments stay readable, but nobody can create or manage them (`403 ' +
      'TOURNAMENT_PERMISSION_REQUIRED`) until a new request is approved. The group’s owners and ' +
      'admins are notified.\n\n' +
      'Errors: `403` not a superadmin; `404 GROUP_NOT_FOUND`; `409 PERMISSION_NOT_GRANTED`.',
  })
  revoke(
    @CurrentUser() user: any,
    @Param('groupId') groupId: string,
    @Body() dto: ReviewTournamentPermissionDto,
  ) {
    return this.permissions.revoke(user._id.toString(), groupId, dto);
  }

  // --- Superadmin queue -------------------------------------------------------

  @Get('tournament-permission-requests')
  @UseGuards(SuperadminGuard)
  @ApiOperation({
    summary: 'List tournament permission requests (superadmin)',
    description:
      'Newest first, with numbered pagination: `{ items, total, page, limit, totalPages }`. Each item ' +
      'has `groupId` populated (`name`, `handle`, `logo`, `ownerId`, `tournamentEnabled`), ' +
      '`requestedBy` (`name`, `username`, `profileImage`) and `reviewedBy`.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    example: 'PENDING',
    description: 'PENDING | APPROVED | REJECTED | REVOKED. All when omitted.',
  })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  list(
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.permissions.list(
      status,
      page === undefined ? undefined : Number(page),
      limit === undefined ? undefined : Number(limit),
    );
  }

  @Post('tournament-permission-requests/:id/review')
  @HttpCode(200)
  @UseGuards(SuperadminGuard)
  @ApiOperation({
    summary: 'Approve or reject a request (superadmin)',
    description:
      'Body `{ action, note? }`.\n\n' +
      '- **action** `APPROVE`: turns the group’s `tournamentEnabled` on. From then on every approved ' +
      'owner/admin of the group can create tournaments for it and manage all of its tournaments. ' +
      'The requester and the group’s owners/admins are notified.\n' +
      '- **action** `REJECT`: marks the request `REJECTED` and notifies the group. The group can ask again.\n' +
      '- **note** (optional, ≤500 chars): shown to the group with the decision.\n\n' +
      'Returns the updated request.\n\n' +
      'Errors: `400` invalid action; `403` not a superadmin; `404 PERMISSION_REQUEST_NOT_FOUND`; ' +
      '`409 PERMISSION_REQUEST_NOT_PENDING`.',
  })
  review(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: DecideTournamentPermissionDto,
  ) {
    return this.permissions.review(user._id.toString(), id, dto);
  }
}
