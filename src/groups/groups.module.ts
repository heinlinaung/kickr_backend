import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { GroupsController } from './groups.controller';
import { InviteLinkController } from './invite-link.controller';
import { PublicGroupsController } from './public-groups.controller';
import { GroupsService } from './groups.service';
import { Group, GroupSchema } from './schemas/group.schema';
import { GroupMember, GroupMemberSchema } from './schemas/group-member.schema';
import { UploadModule } from '../common/upload/upload.module';
import { EventsModule } from '../events/events.module';
import { Message, MessageSchema } from '../chat/schemas/message.schema';
import {
  Tournament,
  TournamentSchema,
} from '../tournaments/schemas/tournament.schema';
import { Location, LocationSchema } from '../locations/schemas/location.schema';
import { LocationsModule } from '../locations/locations.module';

import { PhotosModule } from '../photos/photos.module';
import { VideosModule } from '../videos/videos.module';
import { SportTypesModule } from '../sport-types/sport-types.module';
import { PlansModule } from '../plans/plans.module';

@Module({
  imports: [
    // Safe direction: PhotosModule is a leaf (schemas + UploadModule only).
    // The reverse — PhotosModule importing GroupsModule — closes a cycle.
    PhotosModule,
    // Also a leaf (its own schema + PhotosModule), used by the delete cascade.
    VideosModule,
    MongooseModule.forFeature([
      { name: Group.name, schema: GroupSchema },
      { name: GroupMember.name, schema: GroupMemberSchema },
      // Cleared by the group-delete cascade. Registered here as schemas rather
      // than imported through ChatModule/TournamentsModule, both of which
      // import GroupsModule — the reverse would be a circular dependency.
      { name: Message.name, schema: MessageSchema },
      { name: Tournament.name, schema: TournamentSchema },
      { name: Location.name, schema: LocationSchema },
    ]),
    EventsModule,
    UploadModule,
    LocationsModule,
    SportTypesModule,
    PlansModule,
  ],
  // PublicGroupsController LAST: its bare `:id` must register after every
  // static route (search, …) in the guarded controller.
  controllers: [GroupsController, InviteLinkController, PublicGroupsController],
  providers: [GroupsService],
  exports: [GroupsService, MongooseModule],
})
export class GroupsModule {}
