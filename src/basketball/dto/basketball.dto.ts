// src/basketball/dto/basketball.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { END_MODES, FORMATS, NEXT_GAME_MODES } from '../basketball.rules';

const formatValues = FORMATS.map((f) => f.value);
const endModeValues = END_MODES.map((m) => m.value);
const nextGameValues = NEXT_GAME_MODES.map((m) => m.value);

/**
 * Body for `PUT /events/:id/basketball/setup` — the "Set up games" sheet.
 * Every field is optional; missing ones take the default (5v5, first to 21,
 * winner stays with max 3 wins).
 */
export class BasketballSetupDto {
  @ApiPropertyOptional({ enum: formatValues, example: '5v5' })
  @IsOptional()
  @IsIn(formatValues)
  format?: string;

  @ApiPropertyOptional({
    enum: endModeValues,
    example: 'points',
    description:
      'points = first to N (win by 2); quarters = 4×10; halves = 2×12',
  })
  @IsOptional()
  @IsIn(endModeValues)
  endMode?: string;

  @ApiPropertyOptional({
    example: 21,
    description: 'First to N — only for endMode points (11 / 15 / 21)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  target?: number;

  @ApiPropertyOptional({
    example: 10,
    description: 'Minutes per quarter/half — only for timed modes',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  periodMinutes?: number;

  @ApiPropertyOptional({ enum: nextGameValues, example: 'winner_stays' })
  @IsOptional()
  @IsIn(nextGameValues)
  nextGame?: string;

  @ApiPropertyOptional({
    example: 3,
    nullable: true,
    description: 'Winner stays: most wins in a row (null = no limit)',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  maxWins?: number | null;
}

/** Query for `GET /events/:id/basketball/preview` — same fields. */
export class BasketballPreviewQueryDto extends BasketballSetupDto {}

/** Body for `POST /events/:id/basketball/teams` — build / "Shuffle". */
export class CreateBasketballTeamsDto {
  @ApiPropertyOptional({ enum: ['balanced', 'random'], default: 'balanced' })
  @IsOptional()
  @IsIn(['balanced', 'random'])
  mode?: 'balanced' | 'random';
}

/** Body for `POST /events/:id/basketball/teams/swap`. */
export class SwapBasketballPlayersDto {
  @ApiProperty({ description: "User id, or a guest's roster-row id" })
  @IsMongoId()
  playerA: string;

  @ApiProperty({ description: "User id, or a guest's roster-row id" })
  @IsMongoId()
  playerB: string;
}

/** Body for `POST /events/:id/basketball/games/:n/plays` — +1/+2/+3 or foul. */
export class BasketballPlayDto {
  @ApiProperty({ enum: ['A', 'B'], description: 'Side of THIS game' })
  @IsIn(['A', 'B'])
  side: 'A' | 'B';

  @ApiProperty({ enum: ['score', 'foul'] })
  @IsIn(['score', 'foul'])
  type: 'score' | 'foul';

  @ApiPropertyOptional({ enum: [1, 2, 3], description: 'Required for score' })
  @ValidateIf((o) => o.type === 'score')
  @Type(() => Number)
  @IsIn([1, 2, 3])
  points?: number;

  @ApiPropertyOptional({
    description: 'Who scored / fouled: user id or guest roster-row id',
  })
  @IsOptional()
  @IsString()
  @IsMongoId()
  playerId?: string;
}
