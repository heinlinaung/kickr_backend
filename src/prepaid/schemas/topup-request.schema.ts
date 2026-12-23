// src/prepaid/schemas/topup-request.schema.ts
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  TOPUP_METHODS,
  TOPUP_REJECT_REASONS,
  TOPUP_STATUSES,
} from '../prepaid.constants';

export type TopupRequestDocument = HydratedDocument<TopupRequest>;

/**
 * A member's claim "I paid X to the owner/cashier — please credit my
 * prepaid balance". Nothing changes until an approver approves it.
 *
 * pending → approved | rejected | cancelled. Every transition is a
 * conditional update on `status: 'pending'`, so two approvers tapping at
 * once can never both succeed: the second gets REQUEST_NOT_PENDING.
 *
 * `approverId` is who the member chose to send it to (and who gets the
 * push), but ANY current approver of the group may handle it.
 */
@Schema({
  collection: 'topup_requests',
  timestamps: { createdAt: true, updatedAt: true },
})
export class TopupRequest {
  @Prop({ required: true, type: Types.ObjectId, ref: 'Group' })
  groupId: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  userId: Types.ObjectId;

  /** Satang, whole baht only (a multiple of 100). */
  @Prop({ required: true, min: 1 })
  amount: number;

  @Prop({ required: true, enum: TOPUP_METHODS })
  method: string;

  /** Required for bank_transfer, null for cash. */
  @Prop({ type: String, default: null })
  screenshotUrl: string | null;

  /** ImageKit file id when the screenshot was uploaded through this API. */
  @Prop({ type: String, default: null })
  screenshotFileId: string | null;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  approverId: Types.ObjectId;

  @Prop({ required: true, enum: TOPUP_STATUSES, default: 'pending' })
  status: string;

  @Prop({ type: String, enum: [...TOPUP_REJECT_REASONS, null], default: null })
  rejectReason: string | null;

  @Prop({ type: String, default: null })
  rejectNote: string | null;

  /** Who approved/rejected it — or the member, when they cancelled. */
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  handledBy: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  handledAt: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const TopupRequestSchema = SchemaFactory.createForClass(TopupRequest);
// Approver inbox: one group, by status, newest first.
TopupRequestSchema.index({ groupId: 1, status: 1, createdAt: -1, _id: -1 });
// A member's own requests in a group.
TopupRequestSchema.index({ groupId: 1, userId: 1, status: 1, createdAt: -1 });
