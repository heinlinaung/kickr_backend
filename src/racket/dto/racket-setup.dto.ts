// src/racket/dto/racket-setup.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ROTATION_MODES } from '../racket.rules';
import type { RotationMode } from '../racket.rules';

/** One court's referee on the setup sheet. */
export class CourtRefereeDto {
  @ApiProperty({ example: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  court: number;

  @ApiProperty({
    example: '507f191e810c19729de860ea',
    description: 'A registered player who joined this event',
  })
  @IsMongoId()
  userId: string;
}

/**
 * Body for `PUT /events/:id/racket/setup` — the "Setup matches" sheet.
 *
 * Only the shape is checked here. Whether `format`, `raceTo` and `bestOf` are
 * allowed depends on the event's sport, so RacketService checks those against
 * `racket.rules.ts`.
 */
export class RacketSetupDto {
  @ApiProperty({ example: 'doubles', description: 'singles / doubles / …' })
  @IsString()
  format: string;

  @ApiProperty({ example: 3, minimum: 1, maximum: 5 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  courtCount: number;

  @ApiProperty({ enum: ROTATION_MODES, example: 'round_robin' })
  @IsIn(ROTATION_MODES as unknown as string[])
  rotationMode: RotationMode;

  @ApiPropertyOptional({
    example: 21,
    description: "Race to. Defaults to the sport's default.",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  raceTo?: number;

  @ApiPropertyOptional({
    example: 1,
    description: "1 game / best of 3 … Defaults to the sport's default.",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  bestOf?: number;

  @ApiPropertyOptional({
    example: true,
    description:
      'Each court may have a referee who scores its matches. Omit to keep ' +
      'the saved value (default false). Turning it off clears courtReferees.',
  })
  @IsOptional()
  @IsBoolean()
  useReferees?: boolean;

  @ApiPropertyOptional({
    type: [CourtRefereeDto],
    description:
      'Full court → referee list (replaces the saved one). At most one per ' +
      'court, courts 1..courtCount, each a joined registered player. Omit ' +
      'to keep the saved list (entries for removed courts are dropped).',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CourtRefereeDto)
  courtReferees?: CourtRefereeDto[];
}

/** Body for `PATCH /events/:id/racket/courts/:court/referee`. */
export class ChangeCourtRefereeDto {
  @ApiProperty({
    nullable: true,
    example: '507f191e810c19729de860ea',
    description: 'The new referee, or null to leave the court without one',
  })
  @ValidateIf((_, value) => value !== null)
  @IsMongoId()
  userId: string | null;
}

/** Query for `GET /events/:id/racket/preview` — same fields, all optional. */
export class RacketPreviewQueryDto {
  @ApiPropertyOptional({ example: 'doubles' })
  @IsOptional()
  @IsString()
  format?: string;

  @ApiPropertyOptional({ example: 3 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  courtCount?: number;

  @ApiPropertyOptional({ enum: ROTATION_MODES })
  @IsOptional()
  @IsIn(ROTATION_MODES as unknown as string[])
  rotationMode?: RotationMode;

  @ApiPropertyOptional({ example: 21 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  raceTo?: number;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  bestOf?: number;
}
