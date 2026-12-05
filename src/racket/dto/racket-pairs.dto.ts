// src/racket/dto/racket-pairs.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsMongoId, IsOptional } from 'class-validator';

/** Body for `POST /events/:id/racket/pairs` — "Create N pairs" / "Shuffle". */
export class CreateRacketPairsDto {
  @ApiPropertyOptional({
    enum: ['balanced', 'random'],
    default: 'balanced',
    description:
      'balanced: strongest with weakest, by average player rating. ' +
      'random: plain shuffle.',
  })
  @IsOptional()
  @IsIn(['balanced', 'random'])
  mode?: 'balanced' | 'random';
}

/**
 * Body for `POST /events/:id/racket/pairs/swap` — "tap a player, then
 * another". Each id is a user id, or a guest's roster-row id.
 */
export class SwapRacketPlayersDto {
  @ApiProperty({ example: '6ab413fd5281714ce47f72c0' })
  @IsMongoId()
  playerA: string;

  @ApiProperty({ example: '6ab413fd5281714ce47f72c1' })
  @IsMongoId()
  playerB: string;
}
