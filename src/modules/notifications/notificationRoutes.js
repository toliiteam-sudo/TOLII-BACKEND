const express = require('express');
const { z } = require('zod');
const { getPool } = require('../../config/db');
const { verifyJwt } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const { mapNotificationRow } = require('./notificationService');
const { emitToUser } = require('../../sockets/emitter');

const router = express.Router();

router.get(
  '/',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));
    const offset = Math.max(0, parseInt(req.query.offset || '0', 10) || 0);

    const [rows] = await pool.execute(
      `SELECT * FROM notifications
       WHERE recipient_id = ?
       ORDER BY updated_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      [req.user.id]
    );

    const [[unread]] = await pool.execute(
      'SELECT COUNT(*) AS cnt FROM notifications WHERE recipient_id = ? AND is_read = 0',
      [req.user.id]
    );

    res.json({
      success: true,
      unreadCount: Number(unread.cnt || 0),
      notifications: rows.map(mapNotificationRow),
    });
  })
);

router.post(
  '/register-token',
  verifyJwt,
  validate({
    body: z.object({
      fcmToken: z.string().min(10).max(255),
      platform: z.enum(['android', 'ios', 'web']).default('android'),
    }),
  }),
  asyncHandler(async (req, res) => {
    await getPool().execute(
      `INSERT INTO user_fcm_tokens (user_id, fcm_token, platform)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE platform = VALUES(platform), updated_at = CURRENT_TIMESTAMP(3)`,
      [req.user.id, req.body.fcmToken, req.body.platform]
    );
    res.json({ success: true });
  })
);

router.post(
  '/read-all',
  verifyJwt,
  asyncHandler(async (req, res) => {
    await getPool().execute(
      'UPDATE notifications SET is_read = 1 WHERE recipient_id = ? AND is_read = 0',
      [req.user.id]
    );
    res.json({ success: true });
  })
);

router.post(
  '/:notificationId/read',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const [rows] = await pool.execute(
      'SELECT id, recipient_id FROM notifications WHERE id = ? LIMIT 1',
      [req.params.notificationId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found');
    }
    if (rows[0].recipient_id !== req.user.id) {
      throw new AppError(403, 'FORBIDDEN', 'You do not own this notification');
    }

    await pool.execute('UPDATE notifications SET is_read = 1 WHERE id = ?', [req.params.notificationId]);
    emitToUser(req.user.id, 'notification:updated', { id: req.params.notificationId, isRead: true });
    res.json({ success: true });
  })
);

router.delete(
  '/clear-all',
  verifyJwt,
  asyncHandler(async (req, res) => {
    await getPool().execute('DELETE FROM notifications WHERE recipient_id = ?', [req.user.id]);
    res.json({ success: true });
  })
);

router.delete(
  '/:notificationId',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const [rows] = await pool.execute(
      'SELECT id, recipient_id FROM notifications WHERE id = ? LIMIT 1',
      [req.params.notificationId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found');
    }
    if (rows[0].recipient_id !== req.user.id) {
      throw new AppError(403, 'FORBIDDEN', 'You do not own this notification');
    }

    await pool.execute('DELETE FROM notifications WHERE id = ?', [req.params.notificationId]);
    emitToUser(req.user.id, 'notification:deleted', { id: req.params.notificationId });
    res.json({ success: true });
  })
);

module.exports = router;
