import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { GroupVideosController } from './group-videos.controller';
import { VideosService } from './videos.service';
import { GroupVideo, GroupVideoSchema } from './schemas/group-video.schema';
import { PhotosModule } from '../photos/photos.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: GroupVideo.name, schema: GroupVideoSchema },
    ]),
    // A leaf, so this stays cycle-free; used for the membership checks.
    PhotosModule,
  ],
  controllers: [GroupVideosController],
  providers: [VideosService],
  // GroupsModule needs it for the group-delete cascade.
  exports: [VideosService],
})
export class VideosModule {}
