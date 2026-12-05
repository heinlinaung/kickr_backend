// src/basketball/basketball.module.ts
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { EventsModule } from '../events/events.module';
import { Event, EventSchema } from '../events/schemas/event.schema';
import {
  EventMatch,
  EventMatchSchema,
} from '../events/schemas/event-match.schema';
import {
  EventPlayer,
  EventPlayerSchema,
} from '../events/schemas/event-player.schema';
import {
  EventTeamChat,
  EventTeamChatSchema,
} from '../events/schemas/event-team-chat.schema';
import { Team, TeamSchema } from '../events/schemas/team.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { RatingsModule } from '../ratings/ratings.module';
import { SportTypesModule } from '../sport-types/sport-types.module';
import { BasketballController } from './basketball.controller';
import { BasketballService } from './basketball.service';

/**
 * Basketball pickup games, as a module of its own ON TOP of EventsModule: it imports
 * events (for `assertOrganizer`) and nothing imports it back, so
 * EventsModule itself is unchanged and no dependency cycle is created.
 *
 * Schemas are registered here directly, the way ChallengesModule does it —
 * same collections, same connection.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Event.name, schema: EventSchema },
      { name: EventMatch.name, schema: EventMatchSchema },
      { name: EventPlayer.name, schema: EventPlayerSchema },
      { name: EventTeamChat.name, schema: EventTeamChatSchema },
      { name: Team.name, schema: TeamSchema },
      { name: User.name, schema: UserSchema },
    ]),
    EventsModule,
    RatingsModule,
    SportTypesModule,
  ],
  controllers: [BasketballController],
  providers: [BasketballService],
})
export class BasketballModule {}
