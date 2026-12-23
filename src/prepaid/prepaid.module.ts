// src/prepaid/prepaid.module.ts
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PrepaidController } from './prepaid.controller';
import { PrepaidService } from './prepaid.service';
import {
  PrepaidWallet,
  PrepaidWalletSchema,
} from './schemas/prepaid-wallet.schema';
import {
  TopupRequest,
  TopupRequestSchema,
} from './schemas/topup-request.schema';
import {
  PrepaidLedgerEntry,
  PrepaidLedgerEntrySchema,
} from './schemas/prepaid-ledger-entry.schema';
import {
  PrepaidIdempotencyKey,
  PrepaidIdempotencyKeySchema,
} from './schemas/prepaid-idempotency-key.schema';
import { Group, GroupSchema } from '../groups/schemas/group.schema';
import {
  GroupMember,
  GroupMemberSchema,
} from '../groups/schemas/group-member.schema';
import { Event, EventSchema } from '../events/schemas/event.schema';
import {
  EventPlayer,
  EventPlayerSchema,
} from '../events/schemas/event-player.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { NotificationsModule } from '../notifications/notifications.module';
import { UploadModule } from '../common/upload/upload.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PrepaidWallet.name, schema: PrepaidWalletSchema },
      { name: TopupRequest.name, schema: TopupRequestSchema },
      { name: PrepaidLedgerEntry.name, schema: PrepaidLedgerEntrySchema },
      { name: PrepaidIdempotencyKey.name, schema: PrepaidIdempotencyKeySchema },
      // Read-only here. Registered as schemas rather than importing
      // GroupsModule / EventsModule, which would pull in far more than a
      // membership check and an event's fee need.
      { name: Group.name, schema: GroupSchema },
      { name: GroupMember.name, schema: GroupMemberSchema },
      { name: Event.name, schema: EventSchema },
      { name: EventPlayer.name, schema: EventPlayerSchema },
      { name: User.name, schema: UserSchema },
    ]),
    NotificationsModule,
    UploadModule,
  ],
  controllers: [PrepaidController],
  providers: [PrepaidService],
  exports: [PrepaidService],
})
export class PrepaidModule {}
