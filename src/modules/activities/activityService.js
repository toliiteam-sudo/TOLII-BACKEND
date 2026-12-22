const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { env } = require('../../config/env');
const { getPool, withTransaction } = require('../../config/db');
const { AppError } = require('../../middleware/errorHandler');
const { emitToRoom, emitToUser } = require('../../sockets/emitter');
const { insertSystemMessageTx } = require('../chat/chatSystemHelper');
const { sendNotification, deleteNotificationByEventKey } = require('../notifications/notificationService');

const SHORT_ID_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

function generateShortActivityId() {
  let suffix = '';
  for (let i = 0; i < 8; i += 1) {
    suffix += SHORT_ID_ALPHABET[crypto.randomInt(0, SHORT_ID_ALPHABET.length)];
  }
  return `g_${suffix}`;
}

function getShareUrl(activityId) {
  const origin = (env.PUBLIC_SHARE_ORIGIN || env.PUBLIC_WEB_ORIGIN).replace(/\/+$/, '');
  return `${origin}/g/${encodeURIComponent(activityId)}`;
}

function formatDisplayName(userRow) {
  const full = `${userRow.first_name || ''} ${userRow.last_name || ''}`.trim();
  return full || userRow.username || 'Player';
}

function serializeActivity(row, extras = {}) {
  return {
    id: row.id,
    shareUrl: getShareUrl(row.id),
    hostId: row.host_id,
    title: row.title,
    subtitle: row.subtitle,
    sportCategory: row.sport_category,
    skillLevel: row.skill_level,
    joinedPlayers: row.joined_players,
    totalPlayers: row.total_players,
    pricePerPerson: row.price_per_person,
    note: row.note,
    equipment: row.equipment,
    venueId: row.venue_id,
    venueName: row.venue_name,
    venueLocation: row.venue_location,
    venueConfirmed: Boolean(row.venue_confirmed),
    city: row.city,
    latitude: row.latitude !== null ? Number(row.latitude) : null,
    longitude: row.longitude !== null ? Number(row.longitude) : null,
    distanceKm:
      row.distance_km !== undefined && row.distance_km !== null
        ? Number(Number(row.distance_km).toFixed(2))
        : null,
    startTimestampMs: Number(row.start_timestamp_ms),
    endTimestampMs: Number(row.end_timestamp_ms),
    durationMinutes: row.duration_minutes,
    status: row.status,
    isInviteOnly: Boolean(row.is_invite_only),
    allowWaitlist: Boolean(row.allow_waitlist),
    isPrivate: Boolean(row.is_private),
    linkedBookingId: row.linked_booking_id,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    ...extras,
  };
}

async function checkScheduleOverlapTx(conn, userId, { startMs, endMs, excludeActivityId = null, nowMs = Date.now() }) {
  const bufferMs = (env.TRAVEL_BUFFER_MINUTES || 0) * 60 * 1000;
  const [commitments] = await conn.execute(
    `SELECT usc.activity_id, usc.commitment_kind, usc.start_timestamp_ms, usc.end_timestamp_ms, a.title
     FROM user_schedule_commitments usc
     JOIN activities a ON a.id = usc.activity_id
     WHERE usc.user_id = ?
       AND a.status IN ('scheduled', 'live')
       AND a.end_timestamp_ms > ?
     FOR UPDATE`,
    [userId, nowMs]
  );

  for (const c of commitments) {
    if (excludeActivityId && c.activity_id === excludeActivityId) continue;
    if (!env.COUNT_PENDING_IN_OVERLAP && c.commitment_kind === 'pending_request') continue;
    const cStart = Number(c.start_timestamp_ms);
    const cEnd = Number(c.end_timestamp_ms);
    if (startMs - bufferMs < cEnd && cStart < endMs + bufferMs) {
      throw new AppError(
        409,
        'TIME_CONFLICT',
        `You already have an overlapping activity commitment ("${c.title}") during this time window`
      );
    }
  }
}

async function listExploreActivities(userId, query = {}) {
  const pool = getPool();
  const nowMs = Date.now();
  const { city, sport, date, lat, lng, radiusKm, search, includeMine } = query;
  const hasCoords = lat !== undefined && lng !== undefined && !Number.isNaN(Number(lat)) && !Number.isNaN(Number(lng));
  const params = [];

  let distanceExpr = 'NULL AS distance_km';
  if (hasCoords) {
    distanceExpr = `(6371 * ACOS(LEAST(1.0, GREATEST(-1.0, COS(RADIANS(?)) * COS(RADIANS(a.latitude)) * COS(RADIANS(a.longitude) - RADIANS(?)) + SIN(RADIANS(?)) * SIN(RADIANS(a.latitude)))))) AS distance_km`;
    params.push(Number(lat), Number(lng), Number(lat));
  }

  const where = [
    `a.status IN ('scheduled', 'live')`,
    `a.end_timestamp_ms > ?`,
    `a.is_private = 0`,
  ];
  params.push(nowMs);

  if (city && String(city).trim() && String(city).toLowerCase() !== 'all') {
    where.push('LOWER(a.city) = LOWER(?)');
    params.push(String(city).trim());
  }
  if (sport && String(sport).trim() && String(sport).toLowerCase() !== 'all') {
    where.push('LOWER(a.sport_category) = LOWER(?)');
    params.push(String(sport).trim());
  }
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
    // Interpret filter date in IST (UTC+05:30)
    const [y, m, d] = String(date).split('-').map((n) => parseInt(n, 10));
    const dayStartMs = Date.UTC(y, m - 1, d, 0, 0, 0) - 330 * 60 * 1000;
    const dayEndMs = dayStartMs + 24 * 60 * 60 * 1000;
    where.push('a.start_timestamp_ms >= ? AND a.start_timestamp_ms < ?');
    params.push(dayStartMs, dayEndMs);
  }
  if (search && String(search).trim()) {
    const q = `%${String(search).trim().toLowerCase()}%`;
    where.push('(LOWER(a.title) LIKE ? OR LOWER(a.subtitle) LIKE ? OR LOWER(COALESCE(a.venue_name, "")) LIKE ?)');
    params.push(q, q, q);
  }

  let having = '';
  if (hasCoords && radiusKm && !Number.isNaN(Number(radiusKm))) {
    having = 'HAVING distance_km IS NULL OR distance_km <= ?';
    params.push(Number(radiusKm));
  }

  const [rows] = await pool.execute(
    `SELECT a.*, ${distanceExpr}
     FROM activities a
     WHERE ${where.join(' AND ')}
     ${having}
     ORDER BY a.start_timestamp_ms ASC
     LIMIT 100`,
    params
  );

  if (rows.length === 0) return [];

  const actIds = rows.map((r) => r.id);
  const placeholders = actIds.map(() => '?').join(',');

  const participantSet = new Set();
  const pendingSet = new Set();
  const waitlistSet = new Set();

  if (userId) {
    const [parts] = await pool.execute(
      `SELECT activity_id FROM activity_participants WHERE user_id = ? AND activity_id IN (${placeholders})`,
      [userId, ...actIds]
    );
    parts.forEach((p) => participantSet.add(p.activity_id));

    const [reqs] = await pool.execute(
      `SELECT activity_id FROM activity_requests WHERE user_id = ? AND status = 'pending' AND activity_id IN (${placeholders})`,
      [userId, ...actIds]
    );
    reqs.forEach((r) => pendingSet.add(r.activity_id));

    const [wl] = await pool.execute(
      `SELECT activity_id FROM activity_waitlist WHERE user_id = ? AND activity_id IN (${placeholders})`,
      [userId, ...actIds]
    );
    wl.forEach((w) => waitlistSet.add(w.activity_id));
  }

  const allowMine = String(includeMine || 'true') !== 'false';

  return rows
    .filter((a) => {
      const isHost = userId && a.host_id === userId;
      const isJoined = participantSet.has(a.id);
      if (!allowMine && (isHost || isJoined)) return false;
      const isFull = a.joined_players >= a.total_players;
      if (isFull && !isHost && !isJoined && !pendingSet.has(a.id) && !waitlistSet.has(a.id)) {
        return false;
      }
      return true;
    })
    .map((a) => {
      let membershipStatus = 'notJoined';
      if (userId && a.host_id === userId) membershipStatus = 'host';
      else if (participantSet.has(a.id)) membershipStatus = 'joined';
      else if (pendingSet.has(a.id)) membershipStatus = 'pending';
      else if (waitlistSet.has(a.id)) membershipStatus = 'waitlisted';
      return serializeActivity(a, { membershipStatus });
    });
}

async function listMyActivities(userId) {
  const pool = getPool();
  const [hostedRows] = await pool.execute(
    `SELECT * FROM activities
     WHERE host_id = ? AND status IN ('scheduled', 'live', 'completed')
     ORDER BY start_timestamp_ms ASC`,
    [userId]
  );

  const [joinedRows] = await pool.execute(
    `SELECT a.* FROM activity_participants ap
     JOIN activities a ON a.id = ap.activity_id
     WHERE ap.user_id = ? AND a.host_id <> ? AND a.status IN ('scheduled', 'live')
     ORDER BY a.start_timestamp_ms ASC`,
    [userId, userId]
  );

  const [pendingRows] = await pool.execute(
    `SELECT a.*, ar.requested_at FROM activity_requests ar
     JOIN activities a ON a.id = ar.activity_id
     WHERE ar.user_id = ? AND ar.status = 'pending' AND a.status IN ('scheduled', 'live')
     ORDER BY a.start_timestamp_ms ASC`,
    [userId]
  );

  return {
    hosted: hostedRows.map((a) => serializeActivity(a, { membershipStatus: 'host' })),
    upcomingJoined: joinedRows.map((a) => serializeActivity(a, { membershipStatus: 'joined' })),
    pendingRequests: pendingRows.map((a) => serializeActivity(a, { membershipStatus: 'pending' })),
  };
}

async function getActivityDetail(activityId, viewerUserId = null) {
  const pool = getPool();
  const [rows] = await pool.execute('SELECT * FROM activities WHERE id = ? LIMIT 1', [activityId]);
  if (rows.length === 0) {
    throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'Activity not found');
  }
  const activity = rows[0];

  const [participantRows] = await pool.execute(
    `SELECT ap.user_id, ap.role, ap.skill_label, ap.is_host, ap.joined_at,
            u.first_name, u.last_name, u.username, u.photo_url
     FROM activity_participants ap
     JOIN users u ON u.id = ap.user_id
     WHERE ap.activity_id = ?
     ORDER BY ap.is_host DESC, ap.joined_at ASC`,
    [activityId]
  );

  const participants = participantRows.map((p) => ({
    userId: p.user_id,
    name: formatDisplayName(p),
    username: p.username,
    photoUrl: p.photo_url,
    role: p.role,
    skillLabel: p.skill_label,
    isHost: Boolean(p.is_host),
    joinedAt: p.joined_at instanceof Date ? p.joined_at.toISOString() : p.joined_at,
  }));

  let membershipStatus = 'notJoined';
  let viewerParticipant = null;
  if (viewerUserId) {
    viewerParticipant = participantRows.find((p) => p.user_id === viewerUserId) || null;
    if (activity.host_id === viewerUserId) {
      membershipStatus = 'host';
    } else if (viewerParticipant) {
      membershipStatus = 'joined';
    } else {
      const [reqs] = await pool.execute(
        `SELECT status FROM activity_requests WHERE activity_id = ? AND user_id = ? LIMIT 1`,
        [activityId, viewerUserId]
      );
      if (reqs.length > 0 && reqs[0].status === 'pending') {
        membershipStatus = 'pending';
      } else {
        const [wl] = await pool.execute(
          `SELECT 1 FROM activity_waitlist WHERE activity_id = ? AND user_id = ? LIMIT 1`,
          [activityId, viewerUserId]
        );
        if (wl.length > 0) membershipStatus = 'waitlisted';
      }
    }
  }

  let pendingRequests = undefined;
  const isHostOrCoHost =
    viewerUserId &&
    (activity.host_id === viewerUserId ||
      (viewerParticipant && (viewerParticipant.role === 'HOST' || viewerParticipant.role === 'CO_HOST')));

  if (isHostOrCoHost) {
    const [reqRows] = await pool.execute(
      `SELECT ar.user_id, ar.via_share_link, ar.requested_at,
              u.first_name, u.last_name, u.username, u.photo_url
       FROM activity_requests ar
       JOIN users u ON u.id = ar.user_id
       WHERE ar.activity_id = ? AND ar.status = 'pending'
       ORDER BY ar.requested_at ASC`,
      [activityId]
    );
    pendingRequests = reqRows.map((r) => ({
      userId: r.user_id,
      name: formatDisplayName(r),
      username: r.username,
      photoUrl: r.photo_url,
      viaShareLink: Boolean(r.via_share_link),
      requestedAt: r.requested_at instanceof Date ? r.requested_at.toISOString() : r.requested_at,
    }));
  }

  return serializeActivity(activity, {
    membershipStatus,
    participants,
    ...(pendingRequests !== undefined ? { pendingRequests } : {}),
  });
}

async function createActivity(hostId, input) {
  const nowMs = Date.now();
  const startMs = Number(input.startTimestampMs);
  const durationMinutes = Number(input.durationMinutes || 60);
  const endMs = startMs + durationMinutes * 60 * 1000;

  if (endMs <= nowMs) {
    throw new AppError(400, 'INVALID_ACTIVITY_TIME', 'Activity end time must be in the future');
  }

  const txRes = await withTransaction(async (conn) => {
    const [hostRows] = await conn.execute('SELECT * FROM users WHERE id = ? LIMIT 1', [hostId]);
    if (hostRows.length === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Host user not found');
    }
    const host = hostRows[0];
    const hostName = formatDisplayName(host);

    await checkScheduleOverlapTx(conn, hostId, { startMs, endMs, nowMs });

    let venueName = input.venueName || null;
    let venueLocation = input.venueLocation || null;
    let latitude = input.latitude ?? null;
    let longitude = input.longitude ?? null;
    let city = input.city || host.selected_city || 'Bhavnagar';

    if (input.venueId && input.venueId !== 'venue_decide_later') {
      const [vRows] = await conn.execute('SELECT * FROM venues WHERE id = ? LIMIT 1', [input.venueId]);
      if (vRows.length > 0) {
        venueName = venueName || vRows[0].name;
        venueLocation = venueLocation || vRows[0].address;
        latitude = latitude ?? Number(vRows[0].latitude);
        longitude = longitude ?? Number(vRows[0].longitude);
        city = input.city || vRows[0].city;
      }
    }

    const activityId = generateShortActivityId();
    await conn.execute(
      `INSERT INTO activities (
         id, host_id, title, subtitle, sport_category, skill_level,
         joined_players, total_players, price_per_person, note, equipment,
         venue_id, venue_name, venue_location, venue_confirmed, city, latitude, longitude,
         start_timestamp_ms, end_timestamp_ms, duration_minutes, status,
         is_invite_only, allow_waitlist, is_private, linked_booking_id
       ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)`,
      [
        activityId,
        hostId,
        input.title,
        input.subtitle || '',
        input.sportCategory || 'boxCricket',
        input.skillLevel || 'All Levels',
        input.totalPlayers || 8,
        input.pricePerPerson || 0,
        input.note || null,
        input.equipment || 'None',
        input.venueId && input.venueId !== 'venue_decide_later' ? input.venueId : null,
        venueName,
        venueLocation,
        input.venueConfirmed !== undefined ? (input.venueConfirmed ? 1 : 0) : 1,
        city,
        latitude,
        longitude,
        startMs,
        endMs,
        durationMinutes,
        input.isInviteOnly !== undefined ? (input.isInviteOnly ? 1 : 0) : 1,
        input.allowWaitlist ? 1 : 0,
        input.isPrivate ? 1 : 0,
        input.linkedBookingId || null,
      ]
    );

    await conn.execute(
      `INSERT INTO activity_participants (activity_id, user_id, role, skill_label, is_host)
       VALUES (?, ?, 'HOST', ?, 1)`,
      [activityId, hostId, input.skillLevel || 'Intermediate']
    );

    await conn.execute(
      `INSERT INTO user_schedule_commitments (user_id, activity_id, commitment_kind, start_timestamp_ms, end_timestamp_ms)
       VALUES (?, ?, 'hosted', ?, ?)`,
      [hostId, activityId, startMs, endMs]
    );

    await conn.execute(
      `INSERT INTO chat_rooms (id, room_type, activity_id, title, is_active)
       VALUES (?, 'activity_group', ?, ?, 1)`,
      [activityId, activityId, input.title]
    );

    await conn.execute(
      `INSERT INTO chat_room_members (room_id, user_id) VALUES (?, ?)`,
      [activityId, hostId]
    );

    const pill = await insertSystemMessageTx(conn, {
      roomId: activityId,
      eventType: 'group_created',
      targetUserId: hostId,
      actorName: hostName,
      textContent: `${hostName} created the group`,
    });

    if (input.linkedBookingId) {
      await conn.execute(
        'UPDATE bookings SET created_game_id = ? WHERE id = ? AND user_id = ?',
        [activityId, input.linkedBookingId, hostId]
      );
    }

    const [createdRows] = await conn.execute('SELECT * FROM activities WHERE id = ?', [activityId]);
    return { activity: serializeActivity(createdRows[0], { membershipStatus: 'host' }), pill };
  });

  emitToRoom(txRes.activity.id, 'message:new', txRes.pill);
  return txRes.activity;
}

async function updateActivity(actorId, activityId, input) {
  const nowMs = Date.now();
  const txRes = await withTransaction(async (conn) => {
    const [rows] = await conn.execute('SELECT * FROM activities WHERE id = ? FOR UPDATE', [activityId]);
    if (rows.length === 0) {
      throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'Activity not found');
    }
    const existing = rows[0];

    const [partRows] = await conn.execute(
      'SELECT role FROM activity_participants WHERE activity_id = ? AND user_id = ? LIMIT 1',
      [activityId, actorId]
    );
    const isAllowed =
      existing.host_id === actorId ||
      (partRows.length > 0 && (partRows[0].role === 'HOST' || partRows[0].role === 'CO_HOST'));
    if (!isAllowed) {
      throw new AppError(403, 'FORBIDDEN', 'Only host or co-host can edit this activity');
    }

    if (existing.status === 'cancelled' || existing.status === 'completed') {
      throw new AppError(400, 'ACTIVITY_TERMINAL', 'Cannot edit a cancelled or completed activity');
    }

    const newStartMs =
      input.startTimestampMs !== undefined ? Number(input.startTimestampMs) : Number(existing.start_timestamp_ms);
    const newDuration =
      input.durationMinutes !== undefined ? Number(input.durationMinutes) : existing.duration_minutes;
    const newEndMs = newStartMs + newDuration * 60 * 1000;

    if (newEndMs <= nowMs) {
      throw new AppError(400, 'INVALID_ACTIVITY_TIME', 'Activity end time must be in the future');
    }
    if (input.totalPlayers !== undefined && input.totalPlayers < existing.joined_players) {
      throw new AppError(400, 'INVALID_CAPACITY', 'Total players cannot be less than already joined players');
    }

    const timeChanged =
      newStartMs !== Number(existing.start_timestamp_ms) || newEndMs !== Number(existing.end_timestamp_ms);

    if (timeChanged) {
      await checkScheduleOverlapTx(conn, actorId, {
        startMs: newStartMs,
        endMs: newEndMs,
        excludeActivityId: activityId,
        nowMs,
      });
    }

    const fields = [];
    const params = [];
    const setField = (col, val) => {
      fields.push(`${col} = ?`);
      params.push(val);
    };

    if (input.title !== undefined) setField('title', input.title);
    if (input.subtitle !== undefined) setField('subtitle', input.subtitle);
    if (input.note !== undefined) setField('note', input.note);
    if (input.equipment !== undefined) setField('equipment', input.equipment);
    if (input.venueId !== undefined) setField('venue_id', input.venueId);
    if (input.venueName !== undefined) setField('venue_name', input.venueName);
    if (input.venueLocation !== undefined) setField('venue_location', input.venueLocation);
    if (input.venueConfirmed !== undefined) setField('venue_confirmed', input.venueConfirmed ? 1 : 0);
    if (input.pricePerPerson !== undefined) setField('price_per_person', input.pricePerPerson);
    if (input.totalPlayers !== undefined) setField('total_players', input.totalPlayers);
    if (input.skillLevel !== undefined) setField('skill_level', input.skillLevel);
    if (input.isInviteOnly !== undefined) setField('is_invite_only', input.isInviteOnly ? 1 : 0);
    if (input.allowWaitlist !== undefined) setField('allow_waitlist', input.allowWaitlist ? 1 : 0);
    if (input.isPrivate !== undefined) setField('is_private', input.isPrivate ? 1 : 0);
    if (timeChanged) {
      setField('start_timestamp_ms', newStartMs);
      setField('end_timestamp_ms', newEndMs);
      setField('duration_minutes', newDuration);
    }

    if (fields.length > 0) {
      params.push(activityId);
      await conn.execute(`UPDATE activities SET ${fields.join(', ')} WHERE id = ?`, params);
    }

    if (timeChanged) {
      await conn.execute(
        'UPDATE user_schedule_commitments SET start_timestamp_ms = ?, end_timestamp_ms = ? WHERE activity_id = ?',
        [newStartMs, newEndMs, activityId]
      );
    }

    if (input.title !== undefined) {
      await conn.execute('UPDATE chat_rooms SET title = ? WHERE id = ?', [input.title, activityId]);
    }

    const [updatedRows] = await conn.execute('SELECT * FROM activities WHERE id = ?', [activityId]);
    const [participants] = await conn.execute(
      'SELECT user_id FROM activity_participants WHERE activity_id = ? AND user_id <> ?',
      [activityId, actorId]
    );

    const notifyRelevant =
      timeChanged ||
      input.title !== undefined ||
      input.venueName !== undefined ||
      input.venueLocation !== undefined ||
      input.pricePerPerson !== undefined ||
      input.note !== undefined;

    return {
      activity: serializeActivity(updatedRows[0]),
      recipientIds: notifyRelevant ? participants.map((p) => p.user_id) : [],
    };
  });

  emitToRoom(activityId, 'activity:updated', {
    activityId,
    status: txRes.activity.status,
    joinedPlayers: txRes.activity.joinedPlayers,
  });

  for (const uid of txRes.recipientIds) {
    await sendNotification({
      recipientId: uid,
      type: 'activity_updated',
      title: `Activity Updated: ${txRes.activity.title}`,
      body: 'The host updated details for this activity.',
      relatedActivityId: activityId,
      senderId: actorId,
      eventKey: `act_upd_${activityId}_${uid}_${Date.now()}`,
    });
  }

  return txRes.activity;
}

async function cancelActivity(actorId, activityId) {
  const txRes = await withTransaction(async (conn) => {
    const [rows] = await conn.execute('SELECT * FROM activities WHERE id = ? FOR UPDATE', [activityId]);
    if (rows.length === 0) {
      throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'Activity not found');
    }
    const activity = rows[0];
    if (activity.host_id !== actorId) {
      throw new AppError(403, 'FORBIDDEN', 'Only the host can cancel this activity');
    }

    if (activity.status === 'cancelled') {
      return { activity: serializeActivity(activity), recipientIds: [], alreadyCancelled: true };
    }

    const [participants] = await conn.execute(
      'SELECT user_id FROM activity_participants WHERE activity_id = ? AND user_id <> ?',
      [activityId, actorId]
    );

    await conn.execute(`UPDATE activities SET status = 'cancelled' WHERE id = ?`, [activityId]);
    await conn.execute(`DELETE FROM user_schedule_commitments WHERE activity_id = ?`, [activityId]);
    await conn.execute(
      `UPDATE activity_requests SET status = 'cancelled' WHERE activity_id = ? AND status = 'pending'`,
      [activityId]
    );
    await conn.execute(`UPDATE chat_rooms SET is_active = 0 WHERE id = ?`, [activityId]);

    const [updated] = await conn.execute('SELECT * FROM activities WHERE id = ?', [activityId]);
    return {
      activity: serializeActivity(updated[0]),
      recipientIds: participants.map((p) => p.user_id),
      alreadyCancelled: false,
    };
  });

  if (!txRes.alreadyCancelled) {
    emitToRoom(activityId, 'activity:updated', {
      activityId,
      status: 'cancelled',
      joinedPlayers: txRes.activity.joinedPlayers,
    });
    emitToRoom(activityId, 'room:updated', { roomId: activityId, isActive: false });

    for (const uid of txRes.recipientIds) {
      await sendNotification({
        recipientId: uid,
        type: 'activity_cancelled',
        title: `Activity Cancelled: ${txRes.activity.title}`,
        body: 'This activity has been cancelled by the host.',
        relatedActivityId: activityId,
        senderId: actorId,
        eventKey: `act_cancel_${activityId}_${uid}`,
      });
    }
  }

  return txRes.activity;
}

async function joinActivity(userId, activityId, { viaShareLink = false, optInWaitlist = false } = {}) {
  const nowMs = Date.now();
  const txRes = await withTransaction(async (conn) => {
    const [actRows] = await conn.execute('SELECT * FROM activities WHERE id = ? FOR UPDATE', [activityId]);
    if (actRows.length === 0) {
      throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'Activity not found');
    }
    const activity = actRows[0];
    if (activity.status !== 'scheduled' && activity.status !== 'live') {
      throw new AppError(400, 'ACTIVITY_NOT_ACTIVE', `Cannot join activity in status ${activity.status}`);
    }
    if (Number(activity.end_timestamp_ms) <= nowMs) {
      throw new AppError(400, 'ACTIVITY_EXPIRED', 'Activity has already ended');
    }

    const [existingPart] = await conn.execute(
      'SELECT 1 FROM activity_participants WHERE activity_id = ? AND user_id = ? LIMIT 1',
      [activityId, userId]
    );
    if (existingPart.length > 0) {
      return { alreadyJoined: true, waitlisted: false, activity: serializeActivity(activity), pill: null };
    }

    if (viaShareLink || activity.is_invite_only) {
      throw new AppError(
        403,
        'INVITE_ONLY',
        'This activity requires host approval. Please submit a join request.'
      );
    }

    await checkScheduleOverlapTx(conn, userId, {
      startMs: Number(activity.start_timestamp_ms),
      endMs: Number(activity.end_timestamp_ms),
      excludeActivityId: activityId,
      nowMs,
    });

    if (activity.joined_players >= activity.total_players) {
      if (activity.allow_waitlist && optInWaitlist) {
        const [[wlCount]] = await conn.execute(
          'SELECT COUNT(*) AS cnt FROM activity_waitlist WHERE activity_id = ?',
          [activityId]
        );
        await conn.execute(
          `INSERT IGNORE INTO activity_waitlist (activity_id, user_id, position_order) VALUES (?, ?, ?)`,
          [activityId, userId, Number(wlCount.cnt || 0) + 1]
        );
        return { alreadyJoined: false, waitlisted: true, activity: serializeActivity(activity), pill: null };
      }
      throw new AppError(409, 'ACTIVITY_FULL', 'Activity has reached maximum player capacity');
    }

    const [userRows] = await conn.execute('SELECT * FROM users WHERE id = ? LIMIT 1', [userId]);
    const userName = formatDisplayName(userRows[0]);

    await conn.execute(
      `INSERT INTO activity_participants (activity_id, user_id, role, skill_label, is_host)
       VALUES (?, ?, 'MEMBER', 'Intermediate', 0)`,
      [activityId, userId]
    );
    await conn.execute('UPDATE activities SET joined_players = joined_players + 1 WHERE id = ?', [activityId]);
    await conn.execute(
      `INSERT INTO user_schedule_commitments (user_id, activity_id, commitment_kind, start_timestamp_ms, end_timestamp_ms)
       VALUES (?, ?, 'joined', ?, ?)
       ON DUPLICATE KEY UPDATE commitment_kind = 'joined', start_timestamp_ms = VALUES(start_timestamp_ms), end_timestamp_ms = VALUES(end_timestamp_ms)`,
      [userId, activityId, activity.start_timestamp_ms, activity.end_timestamp_ms]
    );
    await conn.execute('INSERT IGNORE INTO chat_room_members (room_id, user_id) VALUES (?, ?)', [
      activityId,
      userId,
    ]);

    const pill = await insertSystemMessageTx(conn, {
      roomId: activityId,
      eventType: 'user_joined',
      targetUserId: userId,
      actorName: userName,
      textContent: `${userName} joined the group`,
    });

    const [updated] = await conn.execute('SELECT * FROM activities WHERE id = ?', [activityId]);
    return {
      alreadyJoined: false,
      waitlisted: false,
      activity: serializeActivity(updated[0], { membershipStatus: 'joined' }),
      pill,
    };
  });

  if (txRes.pill) {
    emitToRoom(activityId, 'message:new', txRes.pill);
    emitToRoom(activityId, 'activity:updated', {
      activityId,
      status: txRes.activity.status,
      joinedPlayers: txRes.activity.joinedPlayers,
    });
  }

  return txRes;
}

async function requestJoinActivity(userId, activityId, { viaShareLink = false } = {}) {
  const nowMs = Date.now();
  const txRes = await withTransaction(async (conn) => {
    const [actRows] = await conn.execute('SELECT * FROM activities WHERE id = ? FOR UPDATE', [activityId]);
    if (actRows.length === 0) {
      throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'Activity not found');
    }
    const activity = actRows[0];
    if (activity.status !== 'scheduled' && activity.status !== 'live') {
      throw new AppError(400, 'ACTIVITY_NOT_ACTIVE', `Cannot request to join activity in status ${activity.status}`);
    }
    if (Number(activity.end_timestamp_ms) <= nowMs) {
      throw new AppError(400, 'ACTIVITY_EXPIRED', 'Activity has already ended');
    }

    const [existingPart] = await conn.execute(
      'SELECT 1 FROM activity_participants WHERE activity_id = ? AND user_id = ? LIMIT 1',
      [activityId, userId]
    );
    if (existingPart.length > 0) {
      throw new AppError(409, 'ALREADY_JOINED', 'You are already a participant in this activity');
    }

    if (activity.joined_players >= activity.total_players) {
      throw new AppError(409, 'ACTIVITY_FULL', 'Activity has reached maximum player capacity');
    }

    await checkScheduleOverlapTx(conn, userId, {
      startMs: Number(activity.start_timestamp_ms),
      endMs: Number(activity.end_timestamp_ms),
      excludeActivityId: activityId,
      nowMs,
    });

    await conn.execute(
      `INSERT INTO activity_requests (activity_id, user_id, status, via_share_link)
       VALUES (?, ?, 'pending', ?)
       ON DUPLICATE KEY UPDATE
         status = 'pending',
         via_share_link = GREATEST(via_share_link, VALUES(via_share_link)),
         requested_at = CURRENT_TIMESTAMP(3)`,
      [activityId, userId, viaShareLink ? 1 : 0]
    );

    await conn.execute(
      `INSERT INTO user_schedule_commitments (user_id, activity_id, commitment_kind, start_timestamp_ms, end_timestamp_ms)
       VALUES (?, ?, 'pending_request', ?, ?)
       ON DUPLICATE KEY UPDATE
         commitment_kind = 'pending_request',
         start_timestamp_ms = VALUES(start_timestamp_ms),
         end_timestamp_ms = VALUES(end_timestamp_ms)`,
      [userId, activityId, activity.start_timestamp_ms, activity.end_timestamp_ms]
    );

    const [userRows] = await conn.execute('SELECT * FROM users WHERE id = ? LIMIT 1', [userId]);
    const requester = userRows[0];

    return {
      activity: serializeActivity(activity, { membershipStatus: 'pending' }),
      requesterName: formatDisplayName(requester),
      requesterPhotoUrl: requester.photo_url,
    };
  });

  await sendNotification({
    recipientId: txRes.activity.hostId,
    type: 'join_request',
    title: `${txRes.requesterName} requested to join`,
    body: txRes.activity.title,
    relatedActivityId: activityId,
    relatedUserId: userId,
    actionType: 'JOIN_REQUEST_APPROVAL',
    senderId: userId,
    senderName: txRes.requesterName,
    senderPhotoUrl: txRes.requesterPhotoUrl,
    requestStatus: 'PENDING',
    eventKey: `join_req_${activityId}_${userId}`,
  });

  return { success: true, status: 'pending', activity: txRes.activity };
}

async function respondToJoinRequest(actorId, activityId, { targetUid, accept }) {
  const nowMs = Date.now();
  const txRes = await withTransaction(async (conn) => {
    const [actRows] = await conn.execute('SELECT * FROM activities WHERE id = ? FOR UPDATE', [activityId]);
    if (actRows.length === 0) {
      throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'Activity not found');
    }
    const activity = actRows[0];

    const [actorPart] = await conn.execute(
      'SELECT role FROM activity_participants WHERE activity_id = ? AND user_id = ? LIMIT 1',
      [activityId, actorId]
    );
    const isAuthorized =
      activity.host_id === actorId ||
      (actorPart.length > 0 && (actorPart[0].role === 'HOST' || actorPart[0].role === 'CO_HOST'));
    if (!isAuthorized) {
      throw new AppError(403, 'FORBIDDEN', 'Only host or co-host can approve or decline join requests');
    }

    const [reqRows] = await conn.execute(
      'SELECT * FROM activity_requests WHERE activity_id = ? AND user_id = ? FOR UPDATE',
      [activityId, targetUid]
    );
    if (reqRows.length === 0) {
      throw new AppError(404, 'REQUEST_NOT_FOUND', 'Join request not found');
    }
    if (reqRows[0].status !== 'pending') {
      throw new AppError(400, 'REQUEST_ALREADY_HANDLED', `Request is already ${reqRows[0].status}`);
    }

    if (!accept) {
      await conn.execute(
        `UPDATE activity_requests SET status = 'rejected' WHERE activity_id = ? AND user_id = ?`,
        [activityId, targetUid]
      );
      await conn.execute(
        `DELETE FROM user_schedule_commitments
         WHERE user_id = ? AND activity_id = ? AND commitment_kind = 'pending_request'`,
        [targetUid, activityId]
      );
      return {
        accepted: false,
        activity: serializeActivity(activity),
        hostId: activity.host_id,
        pill: null,
      };
    }

    if (activity.status !== 'scheduled' && activity.status !== 'live') {
      throw new AppError(400, 'ACTIVITY_NOT_ACTIVE', 'Cannot accept requests for an inactive activity');
    }
    if (activity.joined_players >= activity.total_players) {
      throw new AppError(409, 'ACTIVITY_FULL', 'Activity is already full');
    }

    await checkScheduleOverlapTx(conn, targetUid, {
      startMs: Number(activity.start_timestamp_ms),
      endMs: Number(activity.end_timestamp_ms),
      excludeActivityId: activityId,
      nowMs,
    });

    const [targetUserRows] = await conn.execute('SELECT * FROM users WHERE id = ? LIMIT 1', [targetUid]);
    if (targetUserRows.length === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Target user not found');
    }
    const targetName = formatDisplayName(targetUserRows[0]);

    await conn.execute(
      `UPDATE activity_requests SET status = 'accepted' WHERE activity_id = ? AND user_id = ?`,
      [activityId, targetUid]
    );
    await conn.execute(
      `INSERT IGNORE INTO activity_participants (activity_id, user_id, role, skill_label, is_host)
       VALUES (?, ?, 'MEMBER', 'Intermediate', 0)`,
      [activityId, targetUid]
    );
    await conn.execute('UPDATE activities SET joined_players = joined_players + 1 WHERE id = ?', [activityId]);
    await conn.execute(
      `INSERT INTO user_schedule_commitments (user_id, activity_id, commitment_kind, start_timestamp_ms, end_timestamp_ms)
       VALUES (?, ?, 'joined', ?, ?)
       ON DUPLICATE KEY UPDATE commitment_kind = 'joined', start_timestamp_ms = VALUES(start_timestamp_ms), end_timestamp_ms = VALUES(end_timestamp_ms)`,
      [targetUid, activityId, activity.start_timestamp_ms, activity.end_timestamp_ms]
    );
    await conn.execute('INSERT IGNORE INTO chat_room_members (room_id, user_id) VALUES (?, ?)', [
      activityId,
      targetUid,
    ]);

    const pill = await insertSystemMessageTx(conn, {
      roomId: activityId,
      eventType: 'user_joined',
      targetUserId: targetUid,
      actorName: targetName,
      textContent: `${targetName} joined the group`,
    });

    const [updated] = await conn.execute('SELECT * FROM activities WHERE id = ?', [activityId]);
    return {
      accepted: true,
      activity: serializeActivity(updated[0]),
      hostId: activity.host_id,
      pill,
    };
  });

  await deleteNotificationByEventKey(txRes.hostId, `join_req_${activityId}_${targetUid}`);

  if (txRes.accepted) {
    if (txRes.pill) {
      emitToRoom(activityId, 'message:new', txRes.pill);
    }
    emitToRoom(activityId, 'activity:updated', {
      activityId,
      status: txRes.activity.status,
      joinedPlayers: txRes.activity.joinedPlayers,
    });
    await sendNotification({
      recipientId: targetUid,
      type: 'request_accepted',
      title: 'Join Request Approved!',
      body: `You are confirmed for ${txRes.activity.title}`,
      relatedActivityId: activityId,
      relatedChatRoomId: activityId,
      chatRoomTitle: txRes.activity.title,
      isActivityGroup: true,
      senderId: actorId,
      requestStatus: 'APPROVED',
      eventKey: `req_resp_${activityId}_${targetUid}_accepted`,
    });
  } else {
    await sendNotification({
      recipientId: targetUid,
      type: 'request_rejected',
      title: 'Join Request Declined',
      body: `Your request to join ${txRes.activity.title} was declined.`,
      relatedActivityId: activityId,
      senderId: actorId,
      requestStatus: 'DECLINED',
      eventKey: `req_resp_${activityId}_${targetUid}_rejected`,
    });
  }

  return {
    success: true,
    accepted: txRes.accepted,
    activity: txRes.activity,
  };
}

async function leaveActivity(actorId, activityId, targetUid = null) {
  const subjectUid = targetUid || actorId;
  const txRes = await withTransaction(async (conn) => {
    const [actRows] = await conn.execute('SELECT * FROM activities WHERE id = ? FOR UPDATE', [activityId]);
    if (actRows.length === 0) {
      throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'Activity not found');
    }
    const activity = actRows[0];

    if (subjectUid !== actorId) {
      const [actorPart] = await conn.execute(
        'SELECT role FROM activity_participants WHERE activity_id = ? AND user_id = ? LIMIT 1',
        [activityId, actorId]
      );
      const isAuthorized =
        activity.host_id === actorId ||
        (actorPart.length > 0 && (actorPart[0].role === 'HOST' || actorPart[0].role === 'CO_HOST'));
      if (!isAuthorized) {
        throw new AppError(403, 'FORBIDDEN', 'Only host or co-host can remove other players');
      }
    }

    if (subjectUid === activity.host_id) {
      throw new AppError(400, 'CANNOT_LEAVE_AS_HOST', 'Host cannot leave without cancelling the activity');
    }

    const [delPart] = await conn.execute(
      'DELETE FROM activity_participants WHERE activity_id = ? AND user_id = ?',
      [activityId, subjectUid]
    );
    const wasParticipant = delPart.affectedRows > 0;

    if (wasParticipant) {
      await conn.execute(
        'UPDATE activities SET joined_players = GREATEST(1, joined_players - 1) WHERE id = ?',
        [activityId]
      );
    }

    await conn.execute(
      `UPDATE activity_requests SET status = 'withdrawn'
       WHERE activity_id = ? AND user_id = ? AND status = 'pending'`,
      [activityId, subjectUid]
    );
    await conn.execute(
      'DELETE FROM activity_waitlist WHERE activity_id = ? AND user_id = ?',
      [activityId, subjectUid]
    );
    await conn.execute(
      'DELETE FROM user_schedule_commitments WHERE user_id = ? AND activity_id = ?',
      [subjectUid, activityId]
    );
    await conn.execute('DELETE FROM chat_room_members WHERE room_id = ? AND user_id = ?', [
      activityId,
      subjectUid,
    ]);

    let pill = null;
    if (wasParticipant) {
      const [userRows] = await conn.execute('SELECT * FROM users WHERE id = ? LIMIT 1', [subjectUid]);
      const subjectName = userRows.length > 0 ? formatDisplayName(userRows[0]) : 'Player';
      pill = await insertSystemMessageTx(conn, {
        roomId: activityId,
        eventType: 'user_left',
        targetUserId: subjectUid,
        actorName: subjectName,
        textContent: `${subjectName} left the group`,
      });
    }

    const [updated] = await conn.execute('SELECT * FROM activities WHERE id = ?', [activityId]);
    return {
      wasParticipant,
      activity: serializeActivity(updated[0]),
      pill,
      hostId: activity.host_id,
    };
  });

  await deleteNotificationByEventKey(txRes.hostId, `join_req_${activityId}_${subjectUid}`);

  if (txRes.pill) {
    emitToRoom(activityId, 'message:new', txRes.pill);
    emitToRoom(activityId, 'activity:updated', {
      activityId,
      status: txRes.activity.status,
      joinedPlayers: txRes.activity.joinedPlayers,
    });
  }

  return { success: true, wasParticipant: txRes.wasParticipant, activity: txRes.activity };
}

module.exports = {
  serializeActivity,
  listExploreActivities,
  listMyActivities,
  getActivityDetail,
  createActivity,
  updateActivity,
  cancelActivity,
  joinActivity,
  requestJoinActivity,
  respondToJoinRequest,
  leaveActivity,
};
