import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { VideosService } from './videos.service';
import {
  GroupVideo,
  MAX_VIDEOS_PER_GROUP,
} from './schemas/group-video.schema';

const GROUP = '6a6b2366f78b66d63a911a9e';
const USER = '507f191e810c19729de860e1';
const YT = 'https://youtu.be/dQw4w9WgXcQ';

describe('VideosService', () => {
  let service: VideosService;
  const model: any = {};

  const chain = (result: any) => ({
    sort: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(result),
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    model.countDocuments = jest.fn().mockResolvedValue(0);
    model.exists = jest.fn().mockResolvedValue(null);
    model.create = jest.fn().mockResolvedValue({});
    model.find = jest.fn().mockReturnValue(chain([]));
    model.findOneAndDelete = jest.fn().mockResolvedValue({ _id: 'v1' });
    model.deleteMany = jest.fn().mockResolvedValue({ deletedCount: 3 });

    const m = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getModelToken(GroupVideo.name), useValue: model },
      ],
    }).compile();
    service = m.get(VideosService);
  });

  describe('add', () => {
    it('stores the parsed link with title and uploader', async () => {
      await service.add(GROUP, USER, { url: YT, title: '  Final  ' });
      const row = model.create.mock.calls[0][0];
      expect(row.provider).toBe('youtube');
      expect(row.url).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
      expect(row.embedUrl).toBe('https://www.youtube.com/embed/dQw4w9WgXcQ');
      expect(row.title).toBe('Final');
      expect(row.description).toBeNull();
      expect(String(row.addedBy)).toBe(USER);
      expect(String(row.groupId)).toBe(GROUP);
    });

    it('rejects a non-http link', async () => {
      await expect(
        service.add(GROUP, USER, { url: 'javascript:alert(1)' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(model.create).not.toHaveBeenCalled();
    });

    it(`refuses past ${MAX_VIDEOS_PER_GROUP} per group`, async () => {
      model.countDocuments.mockResolvedValue(MAX_VIDEOS_PER_GROUP);
      await expect(service.add(GROUP, USER, { url: YT })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('refuses a duplicate, compared on the normalised url', async () => {
      model.exists.mockResolvedValue({ _id: 'x' });
      await expect(service.add(GROUP, USER, { url: YT })).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(model.exists.mock.calls[0][0].url).toBe(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      );
    });
  });

  describe('remove', () => {
    it('scopes the delete to the group', async () => {
      const id = new Types.ObjectId().toString();
      await service.remove(GROUP, id);
      const filter = model.findOneAndDelete.mock.calls[0][0];
      expect(String(filter._id)).toBe(id);
      expect(String(filter.groupId)).toBe(GROUP);
    });

    it('404s for a missing or malformed id', async () => {
      model.findOneAndDelete.mockResolvedValue(null);
      await expect(
        service.remove(GROUP, new Types.ObjectId().toString()),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.remove(GROUP, 'nope')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  it('lists newest first', async () => {
    const q = chain([]);
    model.find.mockReturnValue(q);
    await service.listForGroup(GROUP);
    expect(q.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
  });

  it('cascade reports how many were removed', async () => {
    expect(await service.removeAllForGroup(GROUP)).toEqual({ videos: 3 });
  });
});
