// src/prepaid/schemas/prepaid-wallet.schema.ts
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type PrepaidWalletDocument = HydratedDocument<PrepaidWallet>;

/**
 * One member's prepaid balance in one group — a CACHE of its ledger, never
 * edited by hand. It moves only by `$inc` in the same transaction that
 * inserts a `prepaid_ledger` row, so `balance` always equals the sum of that
 * wallet's ledger amounts.
 *
 * `balance` is integer SATANG (1/100 THB), like every prepaid amount.
 *
 * Created on the first approved top-up (or the first `PATCH …/prepaid/me`).
 * Kept when the member leaves the group: it is then "frozen" — no new
 * top-ups or event fees — until an approver zeroes it with a refund entry.
 * A wallet never moves between groups.
 */
@Schema({
  collection: 'prepaid_wallets',
  timestamps: { createdAt: true, updatedAt: true },
})
export class PrepaidWallet {
  @Prop({ required: true, type: Types.ObjectId, ref: 'Group' })
  groupId: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  userId: Types.ObjectId;

  /** Satang. Never below 0: every debit is conditional on `balance >= amount`. */
  @Prop({ default: 0, min: 0 })
  balance: number;

  /** When false, `…/events/:eventId/deduct` skips this member. */
  @Prop({ default: true })
  useForEvents: boolean;

  createdAt?: Date;
  updatedAt?: Date;
}

export const PrepaidWalletSchema = SchemaFactory.createForClass(PrepaidWallet);
PrepaidWalletSchema.index({ groupId: 1, userId: 1 }, { unique: true });
// GET …/wallets: lowest balance first.
PrepaidWalletSchema.index({ groupId: 1, balance: 1 });
