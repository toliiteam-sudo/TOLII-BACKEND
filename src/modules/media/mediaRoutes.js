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
  ['image/png', '.png'],
  ['image/webp', '.webp'],
]);

const ALLOWED_VIDEO_MIMES = new Map([['video/mp4', '.mp4']]);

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
    if (ALLOWED_IMAGE_MIMES.has(file.mimetype) || ALLOWED_VIDEO_MIMES.has(file.mimetype)) {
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

    const isImage = ALLOWED_IMAGE_MIMES.has(file.mimetype);
    const isVideo = ALLOWED_VIDEO_MIMES.has(file.mimetype);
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

    const ext = ALLOWED_IMAGE_MIMES.get(file.mimetype) || ALLOWED_VIDEO_MIMES.get(file.mimetype);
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
      [mediaId, req.user.id, purpose, driver, storageKey, publicUrl, file.mimetype, file.size]
    );

    res.status(200).json({
      success: true,
      mediaId,
      url: publicUrl,
      mimeType: file.mimetype,
      sizeBytes: file.size,
      purpose,
    });
  })
);

module.exports = router;
