import { ApiProperty } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsNumber,
  IsBoolean,
  IsArray,
  Matches,
  MinLength,
  MaxLength,
  ValidateNested,
  ArrayMaxSize,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { NormalizeSportValue } from '../../common/decorators/normalize-sport-value.decorator';
import { JerseyColorDto } from './jersey-color.dto';

export class UpdateGroupDto {
  @ApiProperty({ example: 'Bangkok FC Updated', minLength: 2, required: false })
  @IsOptional()
  @IsString()
  @MinLength(2)
  name?: string;

  @ApiProperty({ example: 'Updated description', required: false })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({ example: 30, required: false })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  maxPlayers?: number;

  @ApiProperty({
    example: 'football',
    required: false,
    description:
      'One of the values from GET /configuration `sportTypes` — checked against that ' +
      'collection in the service, not a hardcoded list here. Changing it ' +
      "propagates to every event under the group: a grouped event's " +
      "sportType is always its group's.",
  })
  @IsOptional()
  @IsString()
  @NormalizeSportValue()
  sportType?: string;

  @ApiProperty({ example: 'bangkok-fc', required: false })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9_.-]+$/, {
    message: 'handle must be lowercase alphanumeric, dot, dash or underscore',
  })
  handle?: string;

  @ApiProperty({ example: false, required: false })
  @IsOptional()
  @IsBoolean()
  isPrivate?: boolean;

  @ApiProperty({
    example: false,
    required: false,
    description:
      'When true, any approved member can read the individual expense ' +
      'entries (GET /events/:eventId/expenses). Default false: members see ' +
      'only per-category totals in GET /events/:eventId/finance.',
  })
  @IsOptional()
  @IsBoolean()
  showExpenseDetailsToMembers?: boolean;

  @ApiProperty({
    example:
      'Be on time — arrive 15-30 minutes before kick-off\nNo alcohol before the match',
    required: false,
    description:
      'Free-form rules text. Newlines are preserved verbatim — render with ' +
      'white-space: pre-line or split on \\n.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  rules?: string;

  @ApiProperty({ example: 'thailand', required: false })
  @IsOptional()
  @IsString()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  country?: string;

  @ApiProperty({ example: 'bangkok', required: false })
  @IsOptional()
  @IsString()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  city?: string;

  @ApiProperty({
    required: false,
    type: [JerseyColorDto],
    example: [
      { top: 'white', pant: 'white' },
      { top: 'red', pant: 'black' },
    ],
    description:
      "The team's kits (max 5) — one entry per jersey set, e.g. home and away.",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => JerseyColorDto)
  jerseyColors?: JerseyColorDto[];
}
