import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  GroupVideo,
  GroupVideoDocument,
  MAX_VIDEOS_PER_GROUP,
} from './schemas/group-video.schema';
import { parseVideoLink } from './video-link';
import { AddGroupVideoDto } from './dto/add-group-video.dto';

/**
 * A group's video links. Permission is the CALLER's job (see the controller),
 * the same split as PhotosService.
 */
@Injectable()
export class VideosService {
  constructor(
    @InjectModel(GroupVideo.name)
    private videoModel: Model<GroupVideoDocument>,
  ) {}

  async listForGroup(groupId: string) {
    const videos = await this.videoModel
      .find({ groupId: new Types.ObjectId(groupId) })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    return { videos };
  }

  async add(groupId: string, addedBy: string, dto: AddGroupVideoDto) {
    const parsed = parseVideoLink(dto.url);
    if (!parsed) {
      throw new BadRequestException(
        'Not a valid video link. Paste an http(s) link, e.g. a YouTube or Vimeo URL.',
      );
    }

    const gid = new Types.ObjectId(groupId);
    const existing = await this.videoModel.countDocuments({ groupId: gid });
    if (existing >= MAX_VIDEOS_PER_GROUP) {
      throw new BadRequestException(
        `This group already has the maximum of ${MAX_VIDEOS_PER_GROUP} videos. Delete one before adding another.`,
      );
    }

    // Compared on the NORMALISED url, so youtu.be/X and watch?v=X are one video.
    const dup = await this.videoModel.exists({ groupId: gid, url: parsed.url });
    if (dup) {
      throw new ConflictException('This video is already in the group gallery');
    }

    await this.videoModel.create({
      groupId: gid,
      ...parsed,
      title: dto.title?.trim() || null,
      description: dto.description?.trim() || null,
      addedBy: new Types.ObjectId(addedBy),
    });
    return this.listForGroup(groupId);
  }

  async remove(groupId: string, videoId: string) {
    if (!Types.ObjectId.isValid(videoId)) {
      throw new NotFoundException('Video not found');
    }
    // Scoped to the group, so a video id from another group cannot be
    // deleted through this one's route.
    const video = await this.videoModel.findOneAndDelete({
      _id: new Types.ObjectId(videoId),
      groupId: new Types.ObjectId(groupId),
    });
    if (!video) throw new NotFoundException('Video not found');
    return this.listForGroup(groupId);
  }

  /** For the group-delete cascade. Links have no remote files to clean up. */
  async removeAllForGroup(groupId: string) {
    const res = await this.videoModel.deleteMany({
      groupId: new Types.ObjectId(groupId),
    });
    return { videos: res.deletedCount ?? 0 };
  }
}
