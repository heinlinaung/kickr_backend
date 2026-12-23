import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export const PERMISSION_REVIEW_ACTIONS = ['APPROVE', 'REJECT'] as const;
export type PermissionReviewAction = (typeof PERMISSION_REVIEW_ACTIONS)[number];

export class RequestTournamentPermissionDto {
  @ApiProperty({
    required: false,
    maxLength: 500,
    example: 'We run a monthly 8-team cup for our league.',
    description: 'Why the group wants to run tournaments, for the reviewer.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  message?: string;
}

export class ReviewTournamentPermissionDto {
  @ApiProperty({
    required: false,
    maxLength: 500,
    example: 'Approved for the 2027 season.',
    description: 'A note shown to the group with the decision.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class DecideTournamentPermissionDto extends ReviewTournamentPermissionDto {
  @ApiProperty({
    enum: PERMISSION_REVIEW_ACTIONS,
    example: 'APPROVE',
    description:
      'APPROVE turns tournaments on for the group; REJECT declines the request.',
  })
  @IsIn(PERMISSION_REVIEW_ACTIONS)
  action: PermissionReviewAction;
}
