const express = require('express');
const { z } = require('zod');
const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../../config/db');
const { verifyJwt } = require('../../middleware/auth');
const { requireAdmin } = require('../../middleware/adminAuth');
const { validate } = require('../../middleware/validate');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const { parseTimeToMinutes } = require('../../utils/time');
const { parseJsonField } = require('../../utils/json');

const router = express.Router();

const safeHttpUrl = z
  .string()
  .max(512)
  .refine(
    (val) => {
      try {
        const u = new URL(val);
        return u.protocol === 'https:' || u.protocol === 'http:';
      } catch {
        return false;
      }
    },
    { message: 'URL must use http:// or https://' }
  );

const hexColor = z.string().regex(/^#[0-9A-Fa-f]{3,8}$/, 'Must be a valid hex color');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');

function logAdminAction(req, action, target = null) {
  console.info(
    JSON.stringify({
      event: 'admin_audit',
      at: new Date().toISOString(),
      adminId: req.user?.id || null,
      method: req.method,
      path: req.originalUrl,
      action,
      target,
      ip: req.ip,
    })
  );
}

router.use(verifyJwt, requireAdmin);

// Dashboard KPIs (read-only aggregate over existing schema)
router.get(
  '/dashboard',
  asyncHandler(async (_req, res) => {
    const pool = getPool();
    const [[usersRow]] = await pool.execute('SELECT COUNT(*) AS total FROM users WHERE is_active = 1');
    const [[venuesRow]] = await pool.execute('SELECT COUNT(*) AS total FROM venues WHERE is_active = 1');
    const [[bookingsRow]] = await pool.execute(
      `SELECT
         COUNT(*) AS totalBookings,
         SUM(CASE WHEN booking_status IN ('CONFIRMED', 'COMPLETED') THEN 1 ELSE 0 END) AS confirmedBookings,
         COALESCE(SUM(CASE WHEN booking_status IN ('CONFIRMED', 'COMPLETED') THEN final_amount_paise ELSE 0 END), 0) AS revenuePaise,
         SUM(CASE WHEN booking_status IN ('REFUND_PENDING', 'CONFLICT_REFUND_PENDING') THEN 1 ELSE 0 END) AS pendingRefunds
       FROM bookings`
    );
    const [[activitiesRow]] = await pool.execute(
      `SELECT
         SUM(CASE WHEN status IN ('scheduled', 'live') THEN 1 ELSE 0 END) AS activeActivities,
         SUM(CASE WHEN status = 'live' THEN 1 ELSE 0 END) AS liveActivities,
         SUM(CASE WHEN status = 'scheduled' THEN 1 ELSE 0 END) AS upcomingActivities,
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completedActivities
       FROM activities`
    );

    res.json({
      success: true,
      data: {
        totalUsers: Number(usersRow.total || 0),
        activeVenues: Number(venuesRow.total || 0),
        totalBookings: Number(bookingsRow.totalBookings || 0),
        confirmedBookings: Number(bookingsRow.confirmedBookings || 0),
        totalBookingRevenuePaise: Number(bookingsRow.revenuePaise || 0),
        pendingRefunds: Number(bookingsRow.pendingRefunds || 0),
        activeActivities: Number(activitiesRow.activeActivities || 0),
        liveActivities: Number(activitiesRow.liveActivities || 0),
        upcomingActivities: Number(activitiesRow.upcomingActivities || 0),
        completedActivities: Number(activitiesRow.completedActivities || 0),
      },
    });
  })
);

// Users management
router.get(
  '/users',
  asyncHandler(async (req, res) => {
    const search = String(req.query.search || '').trim().toLowerCase();
    const roleFilter = String(req.query.role || '').trim();
    const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '25', 10) || 25));
    const offset = (page - 1) * limit;

    const where = [];
    const params = [];
    if (search) {
      const q = `%${search}%`;
      where.push(
        '(LOWER(email) LIKE ? OR LOWER(first_name) LIKE ? OR LOWER(last_name) LIKE ? OR LOWER(username) LIKE ? OR phone_number LIKE ?)'
      );
      params.push(q, q, q, q, q);
    }
    if (roleFilter && ['user', 'venue_partner', 'admin'].includes(roleFilter)) {
      where.push('role = ?');
      params.push(roleFilter);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const pool = getPool();
    const [[countRow]] = await pool.execute(`SELECT COUNT(*) AS total FROM users ${whereSql}`, params);
    const [rows] = await pool.execute(
      `SELECT id, email, phone_number, is_email_verified, is_phone_verified, auth_provider, role,
              first_name, last_name, username, photo_url, selected_city, is_profile_complete, is_active, created_at
       FROM users ${whereSql}
       ORDER BY created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    res.json({
      success: true,
      total: Number(countRow.total || 0),
      page,
      limit,
      users: rows.map((r) => ({
        id: r.id,
        email: r.email,
        phoneNumber: r.phone_number,
        isEmailVerified: Boolean(r.is_email_verified),
        isPhoneVerified: Boolean(r.is_phone_verified),
        authProvider: r.auth_provider,
        role: r.role,
        firstName: r.first_name,
        lastName: r.last_name,
        username: r.username,
        photoUrl: r.photo_url,
        selectedCity: r.selected_city,
        isProfileComplete: Boolean(r.is_profile_complete),
        isActive: Boolean(r.is_active),
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
      })),
    });
  })
);

router.get(
  '/users/:userId',
  asyncHandler(async (req, res) => {
    const [rows] = await getPool().execute(
      `SELECT id, email, phone_number, is_email_verified, is_phone_verified, auth_provider, role,
              first_name, last_name, username, photo_url, gender, selected_state, selected_city,
              is_profile_complete, is_active, created_at, updated_at
       FROM users WHERE id = ? LIMIT 1`,
      [req.params.userId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
    }
    const r = rows[0];
    res.json({
      success: true,
      user: {
        id: r.id,
        email: r.email,
        phoneNumber: r.phone_number,
        isEmailVerified: Boolean(r.is_email_verified),
        isPhoneVerified: Boolean(r.is_phone_verified),
        authProvider: r.auth_provider,
        role: r.role,
        firstName: r.first_name,
        lastName: r.last_name,
        username: r.username,
        photoUrl: r.photo_url,
        gender: r.gender,
        selectedState: r.selected_state,
        selectedCity: r.selected_city,
        isProfileComplete: Boolean(r.is_profile_complete),
        isActive: Boolean(r.is_active),
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
        updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at,
      },
    });
  })
);

router.patch(
  '/users/:userId',
  validate({
    body: z
      .object({
        isActive: z.boolean().optional(),
        role: z.enum(['user', 'venue_partner', 'admin']).optional(),
      })
      .refine((v) => v.isActive !== undefined || v.role !== undefined, {
        message: 'Provide at least one field to update',
      }),
  }),
  asyncHandler(async (req, res) => {
    const targetId = req.params.userId;
    if (targetId === req.user.id) {
      if (req.body.isActive === false) {
        throw new AppError(400, 'SELF_DEACTIVATE_BLOCKED', 'Admins cannot deactivate their own account');
      }
      if (req.body.role && req.body.role !== 'admin') {
        throw new AppError(400, 'SELF_DEMOTE_BLOCKED', 'Admins cannot remove their own admin role');
      }
    }

    const fields = [];
    const params = [];
    if (req.body.isActive !== undefined) {
      fields.push('is_active = ?');
      params.push(req.body.isActive ? 1 : 0);
    }
    if (req.body.role !== undefined) {
      fields.push('role = ?');
      params.push(req.body.role);
    }
    params.push(targetId);

    await withTransaction(async (conn) => {
      const [result] = await conn.execute(
        `UPDATE users SET ${fields.join(', ')} WHERE id = ?`,
        params
      );
      if (result.affectedRows === 0) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
      }
      if (req.body.isActive === false) {
        await conn.execute(
          'UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP(3) WHERE user_id = ? AND revoked_at IS NULL',
          [targetId]
        );
      }
    });

    logAdminAction(req, 'update_user', { targetId, ...req.body });
    res.json({ success: true });
  })
);

// Bookings listing (read-only)
router.get(
  '/bookings',
  asyncHandler(async (req, res) => {
    const status = String(req.query.status || '').trim().toUpperCase();
    const venueId = String(req.query.venueId || '').trim();
    const date = String(req.query.date || '').trim();
    const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '25', 10) || 25));
    const offset = (page - 1) * limit;

    const allowedStatuses = new Set([
      'PENDING',
      'HELD',
      'CONFIRMED',
      'COMPLETED',
      'CANCELLED',
      'REFUND_PENDING',
      'REFUNDED',
      'CONFLICT_REFUND_PENDING',
      'PAYMENT_FAILED',
    ]);
    const where = [];
    const params = [];
    if (status && allowedStatuses.has(status)) {
      where.push('b.booking_status = ?');
      params.push(status);
    }
    if (venueId) {
      where.push('b.venue_id = ?');
      params.push(venueId);
    }
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      where.push('b.booking_date = ?');
      params.push(date);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const pool = getPool();
    const [[countRow]] = await pool.execute(`SELECT COUNT(*) AS total FROM bookings b ${whereSql}`, params);
    const [rows] = await pool.execute(
      `SELECT b.id, b.user_id, b.venue_id, b.venue_name, b.court_id, b.court_name, b.sport_name,
              b.booking_date, b.start_time, b.end_time, b.duration_minutes,
              b.amount_paise, b.discount_paise, b.final_amount_paise, b.booking_status,
              b.payment_status, b.refund_amount_paise, b.refund_status, b.created_at,
              u.email AS user_email, u.first_name AS user_first_name, u.last_name AS user_last_name
       FROM bookings b
       LEFT JOIN users u ON u.id = b.user_id
       ${whereSql}
       ORDER BY b.created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    res.json({
      success: true,
      total: Number(countRow.total || 0),
      page,
      limit,
      bookings: rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        userEmail: r.user_email,
        userName: `${r.user_first_name || ''} ${r.user_last_name || ''}`.trim() || r.user_email || r.user_id,
        venueId: r.venue_id,
        venueName: r.venue_name,
        courtId: r.court_id,
        courtName: r.court_name,
        sportName: r.sport_name,
        bookingDate:
          r.booking_date instanceof Date ? r.booking_date.toISOString().slice(0, 10) : String(r.booking_date).slice(0, 10),
        startTime: r.start_time,
        endTime: r.end_time,
        durationMinutes: r.duration_minutes,
        amountPaise: r.amount_paise,
        discountPaise: r.discount_paise,
        finalAmountPaise: r.final_amount_paise,
        bookingStatus: r.booking_status,
        paymentStatus: r.payment_status,
        refundAmountPaise: r.refund_amount_paise,
        refundStatus: r.refund_status,
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
      })),
    });
  })
);

// Activities listing (read-only)
router.get(
  '/activities',
  asyncHandler(async (req, res) => {
    const status = String(req.query.status || '').trim().toLowerCase();
    const city = String(req.query.city || '').trim();
    const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '25', 10) || 25));
    const offset = (page - 1) * limit;

    const where = [];
    const params = [];
    if (status && ['scheduled', 'live', 'completed', 'cancelled', 'expired'].includes(status)) {
      where.push('a.status = ?');
      params.push(status);
    }
    if (city) {
      where.push('LOWER(a.city) = LOWER(?)');
      params.push(city);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const pool = getPool();
    const [[countRow]] = await pool.execute(`SELECT COUNT(*) AS total FROM activities a ${whereSql}`, params);
    const [rows] = await pool.execute(
      `SELECT a.id, a.host_id, a.title, a.sport_category, a.skill_level, a.joined_players, a.total_players,
              a.price_per_person, a.venue_name, a.city, a.start_timestamp_ms, a.end_timestamp_ms,
              a.duration_minutes, a.status, a.is_private, a.created_at,
              u.first_name AS host_first_name, u.last_name AS host_last_name, u.email AS host_email
       FROM activities a
       LEFT JOIN users u ON u.id = a.host_id
       ${whereSql}
       ORDER BY a.start_timestamp_ms DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    res.json({
      success: true,
      total: Number(countRow.total || 0),
      page,
      limit,
      activities: rows.map((r) => ({
        id: r.id,
        hostId: r.host_id,
        hostName: `${r.host_first_name || ''} ${r.host_last_name || ''}`.trim() || r.host_email || r.host_id,
        title: r.title,
        sportCategory: r.sport_category,
        skillLevel: r.skill_level,
        joinedPlayers: r.joined_players,
        totalPlayers: r.total_players,
        pricePerPerson: r.price_per_person,
        venueName: r.venue_name,
        city: r.city,
        startTimestampMs: Number(r.start_timestamp_ms),
        endTimestampMs: Number(r.end_timestamp_ms),
        durationMinutes: r.duration_minutes,
        status: r.status,
        isPrivate: Boolean(r.is_private),
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
      })),
    });
  })
);

// Venue schedule (holidays + blocks)
router.get(
  '/venues/:venueId/schedule',
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const [venues] = await pool.execute('SELECT id FROM venues WHERE id = ? LIMIT 1', [req.params.venueId]);
    if (venues.length === 0) {
      throw new AppError(404, 'VENUE_NOT_FOUND', 'Venue not found');
    }
    const [holidays] = await pool.execute(
      `SELECT id, holiday_date, reason FROM venue_holidays WHERE venue_id = ? ORDER BY holiday_date ASC`,
      [req.params.venueId]
    );
    const [blocks] = await pool.execute(
      `SELECT id, court_id, block_date, start_time, end_time, reason
       FROM venue_blocked_intervals WHERE venue_id = ? ORDER BY block_date ASC, start_minute ASC`,
      [req.params.venueId]
    );
    res.json({
      success: true,
      holidays: holidays.map((h) => ({
        id: h.id,
        date:
          h.holiday_date instanceof Date ? h.holiday_date.toISOString().slice(0, 10) : String(h.holiday_date).slice(0, 10),
        reason: h.reason,
      })),
      blocks: blocks.map((b) => ({
        id: b.id,
        courtId: b.court_id,
        date:
          b.block_date instanceof Date ? b.block_date.toISOString().slice(0, 10) : String(b.block_date).slice(0, 10),
        startTime: b.start_time,
        endTime: b.end_time,
        reason: b.reason,
      })),
    });
  })
);

// Admin Coupons listing (includes inactive + limits)
router.get(
  '/coupons',
  asyncHandler(async (_req, res) => {
    const [rows] = await getPool().execute('SELECT * FROM coupons ORDER BY is_active DESC, code ASC');
    res.json({
      success: true,
      coupons: rows.map((c) => ({
        code: c.code,
        title: c.title,
        description: c.description,
        discountType: c.discount_type,
        discountValue: c.discount_value,
        minBookingPaise: c.min_booking_paise,
        maxDiscountPaise: c.max_discount_paise,
        maxUsesPerUser: c.max_uses_per_user,
        maxTotalUses: c.max_total_uses,
        currentTotalUses: c.current_total_uses,
        applicableVenueIds: parseJsonField(c.applicable_venue_ids, null),
        applicableSports: parseJsonField(c.applicable_sports, null),
        isActive: Boolean(c.is_active),
      })),
    });
  })
);

// Admin Banners listing (includes inactive)
router.get(
  '/banners',
  asyncHandler(async (_req, res) => {
    const [rows] = await getPool().execute('SELECT * FROM banners ORDER BY sort_order ASC, created_at DESC');
    res.json({
      success: true,
      banners: rows.map((b) => ({
        id: b.id,
        badge: b.badge,
        title: b.title,
        subtitle: b.subtitle,
        gradientStartHex: b.gradient_start_hex,
        gradientEndHex: b.gradient_end_hex,
        imageKey: b.image_key,
        imageUrl: b.image_url,
        ctaRoute: b.cta_route,
        sortOrder: b.sort_order,
        isActive: Boolean(b.is_active),
      })),
    });
  })
);

// Venues & Courts
router.post(
  '/venues',
  validate({
    body: z.object({
      id: z.string().min(2).max(36).optional(),
      name: z.string().min(2).max(160),
      address: z.string().min(2).max(255),
      city: z.string().min(2).max(80),
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      supportedSports: z.array(z.string().min(1)).min(1),
      imageUrls: z.array(safeHttpUrl).default([]),
      facilities: z.array(z.string().max(100)).default([]),
      operatingHours: z.string().max(64).default('06:00 AM - 11:00 PM'),
      openMinute: z.number().int().min(0).max(1439).default(360),
      closeMinute: z.number().int().min(1).max(1440).default(1380),
      rules: z.array(z.string().max(255)).default([]),
      cancellationPolicy: z.string().max(2000).default('Standard cancellation policy applies.'),
      startingPricePaise: z.number().int().min(0).default(60000),
      timezone: z.string().max(64).default('Asia/Kolkata'),
      utcOffsetMinutes: z.number().int().min(-720).max(840).default(330),
      isPopular: z.boolean().default(false),
    }),
  }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    if (b.closeMinute <= b.openMinute) {
      throw new AppError(400, 'INVALID_HOURS', 'closeMinute must be greater than openMinute');
    }
    const id = b.id || `venue_${uuidv4().slice(0, 12)}`;
    await getPool().execute(
      `INSERT INTO venues (
         id, name, address, city, latitude, longitude, supported_sports, image_urls,
         facilities, operating_hours, open_minute, close_minute, rules, cancellation_policy,
         starting_price_paise, timezone, utc_offset_minutes, is_popular, is_active
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE
         name = VALUES(name), address = VALUES(address), city = VALUES(city),
         latitude = VALUES(latitude), longitude = VALUES(longitude),
         supported_sports = VALUES(supported_sports), image_urls = VALUES(image_urls),
         facilities = VALUES(facilities), operating_hours = VALUES(operating_hours),
         open_minute = VALUES(open_minute), close_minute = VALUES(close_minute),
         rules = VALUES(rules), cancellation_policy = VALUES(cancellation_policy),
         starting_price_paise = VALUES(starting_price_paise), is_popular = VALUES(is_popular)`,
      [
        id, b.name, b.address, b.city, b.latitude, b.longitude,
        JSON.stringify(b.supportedSports), JSON.stringify(b.imageUrls),
        JSON.stringify(b.facilities), b.operatingHours, b.openMinute, b.closeMinute,
        JSON.stringify(b.rules), b.cancellationPolicy, b.startingPricePaise,
        b.timezone, b.utcOffsetMinutes, b.isPopular ? 1 : 0,
      ]
    );
    logAdminAction(req, 'upsert_venue', id);
    res.status(201).json({ success: true, venueId: id });
  })
);

router.post(
  '/venues/:venueId/courts',
  validate({
    body: z.object({
      id: z.string().min(2).max(36).optional(),
      name: z.string().min(2).max(140),
      sportName: z.string().min(2).max(80),
      capacity: z.number().int().min(1).max(200).default(10),
      surfaceType: z.string().max(80).default('Turf'),
      hourlyRatePaise: z.number().int().min(0),
      minBookingMinutes: z.number().int().min(30).max(480).default(30),
    }),
  }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const id = b.id || `court_${uuidv4().slice(0, 12)}`;
    await getPool().execute(
      `INSERT INTO venue_courts (id, venue_id, name, sport_name, capacity, surface_type, hourly_rate_paise, min_booking_minutes, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [id, req.params.venueId, b.name, b.sportName, b.capacity, b.surfaceType, b.hourlyRatePaise, b.minBookingMinutes]
    );
    logAdminAction(req, 'create_court', { venueId: req.params.venueId, courtId: id });
    res.status(201).json({ success: true, courtId: id });
  })
);

router.post(
  '/venues/:venueId/holidays',
  validate({
    body: z.object({
      date: isoDate,
      reason: z.string().max(255).default('Closed for holiday / maintenance'),
    }),
  }),
  asyncHandler(async (req, res) => {
    const id = uuidv4();
    await getPool().execute(
      `INSERT INTO venue_holidays (id, venue_id, holiday_date, reason)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE reason = VALUES(reason)`,
      [id, req.params.venueId, req.body.date, req.body.reason]
    );
    logAdminAction(req, 'upsert_holiday', { venueId: req.params.venueId, date: req.body.date });
    res.status(201).json({ success: true });
  })
);

router.delete(
  '/venues/:venueId/holidays/:date',
  validate({
    params: z.object({
      venueId: z.string().min(1).max(36),
      date: isoDate,
    }),
  }),
  asyncHandler(async (req, res) => {
    await getPool().execute('DELETE FROM venue_holidays WHERE venue_id = ? AND holiday_date = ?', [
      req.params.venueId,
      req.params.date,
    ]);
    logAdminAction(req, 'delete_holiday', { venueId: req.params.venueId, date: req.params.date });
    res.json({ success: true });
  })
);

router.post(
  '/venues/:venueId/blocks',
  validate({
    body: z.object({
      courtId: z.string().max(36).optional().nullable(),
      date: isoDate,
      startTime: z.string().min(3).max(16),
      endTime: z.string().min(3).max(16),
      reason: z.string().max(255).optional().default('Blocked by admin'),
    }),
  }),
  asyncHandler(async (req, res) => {
    const startMinute = parseTimeToMinutes(req.body.startTime);
    const endMinute = parseTimeToMinutes(req.body.endTime);
    if (startMinute === null || endMinute === null || endMinute <= startMinute) {
      throw new AppError(400, 'INVALID_TIME_RANGE', 'Valid startTime and endTime (end after start) are required');
    }
    const id = uuidv4();
    await getPool().execute(
      `INSERT INTO venue_blocked_intervals (id, venue_id, court_id, block_date, start_time, end_time, start_minute, end_minute, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        req.params.venueId,
        req.body.courtId || null,
        req.body.date,
        req.body.startTime,
        req.body.endTime,
        startMinute,
        endMinute,
        req.body.reason,
      ]
    );
    logAdminAction(req, 'create_block', { venueId: req.params.venueId, blockId: id });
    res.status(201).json({ success: true, blockId: id });
  })
);

router.delete(
  '/venues/:venueId/blocks/:blockId',
  validate({
    params: z.object({
      venueId: z.string().min(1).max(36),
      blockId: z.string().min(1).max(36),
    }),
  }),
  asyncHandler(async (req, res) => {
    const [result] = await getPool().execute(
      'DELETE FROM venue_blocked_intervals WHERE venue_id = ? AND id = ?',
      [req.params.venueId, req.params.blockId]
    );
    if (result.affectedRows === 0) {
      throw new AppError(404, 'BLOCK_NOT_FOUND', 'Blocked interval not found');
    }
    logAdminAction(req, 'delete_block', { venueId: req.params.venueId, blockId: req.params.blockId });
    res.json({ success: true });
  })
);

// Coupons
router.post(
  '/coupons',
  validate({
    body: z
      .object({
        code: z.string().min(2).max(40),
        title: z.string().min(2).max(120),
        description: z.string().max(255),
        discountType: z.enum(['FIXED_PAISE', 'PERCENTAGE']),
        discountValue: z.number().int().min(1),
        minBookingPaise: z.number().int().min(0).default(0),
        maxDiscountPaise: z.number().int().min(0).default(0),
        maxUsesPerUser: z.number().int().min(1).default(1),
        maxTotalUses: z.number().int().min(1).nullable().optional(),
        applicableVenueIds: z.array(z.string()).nullable().optional(),
        applicableSports: z.array(z.string()).nullable().optional(),
        isActive: z.boolean().default(true),
      })
      .refine((b) => b.discountType !== 'PERCENTAGE' || b.discountValue <= 100, {
        message: 'PERCENTAGE discountValue must be between 1 and 100',
        path: ['discountValue'],
      }),
  }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const code = b.code.trim().toUpperCase();
    await getPool().execute(
      `INSERT INTO coupons (
         code, title, description, discount_type, discount_value, min_booking_paise,
         max_discount_paise, max_uses_per_user, max_total_uses, applicable_venue_ids, applicable_sports, is_active
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         title = VALUES(title), description = VALUES(description),
         discount_type = VALUES(discount_type), discount_value = VALUES(discount_value),
         min_booking_paise = VALUES(min_booking_paise), max_discount_paise = VALUES(max_discount_paise),
         max_uses_per_user = VALUES(max_uses_per_user), max_total_uses = VALUES(max_total_uses),
         applicable_venue_ids = VALUES(applicable_venue_ids), applicable_sports = VALUES(applicable_sports),
         is_active = VALUES(is_active)`,
      [
        code, b.title, b.description, b.discountType, b.discountValue, b.minBookingPaise,
        b.maxDiscountPaise, b.maxUsesPerUser, b.maxTotalUses ?? null,
        b.applicableVenueIds ? JSON.stringify(b.applicableVenueIds) : null,
        b.applicableSports ? JSON.stringify(b.applicableSports) : null,
        b.isActive ? 1 : 0,
      ]
    );
    logAdminAction(req, 'upsert_coupon', code);
    res.status(201).json({ success: true, code });
  })
);

// Banners
router.post(
  '/banners',
  validate({
    body: z.object({
      id: z.string().max(36).optional(),
      badge: z.string().max(64),
      title: z.string().max(140),
      subtitle: z.string().max(255),
      gradientStartHex: hexColor.default('#063E9E'),
      gradientEndHex: hexColor.default('#0284C7'),
      imageKey: z.string().max(64).nullable().optional(),
      imageUrl: safeHttpUrl.nullable().optional(),
      ctaRoute: z.string().max(120).nullable().optional(),
      sortOrder: z.number().int().default(0),
      isActive: z.boolean().default(true),
    }),
  }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const id = b.id || `banner_${uuidv4().slice(0, 8)}`;
    await getPool().execute(
      `INSERT INTO banners (id, badge, title, subtitle, gradient_start_hex, gradient_end_hex, image_key, image_url, cta_route, sort_order, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         badge = VALUES(badge), title = VALUES(title), subtitle = VALUES(subtitle),
         gradient_start_hex = VALUES(gradient_start_hex), gradient_end_hex = VALUES(gradient_end_hex),
         image_key = VALUES(image_key), image_url = VALUES(image_url), cta_route = VALUES(cta_route),
         sort_order = VALUES(sort_order), is_active = VALUES(is_active)`,
      [id, b.badge, b.title, b.subtitle, b.gradientStartHex, b.gradientEndHex, b.imageKey || null, b.imageUrl || null, b.ctaRoute || null, b.sortOrder, b.isActive ? 1 : 0]
    );
    logAdminAction(req, 'upsert_banner', id);
    res.status(201).json({ success: true, bannerId: id });
  })
);

// Communities
router.post(
  '/communities',
  validate({
    body: z.object({
      id: z.string().max(64).optional(),
      title: z.string().max(140),
      description: z.string().max(2000),
      sportCategory: z.string().max(64).nullable().optional(),
      city: z.string().max(80).default('Bhavnagar'),
      avatarInitials: z.string().max(8),
      iconKey: z.string().max(64).default('groups'),
      iconColorHex: hexColor.default('#063E9E'),
      iconBgHex: hexColor.default('#EFF6FF'),
      isDiscoverable: z.boolean().default(true),
    }),
  }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const id = b.id || `comm_${uuidv4().slice(0, 8)}`;
    await withTransaction(async (conn) => {
      await conn.execute(
        `INSERT INTO communities (id, title, description, sport_category, city, avatar_initials, icon_key, icon_color_hex, icon_bg_hex, is_discoverable, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE
           title = VALUES(title), description = VALUES(description),
           sport_category = VALUES(sport_category), city = VALUES(city),
           avatar_initials = VALUES(avatar_initials), icon_key = VALUES(icon_key),
           icon_color_hex = VALUES(icon_color_hex), icon_bg_hex = VALUES(icon_bg_hex),
           is_discoverable = VALUES(is_discoverable)`,
        [id, b.title, b.description, b.sportCategory || null, b.city, b.avatarInitials, b.iconKey, b.iconColorHex, b.iconBgHex, b.isDiscoverable ? 1 : 0]
      );
      await conn.execute(
        `INSERT INTO chat_rooms (id, room_type, community_id, title, is_active)
         VALUES (?, 'community', ?, ?, 1)
         ON DUPLICATE KEY UPDATE title = VALUES(title), is_active = 1`,
        [id, id, b.title]
      );
    });
    logAdminAction(req, 'upsert_community', id);
    res.status(201).json({ success: true, communityId: id });
  })
);

// Sports Categories
router.post(
  '/sports',
  validate({
    body: z.object({
      id: z.string().max(36).optional(),
      slug: z.string().max(64),
      name: z.string().max(80),
      iconKey: z.string().max(64),
      iconUrl: safeHttpUrl.nullable().optional(),
      bgHex: hexColor.default('#EFF6FF'),
      isExploreCategory: z.boolean().default(false),
      isVenueSport: z.boolean().default(false),
      isInterestOption: z.boolean().default(true),
      sortOrder: z.number().int().default(0),
    }),
  }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const id = b.id || `sport_${uuidv4().slice(0, 8)}`;
    await getPool().execute(
      `INSERT INTO sports_categories (id, slug, name, icon_key, icon_url, bg_hex, is_explore_category, is_venue_sport, is_interest_option, sort_order, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE
         name = VALUES(name), icon_key = VALUES(icon_key), icon_url = VALUES(icon_url),
         bg_hex = VALUES(bg_hex), is_explore_category = VALUES(is_explore_category),
         is_venue_sport = VALUES(is_venue_sport), is_interest_option = VALUES(is_interest_option),
         sort_order = VALUES(sort_order)`,
      [id, b.slug, b.name, b.iconKey, b.iconUrl || null, b.bgHex, b.isExploreCategory ? 1 : 0, b.isVenueSport ? 1 : 0, b.isInterestOption ? 1 : 0, b.sortOrder]
    );
    logAdminAction(req, 'upsert_sport', id);
    res.status(201).json({ success: true, sportId: id });
  })
);

// App Config
router.put(
  '/config/:key',
  validate({
    params: z.object({
      key: z.string().regex(/^[a-zA-Z0-9_.-]{2,80}$/, 'Invalid config key'),
    }),
    body: z.record(z.unknown()),
  }),
  asyncHandler(async (req, res) => {
    await getPool().execute(
      `INSERT INTO app_configs (config_key, config_value) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE config_value = VALUES(config_value)`,
      [req.params.key, JSON.stringify(req.body)]
    );
    logAdminAction(req, 'update_config', req.params.key);
    res.json({ success: true });
  })
);

module.exports = router;
