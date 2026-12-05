// src/racket/dto/racket-score.dto.ts
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class RacketGameDto {
  @ApiProperty({ example: 21 })
  @IsInt()
  @Min(0)
  @Max(99)
  a: number;

  @ApiProperty({ example: 18 })
  @IsInt()
  @Min(0)
  @Max(99)
  b: number;
}

/**
 * Body for `PATCH /events/:id/racket/matches/:matchNumber` — the points of
 * each game, in order. Checked against the event's race-to / best-of / win-by
 * rules; games won become the match's scoreA/scoreB.
 */
export class RacketScoreDto {
  @ApiProperty({
    type: [RacketGameDto],
    example: [
      { a: 21, b: 18 },
      { a: 19, b: 21 },
      { a: 21, b: 15 },
    ],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => RacketGameDto)
  games: RacketGameDto[];
}
