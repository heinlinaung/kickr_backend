import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PhotosService } from '../photos/photos.service';
import { VideosService } from './videos.service';
import { AddGroupVideoDto } from './dto/add-group-video.dto';
import { MAX_VIDEOS_PER_GROUP } from './schemas/group-video.schema';

@ApiTags('Videos')
@ApiBearerAuth()
@Controller('groups/:id/videos')
@UseGuards(JwtAuthGuard)
export class GroupVideosController {
  constructor(
    private readonly videos: VideosService,
    // Reused for its membership checks only, so the gallery's photo and video
    // halves share one definition of "member" and "manager".
    private readonly photos: PhotosService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "A group's video links",
    description:
      'YouTube / Vimeo / Facebook / TikTok / Instagram / other links added to ' +
      'the group, newest first. Each item has `provider`, `url`, `embedUrl` ' +
      '(null when not embeddable) and `thumbnailUrl` (YouTube only). ' +
      'Members only, same gate as the photo gallery.',
  })
  @ApiResponse({ status: 403, description: 'Caller is not a group member' })
  async list(@Param('id') groupId: string, @CurrentUser() user: any) {
    const role = await this.photos.memberRole(groupId, user._id.toString());
    if (!role) throw new ForbiddenException('Not a member of this group');
    return this.videos.listForGroup(groupId);
  }

  @Post()
  @ApiOperation({
    summary: 'Add a video link to the group gallery (owner/admin only)',
    description:
      'JSON `{ url, title?, description? }`. Any http(s) link is accepted; ' +
      'known providers get an embed URL. YouTube links are normalised, so the ' +
      `same clip cannot be added twice. At most ${MAX_VIDEOS_PER_GROUP} per group.`,
  })
  @ApiResponse({ status: 400, description: 'Invalid link or cap reached' })
  @ApiResponse({ status: 403, description: 'Caller is not an owner or admin' })
  @ApiResponse({ status: 409, description: 'Link already in the gallery' })
  async add(
    @Param('id') groupId: string,
    @CurrentUser() user: any,
    @Body() dto: AddGroupVideoDto,
  ) {
    if (!(await this.photos.isGroupManager(groupId, user._id.toString()))) {
      throw new ForbiddenException('Only the group owner or admin can do this');
    }
    return this.videos.add(groupId, user._id.toString(), dto);
  }

  @Delete(':videoId')
  @ApiOperation({
    summary: 'Remove a video link from the group gallery (owner/admin only)',
  })
  @ApiResponse({ status: 403, description: 'Caller is not an owner or admin' })
  @ApiResponse({ status: 404, description: 'No such video on this group' })
  async remove(
    @Param('id') groupId: string,
    @Param('videoId') videoId: string,
    @CurrentUser() user: any,
  ) {
    if (!(await this.photos.isGroupManager(groupId, user._id.toString()))) {
      throw new ForbiddenException('Only the group owner or admin can do this');
    }
    return this.videos.remove(groupId, videoId);
  }
}
