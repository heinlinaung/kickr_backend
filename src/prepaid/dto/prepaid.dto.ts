// src/prepaid/dto/prepaid.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';
import {
  MANUAL_ENTRY_TYPES,
  TOPUP_METHODS,
  TOPUP_REJECT_REASONS,
  TOPUP_STATUSES,
} from '../prepaid.constants';

/**
 * Body for `POST /groups/:groupId/prepaid/topup-requests`.
 *
 * Multipart (to attach the screenshot as `file`) or JSON (with
 * `screenshotUrl`). `amount` is checked in the service so a bad one fails
 * with INVALID_AMOUNT rather than a generic validation error.
 */
export class CreateTopupRequestDto {
  @ApiProperty({
    example: '500',
    description: 'Whole baht, e.g. "500" or "500.00" (min/max per config)',
  })
  @Allow()
  amount: unknown;

  @ApiProperty({ enum: TOPUP_METHODS, example: 'bank_transfer' })
  @IsIn(TOPUP_METHODS)
  method: string;

  @ApiProperty({ description: 'The owner or cashier to send the request to' })
  @IsMongoId()
  approverId: string;

  @ApiPropertyOptional({
    description:
      'An already-uploaded screenshot. Use either this or a `file` part.',
  })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(2048)
  screenshotUrl?: string;
}

/** Body for `POST …/topup-requests/:id/reject`. */
export class RejectTopupRequestDto {
  @ApiProperty({ enum: TOPUP_REJECT_REASONS, example: 'wrong_amount' })
  @IsIn(TOPUP_REJECT_REASONS)
  reason: string;

  @ApiPropertyOptional({ example: 'Transfer shows ฿300, request is ฿500' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** Body for `PATCH /groups/:groupId/prepaid/me`. */
export class UpdateMyWalletDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  useForEvents: boolean;
}

/** Body for `POST …/wallets/:userId/entries`. */
export class CreateManualEntryDto {
  @ApiProperty({ enum: MANUAL_ENTRY_TYPES, example: 'refund' })
  @IsIn(MANUAL_ENTRY_TYPES)
  type: string;

  @ApiProperty({
    example: '-260.00',
    description:
      'Signed baht string. top_up must be positive; refund/adjust may be ' +
      'negative (money given back) or positive (e.g. a fee returned).',
  })
  @Allow()
  amount: unknown;

  @ApiPropertyOptional({ enum: TOPUP_METHODS, description: 'For top_up' })
  @IsOptional()
  @IsIn(TOPUP_METHODS)
  method?: string;

  @ApiPropertyOptional({
    description: 'Link to an event, e.g. a refund for a cancelled event',
  })
  @IsOptional()
  @IsMongoId()
  eventId?: string;

  @ApiProperty({ example: 'Paid cash at the pitch' })
  @IsString()
  @MaxLength(500)
  note: string;
}

/** Body for `POST …/events/:eventId/deduct`. */
export class DeductEventFeesDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsMongoId({ each: true })
  userIds: string[];
}

/** Query for paged lists (ledger, requests). */
export class PageQuery {
  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  limit?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cursor?: string;
}

/** Query for `GET …/topup-requests` (approvers). */
export class ListTopupRequestsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: TOPUP_STATUSES, example: 'pending' })
  @IsOptional()
  @Transform(({ value }) => (value === '' ? undefined : value))
  @IsIn(TOPUP_STATUSES)
  status?: string;
}
