import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayUnique,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  BEST_OF_OPTIONS,
  DEFAULT_BEST_OF,
  KNOCKOUT_BEST_OF_OPTIONS,
  BRACKET_SEEDINGS,
  DRAW_RESOLUTIONS,
  GROUP_DRAWS,
  MAX_PLAY_DAYS,
  MAX_VENUES,
  MIN_PLAY_DAYS,
  MIN_VENUES,
  ROUND_ROBINS,
  SEEDINGS,
  TIEBREAKERS,
  TOURNAMENT_FORMATS,
} from '../tournament.constants';

export class PointsDto {
  @ApiProperty({ example: 3 })
  @IsInt()
  @Min(0)
  win: number;

  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(0)
  draw: number;

  @ApiProperty({ example: 0 })
  @IsInt()
  @Min(0)
  loss: number;
}

export class LeagueSettingsDto {
  @ApiPropertyOptional({ example: 2, description: '1 = one combined table' })
  @IsOptional()
  @IsInt()
  @Min(1)
  groupCount?: number;

  @ApiPropertyOptional({
    example: 4,
    minimum: 3,
    maximum: 8,
    description:
      'Default: team count ÷ groups. Sent without `groupCount`, sets the number of groups ' +
      'from `maxTeams` (8 teams, 4 per group → 2 groups).',
  })
  @IsOptional()
  @IsInt()
  @Min(3)
  @Max(8)
  teamsPerGroup?: number;

  @ApiPropertyOptional({ enum: ROUND_ROBINS, default: 'SINGLE' })
  @IsOptional()
  @IsEnum(ROUND_ROBINS)
  roundRobin?: (typeof ROUND_ROBINS)[number];

  @ApiPropertyOptional({ type: PointsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PointsDto)
  points?: PointsDto;

  @ApiPropertyOptional({ enum: GROUP_DRAWS, default: 'RANDOM' })
  @IsOptional()
  @IsEnum(GROUP_DRAWS)
  groupDraw?: (typeof GROUP_DRAWS)[number];

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  separateSameClub?: boolean;

  @ApiPropertyOptional({
    enum: TIEBREAKERS,
    isArray: true,
    example: TIEBREAKERS,
  })
  @IsOptional()
  @IsIn(TIEBREAKERS, { each: true })
  @ArrayUnique()
  tiebreakers?: (typeof TIEBREAKERS)[number][];

  @ApiPropertyOptional({
    example: 3,
    default: 1,
    minimum: MIN_PLAY_DAYS,
    maximum: MAX_PLAY_DAYS,
    description:
      'How many days the league is played over. Matchdays are split across them in order ' +
      '(e.g. 7 matchdays over 3 days: 1–3, 4–5, 6–7). Each fixture gets `playDay`, and ' +
      "`kickoffAt` when the tournament has a `startDate`. Must fit in the tournament's " +
      '`startDate`–`endDate` when both are set.',
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_PLAY_DAYS)
  @Max(MAX_PLAY_DAYS)
  playDays?: number;
}

export class QualificationSettingsDto {
  @ApiPropertyOptional({ example: 2 })
  @IsOptional()
  @IsInt()
  @Min(1)
  qualifyPerGroup?: number;

  @ApiPropertyOptional({
    example: 0,
    description:
      'Extra places for the best teams just below the cut. Needs `bestThirdPlaced` ' +
      'not false. Default: 0, or the bracket fill when `bestThirdPlaced` is true.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  bestOfRest?: number;

  @ApiPropertyOptional({
    default: false,
    description:
      'The best teams ranked just below the cut also go through (the best third-placed ' +
      'teams when `qualifyPerGroup` is 2). Without `bestOfRest`, takes as many as reach the ' +
      'next bracket size, one per group at most: 2 groups × 2 → +2 (6 teams), ' +
      '3 × 2 → +2 (8), 6 × 2 → +4 (16). Needs more than one group.',
  })
  @IsOptional()
  @IsBoolean()
  bestThirdPlaced?: boolean;

  @ApiPropertyOptional({ enum: SEEDINGS, default: 'CROSS_GROUP' })
  @IsOptional()
  @IsEnum(SEEDINGS)
  seeding?: (typeof SEEDINGS)[number];
}

export class KnockoutSettingsDto {
  @ApiPropertyOptional({ enum: [1, 2], default: 1 })
  @IsOptional()
  @IsIn([1, 2])
  legs?: 1 | 2;

  @ApiPropertyOptional({ enum: DRAW_RESOLUTIONS, default: 'PENALTIES' })
  @IsOptional()
  @IsEnum(DRAW_RESOLUTIONS)
  drawResolution?: (typeof DRAW_RESOLUTIONS)[number];

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  thirdPlaceMatch?: boolean;

  @ApiPropertyOptional({
    enum: BRACKET_SEEDINGS,
    default: 'RANDOM_DRAW',
    description: 'Knockout-only tournaments',
  })
  @IsOptional()
  @IsEnum(BRACKET_SEEDINGS)
  bracketSeeding?: (typeof BRACKET_SEEDINGS)[number];

  @ApiPropertyOptional({
    enum: KNOCKOUT_BEST_OF_OPTIONS,
    example: 3,
    description:
      'Tennis, badminton and padel in LEAGUE_KNOCKOUT only (ignored otherwise): best of 1, 3 or 5 ' +
      'for knockout matches, while the top-level `bestOf` covers the league. ' +
      'Defaults to the top-level `bestOf`.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsIn([...KNOCKOUT_BEST_OF_OPTIONS])
  bestOf?: (typeof KNOCKOUT_BEST_OF_OPTIONS)[number];
}

/** Format settings shared by create and PUT /tournaments/{id}/format. */
export class FormatSettingsDto {
  @ApiPropertyOptional({ type: LeagueSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LeagueSettingsDto)
  league?: LeagueSettingsDto;

  @ApiPropertyOptional({ type: QualificationSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => QualificationSettingsDto)
  qualification?: QualificationSettingsDto;

  @ApiPropertyOptional({ type: KnockoutSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => KnockoutSettingsDto)
  knockout?: KnockoutSettingsDto;

  @ApiPropertyOptional({
    example: 3,
    default: 1,
    minimum: MIN_VENUES,
    maximum: MAX_VENUES,
    description:
      "Fields (football, futsal) or courts (tennis, badminton, padel…; from the group's " +
      'sport) played on at the same time. League matches are split into time slots of this ' +
      'many matches, never one team twice in a slot; knockout rounds likewise. Each match ' +
      'gets `venue`, `venueName` ("Field 2" / "Court 1") and `timeSlot`.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_VENUES)
  @Max(MAX_VENUES)
  venues?: number;

  @ApiPropertyOptional({
    enum: BEST_OF_OPTIONS,
    default: DEFAULT_BEST_OF,
    description:
      'Tennis, badminton and padel only (ignored for other sports): every match is best of ' +
      "1 or best of 3, and results are sets won (`homeGoals` / `awayGoals`: 1–0, 2–0, 2–1), with each set's score in `sets`. " +
      'These sports have no draws, no penalties and no two-legged knockout ties ' +
      '(`knockout.legs` must be 1). Home & away in the league (`league.roundRobin: DOUBLE`) ' +
      'stays optional. In LEAGUE_KNOCKOUT, `knockout.bestOf` can set another value for the knockout phase.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsIn([...BEST_OF_OPTIONS])
  bestOf?: number;
}

export class SetFormatDto extends FormatSettingsDto {
  @ApiProperty({ enum: TOURNAMENT_FORMATS, example: 'LEAGUE_KNOCKOUT' })
  @IsEnum(TOURNAMENT_FORMATS)
  format: (typeof TOURNAMENT_FORMATS)[number];

  @ApiPropertyOptional({
    description:
      'Required to change structure after a phase has started (only before any result in it)',
  })
  @IsOptional()
  @IsBoolean()
  confirm?: boolean;
}
