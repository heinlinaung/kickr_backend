import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

/**
 * Body of PATCH /events/:id/players-duration — a narrow shortcut for the two
 * fields organizers change most often. Both are optional, but at least one
 * must be sent (checked in the service).
 *
 * Same bounds as UpdateEventDto so the two routes can never disagree.
 */
export class UpdatePlayersDurationDto {
  @ApiProperty({
    example: 22,
    required: false,
    minimum: 1,
    description:
      'New player cap. Cannot be lower than the number of players already ' +
      'joined. Raising it promotes players from the waitlist.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxPlayers?: number;

  @ApiProperty({
    example: 90,
    required: false,
    minimum: 60,
    maximum: 1440,
    description:
      'Total event length in MINUTES (60-1440). Existing fixtures are NOT ' +
      're-derived — regenerate matches to pick up the new duration.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(60)
  @Max(1440)
  duration?: number;
}
