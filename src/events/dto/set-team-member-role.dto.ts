import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { TEAM_MEMBER_ROLES } from '../schemas/team.schema';
import type { TeamMemberRole } from '../schemas/team.schema';

/** Body for `PATCH /events/:id/teams/:teamId/members/:userId/role`. */
export class SetTeamMemberRoleDto {
  @ApiProperty({
    enum: TEAM_MEMBER_ROLES,
    example: 'captain',
    description:
      'The role this player holds in this team. Which special role is ' +
      "allowed depends on the event's sport: `captain` for football (and " +
      'every non-court sport), `referee` for badminton, tennis and other ' +
      'court sports. Setting `player` clears it — it is the default, so it ' +
      'is stored as absence.',
  })
  @IsEnum(TEAM_MEMBER_ROLES)
  role: TeamMemberRole;
}
