const express = require('express');
const { getPool, withTransaction } = require('../../config/db');
const { verifyJwt, optionalJwt } = require('../../middleware/auth');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const { emitToRoom } = require('../../sockets/emitter');
const { insertSystemMessageTx } = require('../chat/chatSystemHelper');

const router = express.Router();

function mapCommunity(c, isJoined = false) {
  return {
    id: c.id,
    title: c.title,
    description: c.description,
    sportCategory: c.sport_category,
    city: c.city,
    avatarInitials: c.avatar_initials,
    iconKey: c.icon_key,
    iconColorHex: c.icon_color_hex,
    iconBgHex: c.icon_bg_hex,
    isDiscoverable: Boolean(c.is_discoverable),
    memberCount: Number(c.member_count || 0),
    unreadCount: Number(c.unread_count || 0),
    isJoined,
  };
}

router.get(
  '/',
  optionalJwt,
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const userId = req.user?.id || null;

    const [rows] = await pool.execute(
      `SELECT c.*,
              (SELECT COUNT(*) FROM community_members cm WHERE cm.community_id = c.id) AS member_count
       FROM communities c
       WHERE c.is_active = 1
       ORDER BY c.title ASC`
    );

    const joinedSet = new Set();
    const unreadMap = new Map();

    if (userId) {
      const [joinedRows] = await pool.execute(
        'SELECT community_id FROM community_members WHERE user_id = ?',
        [userId]
      );
      joinedRows.forEach((r) => joinedSet.add(r.community_id));

      if (joinedSet.size > 0) {
        const [unreadRows] = await pool.execute(
          `SELECT m.room_id, COUNT(*) AS cnt
           FROM chat_messages m
           LEFT JOIN user_chat_read_state ucrs
             ON ucrs.room_id = m.room_id AND ucrs.user_id = ?
           WHERE m.room_id IN (SELECT community_id FROM community_members WHERE user_id = ?)
             AND (m.sender_id IS NULL OR m.sender_id <> ?)
             AND m.created_at > COALESCE(ucrs.last_read_at, '1970-01-01 00:00:00')
           GROUP BY m.room_id`,
          [userId, userId, userId]
        );
        unreadRows.forEach((u) => unreadMap.set(u.room_id, Number(u.cnt || 0)));
      }
    }

    const joinedCommunities = [];
    const discoverCommunities = [];

    for (const c of rows) {
      const isJoined = joinedSet.has(c.id);
      c.unread_count = unreadMap.get(c.id) || 0;
      const mapped = mapCommunity(c, isJoined);
      if (isJoined) joinedCommunities.push(mapped);
      else if (c.is_discoverable) discoverCommunities.push(mapped);
    }

    res.json({
      success: true,
      joinedCommunities,
      discoverCommunities,
    });
  })
);

router.post(
  '/:communityId/join',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const communityId = req.params.communityId;
    const userId = req.user.id;

    const txRes = await withTransaction(async (conn) => {
      const [cRows] = await conn.execute(
        'SELECT * FROM communities WHERE id = ? AND is_active = 1 LIMIT 1',
        [communityId]
      );
      if (cRows.length === 0) {
        throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Community not found');
      }

      const [existing] = await conn.execute(
        'SELECT 1 FROM community_members WHERE community_id = ? AND user_id = ? LIMIT 1 FOR UPDATE',
        [communityId, userId]
      );
      if (existing.length > 0) {
        return { alreadyJoined: true, pill: null };
      }

      await conn.execute(
        'INSERT INTO community_members (community_id, user_id) VALUES (?, ?)',
        [communityId, userId]
      );

      await conn.execute(
        `INSERT INTO chat_rooms (id, room_type, community_id, title, is_active)
         VALUES (?, 'community', ?, ?, 1)
         ON DUPLICATE KEY UPDATE is_active = 1`,
        [communityId, communityId, cRows[0].title]
      );

      await conn.execute(
        'INSERT IGNORE INTO chat_room_members (room_id, user_id) VALUES (?, ?)',
        [communityId, userId]
      );

      const [uRows] = await conn.execute('SELECT first_name, last_name, username FROM users WHERE id = ?', [userId]);
      const actorName = uRows.length > 0
        ? (`${uRows[0].first_name || ''} ${uRows[0].last_name || ''}`.trim() || uRows[0].username || 'Player')
        : 'Player';

      const pill = await insertSystemMessageTx(conn, {
        roomId: communityId,
        eventType: 'user_joined',
        targetUserId: userId,
        actorName,
        textContent: `${actorName} joined the group`,
      });

      return { alreadyJoined: false, pill };
    });

    if (txRes.pill) {
      emitToRoom(communityId, 'message:new', txRes.pill);
    }

    res.json({ success: true, alreadyJoined: txRes.alreadyJoined, communityId });
  })
);

router.post(
  '/:communityId/leave',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const communityId = req.params.communityId;
    const userId = req.user.id;

    const txRes = await withTransaction(async (conn) => {
      const [del] = await conn.execute(
        'DELETE FROM community_members WHERE community_id = ? AND user_id = ?',
        [communityId, userId]
      );
      await conn.execute('DELETE FROM chat_room_members WHERE room_id = ? AND user_id = ?', [
        communityId,
        userId,
      ]);
      if (del.affectedRows === 0) {
        return { left: false, pill: null };
      }

      const [uRows] = await conn.execute('SELECT first_name, last_name, username FROM users WHERE id = ?', [userId]);
      const actorName = uRows.length > 0
        ? (`${uRows[0].first_name || ''} ${uRows[0].last_name || ''}`.trim() || uRows[0].username || 'Player')
        : 'Player';

      const pill = await insertSystemMessageTx(conn, {
        roomId: communityId,
        eventType: 'user_left',
        targetUserId: userId,
        actorName,
        textContent: `${actorName} left the group`,
      });

      return { left: true, pill };
    });

    if (txRes.pill) {
      emitToRoom(communityId, 'message:new', txRes.pill);
    }

    res.json({ success: true, left: txRes.left, communityId });
  })
);

module.exports = router;
