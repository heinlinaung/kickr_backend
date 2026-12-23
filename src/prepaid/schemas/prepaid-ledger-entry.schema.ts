// src/prepaid/schemas/prepaid-ledger-entry.schema.ts
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { LEDGER_TYPES, TOPUP_METHODS } from '../prepaid.constants';

export type PrepaidLedgerEntryDocument = HydratedDocument<PrepaidLedgerEntry>;

/**
 * One immutable row of a wallet's history. APPEND ONLY: nothing updates or
 * deletes these rows — a correction is a new `refund` / `adjust` row.
 *
 * `balanceAfter` is read back from the wallet's `$inc` inside the same
 * transaction, so it is exact without summing the ledger.
 *
 * Amounts are signed integer satang.
 */
@Schema({
  collection: 'prepaid_ledger',
  timestamps: { createdAt: true, updatedAt: false },
})
export class PrepaidLedgerEntry {
  @Prop({ required: true, type: Types.ObjectId, ref: 'PrepaidWallet' })
  walletId: Types.ObjectId;

  /** Denormalised from the wallet, for group-wide queries. */
  @Prop({ required: true, type: Types.ObjectId, ref: 'Group' })
  groupId: Types.ObjectId;

  /** Denormalised from the wallet: the member the money belongs to. */
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  userId: Types.ObjectId;

  @Prop({ required: true, enum: LEDGER_TYPES })
  type: string;

  /** Signed satang: + credits the member, − debits. Never 0. */
  @Prop({ required: true })
  amount: number;

  @Prop({ required: true, min: 0 })
  balanceAfter: number;

  @Prop({ type: Types.ObjectId, ref: 'TopupRequest', default: null })
  topupRequestId: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Event', default: null })
  eventId: Types.ObjectId | null;

  /** How the money arrived, for top_up rows. */
  @Prop({ type: String, enum: [...TOPUP_METHODS, null], default: null })
  method: string | null;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  createdBy: Types.ObjectId;

  @Prop({ type: String, default: null })
  note: string | null;

  createdAt?: Date;
}

export const PrepaidLedgerEntrySchema =
  SchemaFactory.createForClass(PrepaidLedgerEntry);
// A wallet's history, newest first, keyset-paged on (createdAt, _id).
PrepaidLedgerEntrySchema.index({ walletId: 1, createdAt: -1, _id: -1 });
// One event fee per member per event, however many times deduct is called.
PrepaidLedgerEntrySchema.index(
  { walletId: 1, eventId: 1 },
  {
    unique: true,
    partialFilterExpression: { type: 'event_fee' },
    name: 'one_event_fee_per_wallet',
  },
);
// One top_up row per approved request.
PrepaidLedgerEntrySchema.index(
  { topupRequestId: 1 },
  {
    unique: true,
    partialFilterExpression: { topupRequestId: { $type: 'objectId' } },
    name: 'one_entry_per_topup_request',
  },
);
