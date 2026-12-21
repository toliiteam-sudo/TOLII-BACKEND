const express = require('express');
const { z } = require('zod');
const { getPool, withTransaction } = require('../../config/db');
const { verifyJwt } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const { serializeUser, getUserInterests } = require('../auth/authService');
const { formatTimeAgo } = require('../../utils/time');

const router = express.Router();

const USERNAME_REGEX = /^[a-z0-9_.]{3,20}$/;

function normalizeUsername(raw) {
  return String(raw || '').trim().toLowerCase();
}

router.get(
  '/username-available',
  verifyJwt,
  validate({
    query: z.object({
      username: z.string().min(1).max(40),
    }),
  }),
  asyncHandler(async (req, res) => {
    const normalized = normalizeUsername(req.query.username);
    if (!USERNAME_REGEX.test(normalized)) {
      return res.json({
        success: true,
        available: false,
        normalizedUsername: normalized,
        reason: 'Username must be 3-20 characters using lowercase letters, numbers, underscores, or dots.',
      });
    }

    const [rows] = await getPool().execute(
      'SELECT id FROM users WHERE normalized_username = ? AND id <> ? LIMIT 1',
      [normalized, req.user.id]
    );
    return res.json({
      success: true,
      available: rows.length === 0,
      normalizedUsername: normalized,
    });
  })
);

router.get(
  '/me',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const [rows] = await pool.execute('SELECT * FROM users WHERE id = ? LIMIT 1', [req.user.id]);
    if (rows.length === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
    }
    const interests = await getUserInterests(pool, req.user.id);
    res.json({
      success: true,
      user: serializeUser(rows[0], interests),
    });
  })
);

router.patch(
  '/me',
  verifyJwt,
  validate({
    body: z.object({
      firstName: z.string().trim().min(1).max(80).optional(),
      lastName: z.string().trim().max(80).optional(),
      username: z.string().trim().min(3).max(20).optional(),
      photoUrl: z
        .preprocess((v) => (v === '' ? null : v), z.string().url().max(512).nullable())
        .optional(),
      phoneNumber: z.string().trim().max(24).nullable().optional(),
      gender: z.enum(['Male', 'Female', 'Other', 'Prefer not to say']).nullable().optional(),
      selectedState: z.string().trim().max(80).nullable().optional(),
      selectedCity: z.string().trim().min(1).max(80).optional(),
      areaLocality: z.string().trim().max(160).nullable().optional(),
      streetAddress: z.string().trim().max(255).nullable().optional(),
      pincode: z.string().trim().max(16).nullable().optional(),
      landmark: z.string().trim().max(160).nullable().optional(),
      locationSummary: z.string().trim().max(255).optional(),
      latitude: z.number().min(-90).max(90).nullable().optional(),
      longitude: z.number().min(-180).max(180).nullable().optional(),
      interests: z.array(z.string().min(1)).optional(),
      isProfileComplete: z.boolean().optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const body = req.body;

    const updated = await withTransaction(async (conn) => {
      const [rows] = await conn.execute('SELECT * FROM users WHERE id = ? FOR UPDATE', [req.user.id]);
      if (rows.length === 0) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
      }

      let usernameVal = rows[0].username;
      let normalizedVal = rows[0].normalized_username;

      if (body.username !== undefined) {
        const candidateNorm = normalizeUsername(body.username);
        if (!USERNAME_REGEX.test(candidateNorm)) {
          throw new AppError(
            400,
            'INVALID_USERNAME',
            'Username must be 3-20 characters (lowercase letters, numbers, underscores, or dots)'
          );
        }
        const [dup] = await conn.execute(
          'SELECT id FROM users WHERE normalized_username = ? AND id <> ? FOR UPDATE',
          [candidateNorm, req.user.id]
        );
        if (dup.length > 0) {
          throw new AppError(409, 'USERNAME_TAKEN', 'Username is already taken');
        }
        usernameVal = body.username.trim();
        normalizedVal = candidateNorm;
      }

      const fields = [];
      const params = [];
      const assign = (col, val) => {
        fields.push(`${col} = ?`);
        params.push(val);
      };

      if (body.firstName !== undefined) assign('first_name', body.firstName);
      if (body.lastName !== undefined) assign('last_name', body.lastName);
      if (body.username !== undefined) {
        assign('username', usernameVal);
        assign('normalized_username', normalizedVal);
      }
      if (body.photoUrl !== undefined) assign('photo_url', body.photoUrl);
      if (body.phoneNumber !== undefined) assign('phone_number', body.phoneNumber);
      if (body.gender !== undefined) assign('gender', body.gender);
      if (body.selectedState !== undefined) assign('selected_state', body.selectedState);
      if (body.selectedCity !== undefined) assign('selected_city', body.selectedCity);
      if (body.areaLocality !== undefined) assign('area_locality', body.areaLocality);
      if (body.streetAddress !== undefined) assign('street_address', body.streetAddress);
      if (body.pincode !== undefined) assign('pincode', body.pincode);
      if (body.landmark !== undefined) assign('landmark', body.landmark);
      if (body.locationSummary !== undefined) assign('location_summary', body.locationSummary);
      if (body.latitude !== undefined) assign('latitude', body.latitude);
      if (body.longitude !== undefined) assign('longitude', body.longitude);
      if (body.isProfileComplete !== undefined) {
        if (body.isProfileComplete && !normalizedVal) {
          throw new AppError(400, 'USERNAME_REQUIRED', 'Username is required to complete profile');
        }
        assign('is_profile_complete', body.isProfileComplete ? 1 : 0);
      }

      if (fields.length > 0) {
        params.push(req.user.id);
        await conn.execute(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, params);
      }

      if (Array.isArray(body.interests)) {
        await conn.execute('DELETE FROM user_interests WHERE user_id = ?', [req.user.id]);
        if (body.interests.length > 0) {
          const lowered = body.interests.map((v) => String(v).trim().toLowerCase());
          const placeholders = lowered.map(() => '?').join(',');
          const [matchedSports] = await conn.execute(
            `SELECT id FROM sports_categories
             WHERE LOWER(id) IN (${placeholders})
                OR LOWER(slug) IN (${placeholders})
                OR LOWER(name) IN (${placeholders})`,
            [...lowered, ...lowered, ...lowered]
          );
          for (const s of matchedSports) {
            await conn.execute(
              'INSERT IGNORE INTO user_interests (user_id, sport_id) VALUES (?, ?)',
              [req.user.id, s.id]
            );
          }
        }
      }

      const [refreshed] = await conn.execute('SELECT * FROM users WHERE id = ?', [req.user.id]);
      const interests = await getUserInterests(conn, req.user.id);
      return serializeUser(refreshed[0], interests);
    });

    res.json({ success: true, user: updated });
  })
);

router.delete(
  '/me',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const nowMs = Date.now();

    await withTransaction(async (conn) => {
      const [activeHosted] = await conn.execute(
        `SELECT id, title FROM activities
         WHERE host_id = ? AND status IN ('scheduled', 'live') AND end_timestamp_ms > ?
         FOR UPDATE`,
        [req.user.id, nowMs]
      );
      if (activeHosted.length > 0) {
        throw new AppError(
          409,
          'ACTIVE_HOSTED_ACTIVITIES',
          'You have active future hosted activities. Please cancel them before deleting your account.'
        );
      }

      const [activeBookings] = await conn.execute(
        `SELECT id FROM bookings
         WHERE user_id = ? AND booking_status = 'CONFIRMED' AND end_timestamp_ms > ?
         FOR UPDATE`,
        [req.user.id, nowMs]
      );
      if (activeBookings.length > 0) {
        throw new AppError(
          409,
          'ACTIVE_CONFIRMED_BOOKINGS',
          'You have upcoming confirmed venue bookings. Please cancel them before deleting your account.'
        );
      }

      const [joinedActs] = await conn.execute(
        `SELECT a.id FROM activity_participants ap
         JOIN activities a ON a.id = ap.activity_id
         WHERE ap.user_id = ? AND ap.is_host = 0 AND a.status IN ('scheduled', 'live') AND a.end_timestamp_ms > ?`,
        [req.user.id, nowMs]
      );
      for (const act of joinedActs) {
        await conn.execute('DELETE FROM activity_participants WHERE activity_id = ? AND user_id = ?', [
          act.id,
          req.user.id,
        ]);
        await conn.execute(
          'UPDATE activities SET joined_players = GREATEST(1, joined_players - 1) WHERE id = ?',
          [act.id]
        );
        await conn.execute('DELETE FROM chat_room_members WHERE room_id = ? AND user_id = ?', [
          act.id,
          req.user.id,
        ]);
      }

      await conn.execute('DELETE FROM user_schedule_commitments WHERE user_id = ?', [req.user.id]);
      await conn.execute('DELETE FROM activity_requests WHERE user_id = ?', [req.user.id]);
      await conn.execute('DELETE FROM activity_waitlist WHERE user_id = ?', [req.user.id]);
      await conn.execute('DELETE FROM community_members WHERE user_id = ?', [req.user.id]);
      await conn.execute('DELETE FROM chat_room_members WHERE user_id = ?', [req.user.id]);
      await conn.execute('DELETE FROM user_fcm_tokens WHERE user_id = ?', [req.user.id]);
      await conn.execute('UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP(3) WHERE user_id = ?', [
        req.user.id,
      ]);

      const anonymizedEmail = `deleted_${req.user.id}@deleted.tolii.local`;
      await conn.execute(
        `UPDATE users
         SET email = ?,
             firebase_uid = NULL,
             phone_number = NULL,
             first_name = 'Deleted',
             last_name = 'User',
             username = NULL,
             normalized_username = NULL,
             photo_url = NULL,
             is_profile_complete = 0,
             is_active = 0
         WHERE id = ?`,
        [anonymizedEmail, req.user.id]
      );
    });

    res.json({ success: true, message: 'Account deleted and anonymized successfully' });
  })
);

router.post(
  '/me/fitness-sync',
  verifyJwt,
  validate({
    body: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      steps: z.number().int().min(0).max(200000),
      calories: z.number().int().min(0).max(20000),
      distanceKm: z.number().min(0).max(500),
      source: z.enum(['health_connect', 'google_fit', 'apple_health']).default('health_connect'),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { date, steps, calories, distanceKm, source } = req.body;
    await getPool().execute(
      `INSERT INTO user_daily_fitness (user_id, activity_date, steps, calories, distance_km, source)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         steps = VALUES(steps),
         calories = VALUES(calories),
         distance_km = VALUES(distance_km),
         source = VALUES(source)`,
      [req.user.id, date, steps, calories, distanceKm, source]
    );
    res.json({ success: true });
  })
);

router.get(
  '/me/activity-summary',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const userId = req.user.id;
    const nowMs = Date.now();

    const [[hostedStats]] = await pool.execute(
      `SELECT COUNT(*) AS cnt FROM activities WHERE host_id = ? AND status <> 'cancelled'`,
      [userId]
    );
    const [[joinedStats]] = await pool.execute(
      `SELECT COUNT(*) AS cnt FROM activity_participants ap
       JOIN activities a ON a.id = ap.activity_id
       WHERE ap.user_id = ? AND a.status <> 'cancelled'`,
      [userId]
    );
    const [[bookingStats]] = await pool.execute(
      `SELECT COUNT(*) AS cnt FROM bookings WHERE user_id = ? AND booking_status IN ('CONFIRMED', 'COMPLETED')`,
      [userId]
    );
    const [[fitnessStats]] = await pool.execute(
      `SELECT COALESCE(SUM(steps), 0) AS totalSteps, COALESCE(SUM(calories), 0) AS totalCalories
       FROM user_daily_fitness
       WHERE user_id = ? AND activity_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)`,
      [userId]
    );

    const gamesHostedCount = Number(hostedStats.cnt || 0);
    const gamesPlayedCount = Number(joinedStats.cnt || 0);
    const bookingsCount = Number(bookingStats.cnt || 0);
    const fitnessScore = Math.min(20, Math.floor(Number(fitnessStats.totalSteps || 0) / 10000));

    const totalPoints = gamesHostedCount * 12 + gamesPlayedCount * 8 + bookingsCount * 6 + fitnessScore;
    const progressFactor = Math.min(1, Number((totalPoints / 100).toFixed(2)));
    let activeLevel = 'Starter';
    if (totalPoints >= 80) activeLevel = 'Pro Athlete';
    else if (totalPoints >= 45) activeLevel = 'Active';
    else if (totalPoints >= 15) activeLevel = 'Rising';

    const [recentActivities] = await pool.execute(
      `SELECT a.id, a.title, a.sport_category, a.status, a.end_timestamp_ms, ap.is_host, ap.joined_at
       FROM activity_participants ap
       JOIN activities a ON a.id = ap.activity_id
       WHERE ap.user_id = ? AND a.status <> 'cancelled'
       ORDER BY ap.joined_at DESC
       LIMIT 10`,
      [userId]
    );

    const [recentBookings] = await pool.execute(
      `SELECT id, venue_name, sport_name, booking_date, start_time, created_at
       FROM bookings
       WHERE user_id = ? AND booking_status IN ('CONFIRMED', 'COMPLETED')
       ORDER BY created_at DESC
       LIMIT 5`,
      [userId]
    );

    const [recentCommunities] = await pool.execute(
      `SELECT c.id, c.title, c.icon_key, cm.joined_at
       FROM community_members cm
       JOIN communities c ON c.id = cm.community_id
       WHERE cm.user_id = ?
       ORDER BY cm.joined_at DESC
       LIMIT 5`,
      [userId]
    );

    const feed = [];
    for (const a of recentActivities) {
      const ts = new Date(a.joined_at).getTime();
      const verb = a.is_host
        ? `Hosted ${a.title}`
        : Number(a.end_timestamp_ms) <= nowMs
        ? `Played ${a.title}`
        : `Joined ${a.title}`;
      feed.push({
        id: `act_${a.id}`,
        title: verb,
        timeAgoLabel: formatTimeAgo(ts),
        category: 'activity',
        iconKey: a.sport_category || 'sports',
        createdAtMs: ts,
      });
    }

    for (const b of recentBookings) {
      const ts = new Date(b.created_at).getTime();
      feed.push({
        id: `bk_${b.id}`,
        title: `Booked ${b.sport_name} at ${b.venue_name}`,
        timeAgoLabel: formatTimeAgo(ts),
        category: 'booking',
        iconKey: 'venue',
        createdAtMs: ts,
      });
    }

    for (const c of recentCommunities) {
      const ts = new Date(c.joined_at).getTime();
      feed.push({
        id: `comm_${c.id}`,
        title: `Joined ${c.title} community`,
        timeAgoLabel: formatTimeAgo(ts),
        category: 'community',
        iconKey: c.icon_key || 'groups',
        createdAtMs: ts,
      });
    }

    feed.sort((x, y) => y.createdAtMs - x.createdAtMs);

    res.json({
      success: true,
      activeLevel,
      progressFactor,
      gamesPlayedCount,
      gamesHostedCount,
      bookingsCount,
      recentFeed: feed.slice(0, 15),
    });
  })
);

module.exports = router;
