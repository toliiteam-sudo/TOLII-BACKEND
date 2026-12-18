const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const { env } = require('../../config/env');
const { getPool } = require('../../config/db');
const { verifyJwt } = require('../../middleware/auth');
const { uploadLimiter } = require('../../middleware/rateLimiter');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');

const router = express.Router();

const ALLOWED_IMAGE_MIMES = new Map([
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/heic', '.heic'],
  ['image/heif', '.heif'],
]);

const EXT_TO_MIME = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.heic', 'image/heic'],
  ['.heif', 'image/heif'],
  ['.mp4', 'video/mp4'],
]);

const ALLOWED_VIDEO_MIMES = new Map([['video/mp4', '.mp4']]);

function resolveEffectiveMime(file) {
  const rawMime = String(file.mimetype || '').toLowerCase().trim();
  if (ALLOWED_IMAGE_MIMES.has(rawMime) || ALLOWED_VIDEO_MIMES.has(rawMime)) {
    return rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  }
  if (rawMime === 'application/octet-stream' || !rawMime) {
    const ext = path.extname(String(file.originalname || '')).toLowerCase();
    if (EXT_TO_MIME.has(ext)) {
      return EXT_TO_MIME.get(ext);
    }
  }
  return rawMime;
}

const ALLOWED_PURPOSES = new Set([
  'profile_photo',
  'chat_image',
  'chat_video',
  'venue_image',
  'banner_image',
]);

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_VIDEO_BYTES = 25 * 1024 * 1024; // 25MB

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_VIDEO_BYTES,
  },
  fileFilter: (_req, file, cb) => {
    const effective = resolveEffectiveMime(file);
    if (ALLOWED_IMAGE_MIMES.has(effective) || ALLOWED_VIDEO_MIMES.has(effective)) {
      file.effectiveMimeType = effective;
      cb(null, true);
    } else {
      cb(new AppError(400, 'INVALID_MIME_TYPE', `Unsupported file type: ${file.mimetype}`));
    }
  },
});

function getS3Client() {
  return new S3Client({
    region: env.S3_REGION || 'auto',
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  });
}

router.post(
  '/upload',
  verifyJwt,
  uploadLimiter,
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) {
      throw new AppError(400, 'MISSING_FILE', 'No file uploaded (expected multipart field "file")');
    }

    const mimeType = file.effectiveMimeType || resolveEffectiveMime(file);
    const isImage = ALLOWED_IMAGE_MIMES.has(mimeType);
    const isVideo = ALLOWED_VIDEO_MIMES.has(mimeType);
    if (!isImage && !isVideo) {
      throw new AppError(400, 'INVALID_MIME_TYPE', `Unsupported MIME type: ${file.mimetype}`);
    }

    if (isImage && file.size > MAX_IMAGE_BYTES) {
      throw new AppError(400, 'FILE_TOO_LARGE', 'Images cannot exceed 10MB');
    }
    if (isVideo && file.size > MAX_VIDEO_BYTES) {
      throw new AppError(400, 'FILE_TOO_LARGE', 'Videos cannot exceed 25MB');
    }

    const requestedPurpose = String(req.body?.purpose || (isVideo ? 'chat_video' : 'chat_image')).trim();
    const purpose = ALLOWED_PURPOSES.has(requestedPurpose)
      ? requestedPurpose
      : isVideo
      ? 'chat_video'
      : 'chat_image';

    const ext = ALLOWED_IMAGE_MIMES.get(mimeType) || ALLOWED_VIDEO_MIMES.get(mimeType);
    const mediaId = uuidv4();
    const folder = purpose.replace('_', '-');
    const storageKey = `${folder}/${mediaId}${ext}`;

    let publicUrl;
    const driver = env.MEDIA_STORAGE_DRIVER;

    if (driver === 's3' || driver === 'r2') {
      const client = getS3Client();
      await client.send(
        new PutObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: storageKey,
          Body: file.buffer,
          ContentType: file.mimetype,
        })
      );
      const base = env.CDN_BASE_URL.replace(/\/+$/, '');
      publicUrl = `${base}/${storageKey}`;
    } else {
      const rootDir = path.resolve(env.UPLOAD_DIR);
      const fullPath = path.join(rootDir, storageKey);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, file.buffer);
      const base = env.CDN_BASE_URL.replace(/\/+$/, '');
      publicUrl = `${base}/${storageKey}`;
    }

    await getPool().execute(
      `INSERT INTO media_assets (id, uploader_id, purpose, storage_provider, storage_key, public_url, mime_type, size_bytes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [mediaId, req.user.id, purpose, driver, storageKey, publicUrl, mimeType, file.size]
    );

    res.status(200).json({
      success: true,
      mediaId,
      url: publicUrl,
      mimeType,
      sizeBytes: file.size,
      purpose,
    });
  })
);

module.exports = router;
