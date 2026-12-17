const { v4: uuidv4 } = require('uuid');

async function insertSystemMessageTx(conn, { roomId, eventType, targetUserId = null, actorName = 'System', textContent }) {
  const messageId = uuidv4();
  await conn.execute(
    `INSERT INTO chat_messages (
       id, room_id, sender_id, sender_name_snapshot, msg_type, event_type, target_user_id, text_content
     ) VALUES (?, ?, NULL, ?, 'system', ?, ?, ?)`,
    [messageId, roomId, actorName, eventType, targetUserId, textContent]
  );

  await conn.execute(
    `UPDATE chat_rooms
     SET last_message_text = ?, last_message_at = CURRENT_TIMESTAMP(3)
     WHERE id = ?`,
    [textContent.slice(0, 500), roomId]
  );

  const [rows] = await conn.execute('SELECT * FROM chat_messages WHERE id = ?', [messageId]);
  const r = rows[0];
  return {
    id: r.id,
    roomId: r.room_id,
    senderId: r.sender_id,
    senderName: r.sender_name_snapshot,
    senderPhotoUrl: r.sender_photo_snapshot,
    msgType: r.msg_type,
    eventType: r.event_type,
    targetUserId: r.target_user_id,
    text: r.text_content,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
    deliveryStatus: 'sent',
  };
}

module.exports = { insertSystemMessageTx };
