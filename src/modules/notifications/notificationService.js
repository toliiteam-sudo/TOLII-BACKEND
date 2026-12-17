const { v4: uuidv4 } = require('uuid');
const { getPool } = require('../../config/db');
const { sendMulticastPush } = require('../../config/firebase');
const { emitToUser } = require('../../sockets/emitter');

const INVALID_FCM_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

function mapNotificationRow(row) {
  return {
    id: row.id,
    recipientId: row.recipient_id,
    type: row.type,
    title: row.title,
    body: row.body,
    isRead: Boolean(row.is_read),
    relatedActivityId: row.related_activity_id,
    relatedCommunityId: row.related_community_id,
    relatedUserId: row.related_user_id,
    relatedChatRoomId: row.related_chat_room_id,
    chatRoomTitle: row.chat_room_title,
    isActivityGroup: Boolean(row.is_activity_group),
    actionType: row.action_type,
    senderId: row.sender_id,
    senderName: row.sender_name,
    senderPhotoUrl: row.sender_photo_url,
    requestStatus: row.request_status,
    eventKey: row.event_key,
    messageCount: row.message_count,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
  };
}

async function dispatchFcmPush(recipientId, notification) {
  try {
    const [tokens] = await getPool().execute(
      'SELECT fcm_token FROM user_fcm_tokens WHERE user_id = ?',
      [recipientId]
    );
    if (tokens.length === 0) return;

    const tokenStrings = tokens.map((t) => t.fcm_token);
    const data = {
      type: String(notification.type || 'general'),
      notificationId: String(notification.id || ''),
      relatedActivityId: String(notification.relatedActivityId || ''),
      relatedCommunityId: String(notification.relatedCommunityId || ''),
      relatedChatRoomId: String(notification.relatedChatRoomId || ''),
      chatRoomTitle: String(notification.chatRoomTitle || ''),
      isActivityGroup: notification.isActivityGroup ? 'true' : 'false',
    };

    const result = await sendMulticastPush({
      tokens: tokenStrings,
      notification: {
        title: notification.title,
        body: notification.body,
      },
      android: {
        priority: 'high',
        notification: {
          channelId: 'tolii_high_importance_channel',
        },
      },
      apns: {
        payload: {
          aps: {
            sound: 'default',
          },
        },
      },
      data,
    });

    if (result && Array.isArray(result.responses)) {
      const deadTokens = [];
      result.responses.forEach((resp, idx) => {
        if (!resp.success && resp.error && INVALID_FCM_ERROR_CODES.has(resp.error.code)) {
          deadTokens.push(tokenStrings[idx]);
        }
      });
      if (deadTokens.length > 0) {
        const placeholders = deadTokens.map(() => '?').join(',');
        await getPool().execute(
          `DELETE FROM user_fcm_tokens WHERE user_id = ? AND fcm_token IN (${placeholders})`,
          [recipientId, ...deadTokens]
        );
      }
    }
  } catch (err) {
    console.warn('FCM dispatch error:', err.message);
  }
}

/**
 * Persists a notification (idempotent via eventKey or coalesced for chat messages),
 * emits real-time Socket.IO event, and sends FCM push.
 * MUST be called AFTER the triggering database transaction has committed.
 */
async function sendNotification(payload) {
  const {
    id,
    recipientId,
    type,
    title,
    body,
    relatedActivityId = null,
    relatedCommunityId = null,
    relatedUserId = null,
    relatedChatRoomId = null,
    chatRoomTitle = null,
    isActivityGroup = false,
    actionType = null,
    senderId = null,
    senderName = null,
    senderPhotoUrl = null,
    requestStatus = null,
    eventKey = null,
    coalesce = false,
    push = true,
  } = payload;

  if (!recipientId) return null;
  if (senderId && senderId === recipientId) return null;

  const pool = getPool();
  const notifId = id || (eventKey ? eventKey.slice(0, 80) : uuidv4());
  let savedRow = null;
  let isUpdate = false;

  if (coalesce && eventKey) {
    const [existing] = await pool.execute(
      'SELECT * FROM notifications WHERE recipient_id = ? AND event_key = ? LIMIT 1',
      [recipientId, eventKey]
    );
    if (existing.length > 0) {
      isUpdate = true;
      const prev = existing[0];
      const nextCount = prev.is_read ? 1 : (prev.message_count || 1) + 1;
      const roomLabel = chatRoomTitle || prev.chat_room_title || title;
      const coalescedTitle = nextCount > 1 ? `${roomLabel} (${nextCount} new messages)` : title;

      await pool.execute(
        `UPDATE notifications
         SET title = ?, body = ?, is_read = 0, message_count = ?, sender_id = ?, sender_name = ?, sender_photo_url = ?, updated_at = CURRENT_TIMESTAMP(3)
         WHERE id = ?`,
        [coalescedTitle, body, nextCount, senderId, senderName, senderPhotoUrl, prev.id]
      );
      const [updatedRows] = await pool.execute('SELECT * FROM notifications WHERE id = ?', [prev.id]);
      savedRow = updatedRows[0];
    }
  }

  if (!savedRow) {
    try {
      await pool.execute(
        `INSERT INTO notifications (
           id, recipient_id, type, title, body, is_read,
           related_activity_id, related_community_id, related_user_id,
           related_chat_room_id, chat_room_title, is_activity_group,
           action_type, sender_id, sender_name, sender_photo_url,
           request_status, event_key, message_count
         ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE
           title = VALUES(title),
           body = VALUES(body),
           is_read = 0,
           request_status = VALUES(request_status),
           sender_id = VALUES(sender_id),
           sender_name = VALUES(sender_name),
           sender_photo_url = VALUES(sender_photo_url),
           updated_at = CURRENT_TIMESTAMP(3)`,
        [
          notifId,
          recipientId,
          type,
          title,
          body,
          relatedActivityId,
          relatedCommunityId,
          relatedUserId,
          relatedChatRoomId,
          chatRoomTitle,
          isActivityGroup ? 1 : 0,
          actionType,
          senderId,
          senderName,
          senderPhotoUrl,
          requestStatus,
          eventKey,
        ]
      );
      const [rows] = eventKey
        ? await pool.execute('SELECT * FROM notifications WHERE recipient_id = ? AND event_key = ? LIMIT 1', [
            recipientId,
            eventKey,
          ])
        : await pool.execute('SELECT * FROM notifications WHERE id = ? LIMIT 1', [notifId]);
      savedRow = rows[0];
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        const [rows] = await pool.execute(
          'SELECT * FROM notifications WHERE recipient_id = ? AND event_key = ? LIMIT 1',
          [recipientId, eventKey]
        );
        savedRow = rows[0];
        isUpdate = true;
      } else {
        throw err;
      }
    }
  }

  if (!savedRow) return null;
  const mapped = mapNotificationRow(savedRow);

  emitToUser(recipientId, isUpdate ? 'notification:updated' : 'notification:new', mapped);

  if (push) {
    await dispatchFcmPush(recipientId, mapped);
  }

  return mapped;
}

async function deleteNotificationByEventKey(recipientId, eventKey) {
  if (!recipientId || !eventKey) return;
  const pool = getPool();
  const [rows] = await pool.execute(
    'SELECT id FROM notifications WHERE recipient_id = ? AND event_key = ?',
    [recipientId, eventKey]
  );
  if (rows.length === 0) return;
  await pool.execute('DELETE FROM notifications WHERE recipient_id = ? AND event_key = ?', [
    recipientId,
    eventKey,
  ]);
  for (const r of rows) {
    emitToUser(recipientId, 'notification:deleted', { id: r.id });
  }
}

async function markRoomChatNotificationsRead(userId, roomId) {
  const pool = getPool();
  const [rows] = await pool.execute(
    'SELECT id FROM notifications WHERE recipient_id = ? AND related_chat_room_id = ? AND is_read = 0',
    [userId, roomId]
  );
  if (rows.length === 0) return;
  await pool.execute(
    'UPDATE notifications SET is_read = 1, message_count = 0 WHERE recipient_id = ? AND related_chat_room_id = ? AND is_read = 0',
    [userId, roomId]
  );
  for (const r of rows) {
    emitToUser(userId, 'notification:updated', { id: r.id, isRead: true });
  }
}

module.exports = {
  mapNotificationRow,
  sendNotification,
  deleteNotificationByEventKey,
  markRoomChatNotificationsRead,
  dispatchFcmPush,
};
