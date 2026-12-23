// src/prepaid/schemas/prepaid-idempotency-key.schema.ts
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { IDEMPOTENCY_TTL_SECONDS } from '../prepaid.constants';

export type PrepaidIdempotencyKeyDocument =
  HydratedDocument<PrepaidIdempotencyKey>;

/**
 * A remembered `Idempotency-Key` for a balance-changing call (approve,
 * reject, manual entry, deduct).
 *
 * The row is inserted BEFORE the work runs; the unique index makes that
 * insert the claim. A repeat with the same key gets the stored response
 * back (or 409 while the first call is still running) instead of running
 * twice. `scope` names the action and its target, so a key reused for a
 * different action is refused rather than answered with the wrong result.
 *
 * Expires after 24 hours.
 */
@Schema({
  collection: 'prepaid_idempotency_keys',
  timestamps: { createdAt: true, updatedAt: false },
})
export class PrepaidIdempotencyKey {
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  userId: Types.ObjectId;

  @Prop({ required: true })
  key: string;

  @Prop({ required: true })
  scope: string;

  /** The JSON response, once the call finished. Null while it runs. */
  @Prop({ type: MongooseSchema.Types.Mixed, default: null })
  response: unknown;

  createdAt?: Date;
}

export const PrepaidIdempotencyKeySchema = SchemaFactory.createForClass(
  PrepaidIdempotencyKey,
);
PrepaidIdempotencyKeySchema.index({ userId: 1, key: 1 }, { unique: true });
PrepaidIdempotencyKeySchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: IDEMPOTENCY_TTL_SECONDS },
);
