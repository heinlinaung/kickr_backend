import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { VIDEO_PROVIDERS } from '../video-link';

export type GroupVideoDocument = HydratedDocument<GroupVideo>;

/** Most video links one group may hold. Links cost no storage, so this is a sanity cap. */
export const MAX_VIDEOS_PER_GROUP = 100;

/**
 * A video LINK in a group's gallery (YouTube, Vimeo, Facebook, TikTok,
 * Instagram, or any other http(s) URL).
 *
 * Separate from `Photo` on purpose: a photo is an uploaded ImageKit file with
 * a `fileId` to clean up and a plan-metered cap; a video here is only a URL.
 * Sharing a collection would make `fileId` optional and every photo query
 * filter out links.
 */
@Schema({ timestamps: true })
export class GroupVideo {
  @Prop({ required: true, type: Types.ObjectId, ref: 'Group' })
  groupId: Types.ObjectId;

  @Prop({ required: true, enum: VIDEO_PROVIDERS })
  provider: string;

  /** The provider's id when it could be read from the URL, else null. */
  @Prop({ type: String, default: null })
  videoId: string | null;

  /** Normalised link (YouTube links are canonicalised to watch?v=). */
  @Prop({ required: true })
  url: string;

  @Prop({ type: String, default: null })
  embedUrl: string | null;

  @Prop({ type: String, default: null })
  thumbnailUrl: string | null;

  @Prop({ type: String, default: null })
  title: string | null;

  @Prop({ type: String, default: null })
  description: string | null;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  addedBy: Types.ObjectId;

  createdAt: Date;
}

export const GroupVideoSchema = SchemaFactory.createForClass(GroupVideo);

/** The gallery read: newest first, `_id` as the tiebreaker. */
GroupVideoSchema.index({ groupId: 1, createdAt: -1, _id: -1 });
/** Duplicate check: the same link twice in one group is refused. */
GroupVideoSchema.index({ groupId: 1, url: 1 });
