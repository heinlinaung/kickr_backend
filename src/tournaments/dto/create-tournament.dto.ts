import { ApiProperty } from '@nestjs/swagger';
import {
  IsString,
  IsMongoId,
  IsOptional,
  IsEnum,
  IsNumber,
  IsDateString,
  MinLength,
  IsInt,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';
import { IntersectionType } from '@nestjs/swagger';
import { FormatSettingsDto } from './set-format.dto';
import {
  TOURNAMENT_FORMATS,
  MIN_TOTAL_DAYS,
  MAX_TOTAL_DAYS,
  MIN_REGISTER_CLOSE_DAYS,
  MAX_REGISTER_CLOSE_DAYS,
} from '../tournament.constants';

class CreateTournamentFields {
  @ApiProperty({ example: 'Summer Cup 2026', minLength: 2 })
  @IsString()
  @MinLength(2)
  title: string;

  @ApiProperty({
    example: '665f1a2b3c4d5e6f7a8b9c0d',
    description:
      'The group running the tournament. Its tournament permission must be approved by a superadmin.',
  })
  @IsMongoId()
  groupId: string;

  @ApiProperty({
    enum: TOURNAMENT_FORMATS,
    required: false,
    default: 'KNOCKOUT',
    description:
      'Settings not sent here start at their defaults; change them later with ' +
      'PUT /tournaments/{id}/format',
  })
  @IsOptional()
  @IsEnum(TOURNAMENT_FORMATS)
  format?: (typeof TOURNAMENT_FORMATS)[number];

  @ApiProperty({
    enum: ['knockout', 'league'],
    required: false,
    deprecated: true,
    description: 'Use `format`',
  })
  @IsOptional()
  @IsEnum(['knockout', 'league'])
  type?: string;

  @ApiProperty({ example: 8 })
  @Type(() => Number)
  @IsNumber()
  maxTeams: number;

  @ApiProperty({ example: '2026-07-15T09:00:00.000Z', required: false })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiProperty({
    example: '2026-07-22T18:00:00.000Z',
    required: false,
    description:
      'When the tournament ends. Must be after `startDate` (or after now when no `startDate`). ' +
      'After it the tournament leaves the active listing and appears in history. ' +
      'Send either `endDate` or `totalDays`, not both.',
  })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiProperty({
    example: 7,
    required: false,
    minimum: MIN_TOTAL_DAYS,
    maximum: MAX_TOTAL_DAYS,
    description:
      'How many days the tournament runs, counted from `startDate` (or from creation when no ' +
      '`startDate`). Sets `endDate`; after it the tournament leaves the active listing and ' +
      'appears in history. Send either `totalDays` or `endDate`, not both; omit both for a ' +
      'tournament that never expires by date.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_TOTAL_DAYS)
  @Max(MAX_TOTAL_DAYS)
  totalDays?: number;

  @ApiProperty({
    example: 3,
    required: false,
    minimum: MIN_REGISTER_CLOSE_DAYS,
    maximum: MAX_REGISTER_CLOSE_DAYS,
    description:
      'How many days registration stays open, counted from creation. Sets ' +
      '`registrationCloseAt`; after it no team can register (direct, QR / link or ' +
      'invitation). Must not end after `startDate` or `endDate`. Omit to keep registration ' +
      'open until the organizer closes it.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_REGISTER_CLOSE_DAYS)
  @Max(MAX_REGISTER_CLOSE_DAYS)
  registerCloseDuration?: number;
}

/**
 * Create, optionally with the format settings PUT /tournaments/{id}/format
 * takes (`league`, `qualification`, `knockout`, `venues`), checked against
 * `maxTeams`.
 */
export class CreateTournamentDto extends IntersectionType(
  CreateTournamentFields,
  FormatSettingsDto,
) {}
