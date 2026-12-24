const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../../config/db');
const { AppError } = require('../../middleware/errorHandler');
const { parseJsonField } = require('../../utils/json');
const { emitToRoom } = require('../../sockets/emitter');
const {
  sendNotification,
  markRoomChatNotificationsRead,
} = require('../notifications/notificationService');

async function verifyRoomMembership(connOrPool, roomId, userId) {
  const [rooms] = await connOrPool.execute('SELECT * FROM chat_rooms WHERE id = ? LIMIT 1', [roomId]);
  if (rooms.length === 0) {
    throw new AppError(404, 'CHAT_ROOM_NOT_FOUND', 'Chat room not found');
  }
  const room = rooms[0];

  const [members] = await connOrPool.execute(
    'SELECT 1 FROM chat_room_members WHERE room_id = ? AND user_id = ? LIMIT 1',
    [roomId, userId]
  );
  if (members.length === 0) {
    throw new AppError(403, 'NOT_ROOM_MEMBER', 'You are not a member of this chat room');
  }
  return room;
}

async function getPollDetailsMap(connOrPool, pollMessageIds) {
  if (!pollMessageIds || pollMessageIds.length === 0) return new Map();
  const placeholders = pollMessageIds.map(() => '?').join(',');

  const [polls] = await connOrPool.execute(
    `SELECT * FROM chat_polls WHERE message_id IN (${placeholders})`,
    pollMessageIds
  );
  const [options] = await connOrPool.execute(
    `SELECT * FROM chat_poll_options WHERE poll_message_id IN (${placeholders}) ORDER BY sort_order ASC`,
    pollMessageIds
  );
  const [votes] = await connOrPool.execute(
    `SELECT * FROM chat_poll_votes WHERE poll_message_id IN (${placeholders})`,
    pollMessageIds
  );

  const votesByOption = new Map();
  for (const v of votes) {
    const key = `${v.poll_message_id}:${v.option_id}`;
    if (!votesByOption.has(key)) votesByOption.set(key, []);
    votesByOption.get(key).push(v.user_id);
  }

  const optionsByPoll = new Map();
  for (const opt of options) {
    if (!optionsByPoll.has(opt.poll_message_id)) optionsByPoll.set(opt.poll_message_id, []);
    const voters = votesByOption.get(`${opt.poll_message_id}:${opt.id}`) || [];
    optionsByPoll.get(opt.poll_message_id).push({
      id: opt.id,
      text: opt.option_text,
      voteCount: voters.length,
      voterIds: voters,
    });
  }

  const map = new Map();
  for (const p of polls) {
    const opts = optionsByPoll.get(p.message_id) || [];
    const totalVotes = opts.reduce((acc, o) => acc + o.voteCount, 0);
    map.set(p.message_id, {
      question: p.question,
      allowMultiple: Boolean(p.allow_multiple),
      totalVotes,
      options: opts,
    });
  }
  return map;
}

async function getReceiptsSummaryMap(connOrPool, messageIds) {
  if (!messageIds || messageIds.length === 0) return new Map();
  const placeholders = messageIds.map(() => '?').join(',');
  const [rows] = await connOrPool.execute(
    `SELECT message_id,
            SUM(CASE WHEN delivered_at IS NOT NULL THEN 1 ELSE 0 END) AS delivered_count,
            SUM(CASE WHEN read_at IS NOT NULL THEN 1 ELSE 0 END) AS read_count
     FROM chat_message_receipts
     WHERE message_id IN (${placeholders})
     GROUP BY message_id`,
    messageIds
  );

  const map = new Map();
  for (const r of rows) {
    const deliveredToCount = Number(r.delivered_count || 0);
    const readByCount = Number(r.read_count || 0);
    let deliveryStatus = 'sent';
    if (readByCount > 0) deliveryStatus = 'read';
    else if (deliveredToCount > 0) deliveryStatus = 'delivered';
    map.set(r.message_id, { deliveryStatus, deliveredToCount, readByCount });
  }
  return map;
}

function serializeMessage(r, poll = null, receiptSummary = null) {
  const parsedReply = r.reply_to_json ? parseJsonField(r.reply_to_json, null) : null;
  const replyToMessageId =
    r.reply_to_message_id || (parsedReply && parsedReply.messageId ? String(parsedReply.messageId) : null);

  return {
    id: r.id,
    roomId: r.room_id,
    senderId: r.sender_id,
    senderName: r.sender_name_snapshot,
    senderPhotoUrl: r.sender_photo_snapshot,
    msgType: r.msg_type,
    eventType: r.event_type,
    targetUserId: r.target_user_id,
    replyToMessageId,
    replyTo: parsedReply,
    text: r.text_content,
    mediaAssetId: r.media_asset_id,
    mediaUrl: r.media_url,
    mediaMimeType: r.media_mime_type,
    mediaName: r.media_name,
    location:
      r.location_lat !== null && r.location_lng !== null
        ? {
            latitude: Number(r.location_lat),
            longitude: Number(r.location_lng),
            name: r.location_name,
            address: r.location_address,
          }
        : null,
    poll: poll || null,
    deliveryStatus: receiptSummary ? receiptSummary.deliveryStatus : 'sent',
    deliveredToCount: receiptSummary ? receiptSummary.deliveredToCount : 0,
    readByCount: receiptSummary ? receiptSummary.readByCount : 0,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
  };
}

async function listUserChatRooms(userId) {
  const pool = getPool();
  const nowMs = Date.now();

  const [rows] = await pool.execute(
    `SELECT cr.id, cr.room_type, cr.activity_id, cr.community_id, cr.title,
            cr.last_message_text, cr.last_message_at, cr.is_active,
            a.start_timestamp_ms, a.end_timestamp_ms, a.sport_category, a.status AS activity_status,
            c.avatar_initials, c.icon_key, c.icon_color_hex, c.icon_bg_hex
     FROM chat_room_members crm
     JOIN chat_rooms cr ON cr.id = crm.room_id
     LEFT JOIN activities a ON a.id = cr.activity_id
     LEFT JOIN community_members cm ON cm.community_id = cr.community_id AND cm.user_id = ?
     LEFT JOIN communities c ON c.id = cr.community_id
     WHERE crm.user_id = ?
       AND cr.is_active = 1
       AND (
         (cr.room_type = 'activity_group' AND a.status IN ('scheduled', 'live') AND a.end_timestamp_ms > ?)
         OR
         (cr.room_type = 'community' AND cm.user_id IS NOT NULL AND c.is_active = 1)
       )
     ORDER BY COALESCE(cr.last_message_at, cr.created_at) DESC`,
    [userId, userId, nowMs]
  );

  if (rows.length === 0) return [];

  const roomIds = rows.map((r) => r.id);
  const placeholders = roomIds.map(() => '?').join(',');
  const [unreadRows] = await pool.execute(
    `SELECT m.room_id, COUNT(*) AS cnt
     FROM chat_messages m
     LEFT JOIN user_chat_read_state ucrs ON ucrs.room_id = m.room_id AND ucrs.user_id = ?
     WHERE m.room_id IN (${placeholders})
       AND (m.sender_id IS NULL OR m.sender_id <> ?)
       AND m.created_at > COALESCE(ucrs.last_read_at, '1970-01-01 00:00:00')
     GROUP BY m.room_id`,
    [userId, ...roomIds, userId]
  );
  const unreadMap = new Map(unreadRows.map((u) => [u.room_id, Number(u.cnt || 0)]));

  return rows.map((r) => ({
    id: r.id,
    roomType: r.room_type,
    activityId: r.activity_id,
    communityId: r.community_id,
    title: r.title,
    lastMessageText: r.last_message_text,
    lastMessageAt: r.last_message_at instanceof Date ? r.last_message_at.toISOString() : r.last_message_at,
    isActive: Boolean(r.is_active),
    unreadCount: unreadMap.get(r.id) || 0,
    sportCategory: r.sport_category || null,
    avatarInitials: r.avatar_initials || null,
    iconKey: r.icon_key || null,
    iconColorHex: r.icon_color_hex || null,
    iconBgHex: r.icon_bg_hex || null,
  }));
}

async function getRoomMessages(userId, roomId, { before = null, limit = 50 } = {}) {
  const pool = getPool();
  await verifyRoomMembership(pool, roomId, userId);

  const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
  const params = [roomId];
  let beforeClause = '';

  if (before) {
    const [refRows] = await pool.execute(
      'SELECT created_at FROM chat_messages WHERE id = ? AND room_id = ? LIMIT 1',
      [before, roomId]
    );
    if (refRows.length > 0) {
      beforeClause = 'AND created_at < ?';
      params.push(refRows[0].created_at);
    } else if (!Number.isNaN(Date.parse(before))) {
      beforeClause = 'AND created_at < ?';
      params.push(new Date(before));
    }
  }

  const [rows] = await pool.execute(
    `SELECT * FROM chat_messages
     WHERE room_id = ? ${beforeClause}
     ORDER BY created_at DESC
     LIMIT ${safeLimit}`,
    params
  );

  const ordered = rows.reverse();
  const messageIds = ordered.map((m) => m.id);
  const pollIds = ordered.filter((m) => m.msg_type === 'poll').map((m) => m.id);

  const [pollsMap, receiptsMap] = await Promise.all([
    getPollDetailsMap(pool, pollIds),
    getReceiptsSummaryMap(pool, messageIds),
  ]);

  return ordered.map((m) =>
    serializeMessage(m, pollsMap.get(m.id) || null, receiptsMap.get(m.id) || null)
  );
}

async function sendMessage(userId, roomId, input) {
  const nowMs = Date.now();
  const txRes = await withTransaction(async (conn) => {
    const room = await verifyRoomMembership(conn, roomId, userId);
    if (!room.is_active) {
      throw new AppError(400, 'ROOM_INACTIVE', 'This chat room is no longer active');
    }

    if (room.room_type === 'activity_group' && room.activity_id) {
      const [actRows] = await conn.execute(
        'SELECT status, end_timestamp_ms FROM activities WHERE id = ? LIMIT 1',
        [room.activity_id]
      );
      if (
        actRows.length === 0 ||
        !['scheduled', 'live'].includes(actRows[0].status) ||
        Number(actRows[0].end_timestamp_ms) <= nowMs
      ) {
        throw new AppError(400, 'ACTIVITY_ENDED', 'Cannot send messages to an ended or cancelled activity');
      }
    }

    const [userRows] = await conn.execute(
      'SELECT first_name, last_name, username, photo_url FROM users WHERE id = ? LIMIT 1',
      [userId]
    );
    const sender = userRows[0];
    const senderName =
      `${sender.first_name || ''} ${sender.last_name || ''}`.trim() || sender.username || 'Player';

    const msgType = input.type || 'text';
    const messageId = uuidv4();
    let previewText = String(input.text || '').trim();

    if (msgType === 'image' && !previewText) previewText = 'Sent a photo';
    if (msgType === 'video' && !previewText) previewText = 'Sent a video';
    if (msgType === 'location' && !previewText) previewText = input.location?.name || 'Shared a location';
    if (msgType === 'poll' && input.poll) previewText = `Poll: ${input.poll.question}`;

    const rawReplyId =
      (input.replyToMessageId && String(input.replyToMessageId).trim()) ||
      (input.replyTo && input.replyTo.messageId && String(input.replyTo.messageId).trim()) ||
      null;
    let resolvedReplyId = rawReplyId ? rawReplyId.slice(0, 36) : null;
    let resolvedReplyObj = null;

    if (resolvedReplyId) {
      const [quotedRows] = await conn.execute(
        `SELECT id, sender_id, sender_name_snapshot, msg_type, text_content, media_url
         FROM chat_messages
         WHERE id = ? AND room_id = ?
         LIMIT 1`,
        [resolvedReplyId, roomId]
      );
      if (quotedRows.length > 0) {
        const q = quotedRows[0];
        resolvedReplyObj = {
          messageId: q.id,
          senderId: q.sender_id || '',
          senderName: q.sender_name_snapshot || 'User',
          text: String(q.text_content || '').slice(0, 1000),
          type: q.msg_type || 'text',
          ...(q.media_url ? { mediaUrl: q.media_url } : {}),
        };
      } else if (input.replyTo && typeof input.replyTo === 'object') {
        resolvedReplyObj = {
          messageId: resolvedReplyId,
          senderId: input.replyTo.senderId ? String(input.replyTo.senderId).slice(0, 36) : '',
          senderName: String(input.replyTo.senderName || 'User').slice(0, 120),
          text: String(input.replyTo.text || '').slice(0, 1000),
          type: String(input.replyTo.type || 'text').slice(0, 24),
          ...(input.replyTo.mediaUrl
            ? { mediaUrl: String(input.replyTo.mediaUrl).slice(0, 512) }
            : {}),
        };
      }
    } else if (input.replyTo && typeof input.replyTo === 'object' && input.replyTo.messageId) {
      resolvedReplyId = String(input.replyTo.messageId).trim().slice(0, 36);
      resolvedReplyObj = {
        messageId: resolvedReplyId,
        senderId: input.replyTo.senderId ? String(input.replyTo.senderId).slice(0, 36) : '',
        senderName: String(input.replyTo.senderName || 'User').slice(0, 120),
        text: String(input.replyTo.text || '').slice(0, 1000),
        type: String(input.replyTo.type || 'text').slice(0, 24),
        ...(input.replyTo.mediaUrl
          ? { mediaUrl: String(input.replyTo.mediaUrl).slice(0, 512) }
          : {}),
      };
    }

    await conn.execute(
      `INSERT INTO chat_messages (
         id, room_id, sender_id, sender_name_snapshot, sender_photo_snapshot,
         msg_type, reply_to_message_id, reply_to_json, text_content,
         media_asset_id, media_url, media_mime_type, media_name,
         location_lat, location_lng, location_name, location_address
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        messageId,
        roomId,
        userId,
        senderName,
        sender.photo_url || null,
        msgType,
        resolvedReplyId,
        resolvedReplyObj ? JSON.stringify(resolvedReplyObj) : null,
        previewText,
        input.mediaAssetId || null,
        input.mediaUrl || null,
        input.mediaMimeType || null,
        input.mediaName || null,
        input.location?.latitude ?? null,
        input.location?.longitude ?? null,
        input.location?.name || null,
        input.location?.address || null,
      ]
    );

    let pollPayload = null;
    if (msgType === 'poll' && input.poll) {
      await conn.execute(
        'INSERT INTO chat_polls (message_id, question, allow_multiple) VALUES (?, ?, ?)',
        [messageId, input.poll.question, input.poll.allowMultiple ? 1 : 0]
      );
      const options = [];
      for (let i = 0; i < input.poll.options.length; i++) {
        const optId = `opt_${i + 1}`;
        const optText = String(input.poll.options[i]).trim();
        await conn.execute(
          'INSERT INTO chat_poll_options (id, poll_message_id, option_text, sort_order) VALUES (?, ?, ?, ?)',
          [optId, messageId, optText, i]
        );
        options.push({ id: optId, text: optText, voteCount: 0, voterIds: [] });
      }
      pollPayload = {
        question: input.poll.question,
        allowMultiple: Boolean(input.poll.allowMultiple),
        totalVotes: 0,
        options,
      };
    }

    await conn.execute(
      `UPDATE chat_rooms SET last_message_text = ?, last_message_at = CURRENT_TIMESTAMP(3) WHERE id = ?`,
      [previewText.slice(0, 500), roomId]
    );

    await conn.execute(
      `INSERT INTO user_chat_read_state (user_id, room_id, last_read_at)
       VALUES (?, ?, CURRENT_TIMESTAMP(3))
       ON DUPLICATE KEY UPDATE last_read_at = CURRENT_TIMESTAMP(3)`,
      [userId, roomId]
    );

    const [savedRows] = await conn.execute('SELECT * FROM chat_messages WHERE id = ?', [messageId]);
    const [members] = await conn.execute(
      'SELECT user_id FROM chat_room_members WHERE room_id = ? AND user_id <> ?',
      [roomId, userId]
    );

    const serialized = serializeMessage(savedRows[0], pollPayload, {
      deliveryStatus: 'sent',
      deliveredToCount: 0,
      readByCount: 0,
    });
    if (input.clientTempId) serialized.clientTempId = input.clientTempId;

    return {
      message: serialized,
      room,
      senderName,
      senderPhotoUrl: sender.photo_url || null,
      otherMemberIds: members.map((m) => m.user_id),
      previewText,
    };
  });

  emitToRoom(roomId, 'message:new', txRes.message);
  emitToRoom(roomId, 'room:updated', {
    roomId,
    lastMessageText: txRes.previewText.slice(0, 500),
    lastMessageAt: txRes.message.createdAt,
    isActive: true,
  });

  const isActivity = txRes.room.room_type === 'activity_group';
  const notifType = isActivity ? 'chat_message' : 'community_chat';

  for (const recipientId of txRes.otherMemberIds) {
    await sendNotification({
      recipientId,
      type: notifType,
      title: txRes.room.title,
      body: `${txRes.senderName}: ${txRes.previewText.slice(0, 120)}`,
      relatedActivityId: txRes.room.activity_id,
      relatedCommunityId: txRes.room.community_id,
      relatedChatRoomId: roomId,
      chatRoomTitle: txRes.room.title,
      isActivityGroup: isActivity,
      senderId: userId,
      senderName: txRes.senderName,
      senderPhotoUrl: txRes.senderPhotoUrl,
      eventKey: `chat_${roomId}_${recipientId}`,
      coalesce: true,
    });
  }

  return txRes.message;
}

async function markDelivered(userId, roomId, messageIds = []) {
  const pool = getPool();
  await verifyRoomMembership(pool, roomId, userId);

  let targetIds = messageIds;
  if (!Array.isArray(targetIds) || targetIds.length === 0) {
    const [unread] = await pool.execute(
      `SELECT id FROM chat_messages WHERE room_id = ? AND sender_id IS NOT NULL AND sender_id <> ? ORDER BY created_at DESC LIMIT 50`,
      [roomId, userId]
    );
    targetIds = unread.map((r) => r.id);
  }
  if (targetIds.length === 0) return [];

  for (const mid of targetIds) {
    await pool.execute(
      `INSERT INTO chat_message_receipts (message_id, user_id, delivered_at)
       VALUES (?, ?, CURRENT_TIMESTAMP(3))
       ON DUPLICATE KEY UPDATE delivered_at = COALESCE(delivered_at, CURRENT_TIMESTAMP(3))`,
      [mid, userId]
    );
  }

  const summaryMap = await getReceiptsSummaryMap(pool, targetIds);
  const updates = [];
  for (const mid of targetIds) {
    const s = summaryMap.get(mid);
    if (s) {
      const payload = { roomId, messageId: mid, ...s };
      updates.push(payload);
      emitToRoom(roomId, 'receipt:updated', payload);
    }
  }
  return updates;
}

async function markRead(userId, roomId, messageIds = []) {
  const pool = getPool();
  await verifyRoomMembership(pool, roomId, userId);

  let targetIds = messageIds;
  if (!Array.isArray(targetIds) || targetIds.length === 0) {
    const [unread] = await pool.execute(
      `SELECT m.id FROM chat_messages m
       LEFT JOIN chat_message_receipts r ON r.message_id = m.id AND r.user_id = ?
       WHERE m.room_id = ? AND m.sender_id IS NOT NULL AND m.sender_id <> ? AND r.read_at IS NULL
       ORDER BY m.created_at DESC LIMIT 100`,
      [userId, roomId, userId]
    );
    targetIds = unread.map((r) => r.id);
  }

  for (const mid of targetIds) {
    await pool.execute(
      `INSERT INTO chat_message_receipts (message_id, user_id, delivered_at, read_at)
       VALUES (?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))
       ON DUPLICATE KEY UPDATE
         delivered_at = COALESCE(delivered_at, CURRENT_TIMESTAMP(3)),
         read_at = COALESCE(read_at, CURRENT_TIMESTAMP(3))`,
      [mid, userId]
    );
  }

  await pool.execute(
    `INSERT INTO user_chat_read_state (user_id, room_id, last_read_at)
     VALUES (?, ?, CURRENT_TIMESTAMP(3))
     ON DUPLICATE KEY UPDATE last_read_at = CURRENT_TIMESTAMP(3)`,
    [userId, roomId]
  );

  await markRoomChatNotificationsRead(userId, roomId);

  const summaryMap = await getReceiptsSummaryMap(pool, targetIds);
  const updates = [];
  for (const mid of targetIds) {
    const s = summaryMap.get(mid);
    if (s) {
      const payload = { roomId, messageId: mid, ...s };
      updates.push(payload);
      emitToRoom(roomId, 'receipt:updated', payload);
    }
  }
  return updates;
}

async function votePoll(userId, messageId, optionId) {
  const txRes = await withTransaction(async (conn) => {
    const [msgRows] = await conn.execute(
      'SELECT id, room_id, msg_type FROM chat_messages WHERE id = ? LIMIT 1',
      [messageId]
    );
    if (msgRows.length === 0 || msgRows[0].msg_type !== 'poll') {
      throw new AppError(404, 'POLL_NOT_FOUND', 'Poll message not found');
    }
    const roomId = msgRows[0].room_id;
    await verifyRoomMembership(conn, roomId, userId);

    const [pollRows] = await conn.execute('SELECT * FROM chat_polls WHERE message_id = ? FOR UPDATE', [
      messageId,
    ]);
    if (pollRows.length === 0) {
      throw new AppError(404, 'POLL_NOT_FOUND', 'Poll details not found');
    }
    const poll = pollRows[0];

    const [optRows] = await conn.execute(
      'SELECT id FROM chat_poll_options WHERE poll_message_id = ? AND id = ? LIMIT 1',
      [messageId, optionId]
    );
    if (optRows.length === 0) {
      throw new AppError(400, 'INVALID_POLL_OPTION', 'Invalid poll option');
    }

    const [existingVote] = await conn.execute(
      'SELECT 1 FROM chat_poll_votes WHERE poll_message_id = ? AND option_id = ? AND user_id = ? LIMIT 1',
      [messageId, optionId, userId]
    );

    if (poll.allow_multiple) {
      if (existingVote.length > 0) {
        await conn.execute(
          'DELETE FROM chat_poll_votes WHERE poll_message_id = ? AND option_id = ? AND user_id = ?',
          [messageId, optionId, userId]
        );
      } else {
        await conn.execute(
          'INSERT INTO chat_poll_votes (poll_message_id, option_id, user_id) VALUES (?, ?, ?)',
          [messageId, optionId, userId]
        );
      }
    } else {
      if (existingVote.length > 0) {
        await conn.execute(
          'DELETE FROM chat_poll_votes WHERE poll_message_id = ? AND option_id = ? AND user_id = ?',
          [messageId, optionId, userId]
        );
      } else {
        await conn.execute(
          'DELETE FROM chat_poll_votes WHERE poll_message_id = ? AND user_id = ?',
          [messageId, userId]
        );
        await conn.execute(
          'INSERT INTO chat_poll_votes (poll_message_id, option_id, user_id) VALUES (?, ?, ?)',
          [messageId, optionId, userId]
        );
      }
    }

    const pollMap = await getPollDetailsMap(conn, [messageId]);
    return {
      roomId,
      messageId,
      votesSummary: pollMap.get(messageId),
    };
  });

  emitToRoom(txRes.roomId, 'poll:updated', {
    roomId: txRes.roomId,
    messageId: txRes.messageId,
    votesSummary: txRes.votesSummary,
  });

  return txRes.votesSummary;
}

module.exports = {
  verifyRoomMembership,
  listUserChatRooms,
  getRoomMessages,
  sendMessage,
  markDelivered,
  markRead,
  votePoll,
};
