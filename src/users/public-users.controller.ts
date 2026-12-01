// src/users/public-users.controller.ts
import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UsersService } from './users.service';

/**
 * The PUBLIC user profile reads: like event and group detail, a shared
 * profile link opens without an account — but only when the user's
 * `privacy.profileVisibility` is `'public'`. Auth is OPTIONAL: a signed-in
 * caller keeps the existing rules (`'members'` visible, own private
 * profile visible on the summary).
 *
 * Its own controller because UsersController is class-guarded; registered
 * AFTER it in the module so static routes keep priority.
 */
@ApiTags('Users')
@ApiBearerAuth()
@Controller('users')
@UseGuards(OptionalJwtAuthGuard)
export class PublicUsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get(':id/summary')
  @ApiOperation({
    summary: 'Profile summary counts: events, reviews, groups (public)',
    description:
      'Token OPTIONAL. eventCount = events the user joined; reviewCount = ' +
      'ratings received as a player; groupCount = groups the user is an ' +
      'approved member of. Without a token only profiles with ' +
      "profileVisibility 'public' are returned. 404 for a missing, deleted " +
      'or hidden account (your own private profile still works with a token).',
  })
  @ApiResponse({ status: 404, description: 'User not found or private' })
  getSummary(@CurrentUser() user: any, @Param('id') id: string) {
    return this.usersService.getSummary(id, user?._id?.toString());
  }

  @Get(':id/profile')
  @ApiOperation({
    summary: 'Public user profile (public)',
    description:
      'Token OPTIONAL. Without a token only profiles with profileVisibility ' +
      "'public' are returned; a signed-in caller can also see 'members' " +
      "profiles. 'private' is always a 404.",
  })
  @ApiResponse({ status: 404, description: 'User not found or private' })
  getPublicProfile(@CurrentUser() user: any, @Param('id') id: string) {
    return this.usersService.getPublicProfile(id, user?._id?.toString());
  }
}
