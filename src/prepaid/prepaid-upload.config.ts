// src/prepaid/prepaid-upload.config.ts
import { UnprocessableEntityException } from '@nestjs/common';
import { memoryStorage } from 'multer';
import * as multer from 'multer';
import {
  SCREENSHOT_MAX_BYTES,
  SCREENSHOT_MIME_TYPES,
} from './prepaid.constants';

/** Top-up transfer screenshots: JPG / PNG / HEIC, 5 MB, kept in memory. */
export const prepaidScreenshotOptions: multer.Options = {
  storage: memoryStorage(),
  limits: { fileSize: SCREENSHOT_MAX_BYTES },
  fileFilter: (
    _req: Express.Request,
    file: Express.Multer.File,
    cb: multer.FileFilterCallback,
  ) => {
    if (!SCREENSHOT_MIME_TYPES.includes(file.mimetype)) {
      return cb(
        new UnprocessableEntityException({
          code: 'INVALID_SCREENSHOT',
          message: 'Screenshot must be a JPG, PNG or HEIC image',
        }),
      );
    }
    cb(null, true);
  },
};
