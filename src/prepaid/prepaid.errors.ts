// src/prepaid/prepaid.errors.ts
/**
 * Prepaid error responses: `{ code, message }`, spread into the body by
 * HttpExceptionFilter (same convention as finance.errors.ts).
 */
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

export const notGroupMember = () =>
  new ForbiddenException({
    code: 'NOT_GROUP_MEMBER',
    message: 'You are not a member of this group',
  });

export const notApprover = () =>
  new ForbiddenException({
    code: 'NOT_APPROVER',
    message: 'Only the group owner or cashier can do this',
  });

export const screenshotRequired = () =>
  new UnprocessableEntityException({
    code: 'SCREENSHOT_REQUIRED',
    message: 'A transfer screenshot is required for a bank transfer',
  });

export const invalidAmount = (message: string) =>
  new UnprocessableEntityException({ code: 'INVALID_AMOUNT', message });

export const invalidApprover = () =>
  new UnprocessableEntityException({
    code: 'INVALID_APPROVER',
    message: 'approverId must be the group owner or cashier',
  });

export const requestNotPending = (status: string) =>
  new ConflictException({
    code: 'REQUEST_NOT_PENDING',
    message: `This request is already ${status}`,
    status,
  });

export const requestNotFound = () =>
  new NotFoundException({
    code: 'TOPUP_REQUEST_NOT_FOUND',
    message: 'Top-up request not found',
  });

export const insufficientBalance = (balance: string, required: string) =>
  new ConflictException({
    code: 'INSUFFICIENT_BALANCE',
    message: 'Not enough prepaid balance',
    balance,
    required,
  });

export const walletNotFound = () =>
  new NotFoundException({
    code: 'WALLET_NOT_FOUND',
    message: 'This member has no prepaid wallet in this group',
  });

export const walletFrozen = () =>
  new ConflictException({
    code: 'WALLET_FROZEN',
    message:
      'This member has left the group: only entries that reduce the balance are allowed',
  });

export const eventNotInGroup = () =>
  new NotFoundException({
    code: 'EVENT_NOT_IN_GROUP',
    message: 'Event not found in this group',
  });

export const eventCancelled = () =>
  new ConflictException({
    code: 'EVENT_CANCELLED',
    message: 'Fees cannot be deducted for a cancelled event',
  });

export const eventHasNoFee = () =>
  new UnprocessableEntityException({
    code: 'EVENT_HAS_NO_FEE',
    message: 'This event has no fee to deduct',
  });

export const invalidScreenshot = (message: string) =>
  new UnprocessableEntityException({ code: 'INVALID_SCREENSHOT', message });

export const idempotencyKeyReused = () =>
  new UnprocessableEntityException({
    code: 'IDEMPOTENCY_KEY_REUSED',
    message: 'This Idempotency-Key was already used for a different request',
  });

export const idempotencyInProgress = () =>
  new ConflictException({
    code: 'IDEMPOTENCY_IN_PROGRESS',
    message: 'A request with this Idempotency-Key is still being processed',
  });
