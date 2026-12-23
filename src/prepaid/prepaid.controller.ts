// src/prepaid/prepaid.controller.ts
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PrepaidService } from './prepaid.service';
import { prepaidScreenshotOptions } from './prepaid-upload.config';
import {
  CreateManualEntryDto,
  CreateTopupRequestDto,
  DeductEventFeesDto,
  ListTopupRequestsQuery,
  PageQuery,
  RejectTopupRequestDto,
  UpdateMyWalletDto,
} from './dto/prepaid.dto';

const IDEMPOTENCY_HEADER = {
  name: 'Idempotency-Key',
  required: false,
  description:
    'Optional. A repeat with the same key returns the first response ' +
    'instead of running again (kept 24 h).',
};

/**
 * Prepaid top-up (spec 2026-12-10). A member's prepaid balance in a group:
 * top-up requests, approvals, the ledger and event-fee deductions.
 *
 * Members read their own wallet and file/cancel their own requests; only
 * the group owner or cashier ("approvers") change balances. Amounts are
 * 2-place decimal strings in THB.
 */
@ApiTags('Payment & Funds')
@ApiBearerAuth()
@Controller('groups/:groupId/prepaid')
@UseGuards(JwtAuthGuard)
export class PrepaidController {
  constructor(private prepaidService: PrepaidService) {}

  // --- Member ----------------------------------------------------------------

  @Get('me')
  @ApiOperation({
    summary: 'Your prepaid balance, pending requests and history',
    description:
      'Ledger is newest first and paged with `limit` / `cursor` ' +
      '(`ledger.nextCursor`).',
  })
  @ApiResponse({ status: 403, description: 'NOT_GROUP_MEMBER' })
  getMe(
    @Param('groupId') groupId: string,
    @CurrentUser() user: any,
    @Query() query: PageQuery,
  ) {
    return this.prepaidService.getMyWallet(groupId, user._id.toString(), query);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Turn "use prepaid for events" on or off' })
  updateMe(
    @Param('groupId') groupId: string,
    @CurrentUser() user: any,
    @Body() dto: UpdateMyWalletDto,
  ) {
    return this.prepaidService.updateMyWallet(
      groupId,
      user._id.toString(),
      dto,
    );
  }

  @Get('approvers')
  @ApiOperation({
    summary: 'Who you can send a top-up to (owner and cashier)',
    description:
      "The cashier's entry carries the group's PromptPay QR and bank " +
      'details when set. Also returns the min/max top-up amount.',
  })
  getApprovers(@Param('groupId') groupId: string, @CurrentUser() user: any) {
    return this.prepaidService.getApprovers(groupId, user._id.toString());
  }

  @Post('topup-requests')
  @UseInterceptors(FileInterceptor('file', prepaidScreenshotOptions))
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({
    summary: 'Request a top-up (status pending)',
    description:
      'Multipart with the transfer screenshot as `file` (JPG/PNG/HEIC, ' +
      '5 MB), or JSON with `screenshotUrl`. A screenshot is required for ' +
      'bank_transfer and ignored for cash. Notifies the chosen approver.',
  })
  @ApiResponse({
    status: 422,
    description:
      'INVALID_AMOUNT, SCREENSHOT_REQUIRED, INVALID_APPROVER, INVALID_SCREENSHOT',
  })
  createTopupRequest(
    @Param('groupId') groupId: string,
    @CurrentUser() user: any,
    @Body() dto: CreateTopupRequestDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.prepaidService.createTopupRequest(
      groupId,
      user._id.toString(),
      dto,
      file,
    );
  }

  @Get('topup-requests')
  @ApiOperation({
    summary: 'Top-up requests in the group (owner or cashier)',
    description:
      'Newest first, filterable by `status`. Each item has the member, ' +
      'amount, method, screenshot and current balance.',
  })
  @ApiResponse({ status: 403, description: 'NOT_APPROVER' })
  listTopupRequests(
    @Param('groupId') groupId: string,
    @CurrentUser() user: any,
    @Query() query: ListTopupRequestsQuery,
  ) {
    return this.prepaidService.listTopupRequests(
      groupId,
      user._id.toString(),
      query,
    );
  }

  @Get('topup-requests/:requestId')
  @ApiOperation({ summary: 'One top-up request (its member or an approver)' })
  @ApiResponse({ status: 404, description: 'TOPUP_REQUEST_NOT_FOUND' })
  getTopupRequest(
    @Param('groupId') groupId: string,
    @Param('requestId') requestId: string,
    @CurrentUser() user: any,
  ) {
    return this.prepaidService.getTopupRequest(
      groupId,
      requestId,
      user._id.toString(),
    );
  }

  @Post('topup-requests/:requestId/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel your own request while it is pending' })
  @ApiResponse({ status: 409, description: 'REQUEST_NOT_PENDING' })
  cancelTopupRequest(
    @Param('groupId') groupId: string,
    @Param('requestId') requestId: string,
    @CurrentUser() user: any,
  ) {
    return this.prepaidService.cancelTopupRequest(
      groupId,
      requestId,
      user._id.toString(),
    );
  }

  // --- Owner / cashier -------------------------------------------------------

  @Post('topup-requests/:requestId/approve')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({
    summary: 'Approve a top-up (owner or cashier)',
    description:
      'Credits the member and appends a top_up ledger row, in one ' +
      'transaction. Any approver may handle any request.',
  })
  @ApiResponse({ status: 403, description: 'NOT_APPROVER' })
  @ApiResponse({ status: 409, description: 'REQUEST_NOT_PENDING' })
  approve(
    @Param('groupId') groupId: string,
    @Param('requestId') requestId: string,
    @CurrentUser() user: any,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.prepaidService.approveTopupRequest(
      groupId,
      requestId,
      user._id.toString(),
      idempotencyKey,
    );
  }

  @Post('topup-requests/:requestId/reject')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({ summary: 'Reject a top-up with a reason (owner or cashier)' })
  @ApiResponse({ status: 403, description: 'NOT_APPROVER' })
  @ApiResponse({ status: 409, description: 'REQUEST_NOT_PENDING' })
  reject(
    @Param('groupId') groupId: string,
    @Param('requestId') requestId: string,
    @CurrentUser() user: any,
    @Body() dto: RejectTopupRequestDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.prepaidService.rejectTopupRequest(
      groupId,
      requestId,
      user._id.toString(),
      dto,
      idempotencyKey,
    );
  }

  @Get('wallets')
  @ApiOperation({
    summary: 'All member balances, lowest first (owner or cashier)',
    description:
      'Members who left keep their wallet with `frozen: true` until it is ' +
      'zeroed with a refund entry.',
  })
  @ApiResponse({ status: 403, description: 'NOT_APPROVER' })
  listWallets(@Param('groupId') groupId: string, @CurrentUser() user: any) {
    return this.prepaidService.listWallets(groupId, user._id.toString());
  }

  @Post('wallets/:userId/entries')
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({
    summary: 'Add a manual entry (owner or cashier)',
    description:
      'top_up (money received directly, positive), refund or adjust ' +
      '(signed). Optional `eventId` links a refund to an event. A debit ' +
      'can never take the balance below 0.',
  })
  @ApiResponse({ status: 403, description: 'NOT_APPROVER' })
  @ApiResponse({
    status: 409,
    description: 'INSUFFICIENT_BALANCE, WALLET_FROZEN',
  })
  @ApiResponse({ status: 422, description: 'INVALID_AMOUNT' })
  createEntry(
    @Param('groupId') groupId: string,
    @Param('userId') targetUserId: string,
    @CurrentUser() user: any,
    @Body() dto: CreateManualEntryDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.prepaidService.createManualEntry(
      groupId,
      targetUserId,
      user._id.toString(),
      dto,
      idempotencyKey,
    );
  }

  @Post('events/:eventId/deduct')
  @HttpCode(200)
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({
    summary: "Take an event's fee from members' prepaid (owner or cashier)",
    description:
      'Per member: deducted, skipped (use_for_events off, not a member, ' +
      'already deducted for this event, or NOT_CHECKED_IN on an event with ' +
      'check-in on) or failed (INSUFFICIENT_BALANCE). ' +
      'One failure never blocks the others. A member is charged at most ' +
      'once per event.',
  })
  @ApiResponse({ status: 403, description: 'NOT_APPROVER' })
  @ApiResponse({ status: 404, description: 'EVENT_NOT_IN_GROUP' })
  @ApiResponse({ status: 409, description: 'EVENT_CANCELLED' })
  @ApiResponse({ status: 422, description: 'EVENT_HAS_NO_FEE' })
  deduct(
    @Param('groupId') groupId: string,
    @Param('eventId') eventId: string,
    @CurrentUser() user: any,
    @Body() dto: DeductEventFeesDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.prepaidService.deductEventFees(
      groupId,
      eventId,
      user._id.toString(),
      dto,
      idempotencyKey,
    );
  }
}
