// src/tournaments/schemas/tournament-permission-request.schema.ts
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export const PERMISSION_REQUEST_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'REVOKED',
] as const;
export type PermissionRequestStatus =
  (typeof PERMISSION_REQUEST_STATUSES)[number];

export type TournamentPermissionRequestDocument =
  HydratedDocument<TournamentPermissionRequest>;

/**
 * A group's request to run tournaments. A group owner or admin files it; a
 * superadmin approves or rejects it. The live switch is
 * `Group.tournamentEnabled`; these rows are the history behind it.
 *
 * APPROVED → REVOKED when a superadmin later turns the permission off.
 */
@Schema({ timestamps: true })
export class TournamentPermissionRequest {
  @Prop({ required: true, type: Types.ObjectId, ref: 'Group' })
  groupId: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  requestedBy: Types.ObjectId;

  /** Why the group wants tournaments, for the superadmin reviewing it. */
  @Prop({ type: String, trim: true, default: '' })
  message: string;

  @Prop({
    type: String,
    enum: PERMISSION_REQUEST_STATUSES,
    default: 'PENDING',
  })
  status: PermissionRequestStatus;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  reviewedBy: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  reviewedAt: Date | null;

  /** The superadmin's note on approval, rejection or revocation. */
  @Prop({ type: String, trim: true, default: '' })
  reviewNote: string;

  createdAt: Date;
}

export const TournamentPermissionRequestSchema = SchemaFactory.createForClass(
  TournamentPermissionRequest,
);

// One open request per group; two admins pressing "request" at once get a 409.
TournamentPermissionRequestSchema.index(
  { groupId: 1 },
  { unique: true, partialFilterExpression: { status: 'PENDING' } },
);
// Group screen: the group's latest request.
TournamentPermissionRequestSchema.index({ groupId: 1, createdAt: -1 });
// Superadmin queue: by status, oldest pending first / newest otherwise.
TournamentPermissionRequestSchema.index({ status: 1, createdAt: -1 });
