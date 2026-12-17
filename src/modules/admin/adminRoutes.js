const express = require('express');
const { z } = require('zod');
const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../../config/db');
const { verifyJwt } = require('../../middleware/auth');
const { requireAdmin } = require('../../middleware/adminAuth');
const { validate } = require('../../middleware/validate');
const { asyncHandler } = require('../../middleware/errorHandler');
const { parseTimeToMinutes } = require('../../utils/time');

const router = express.Router();

router.use(verifyJwt, requireAdmin);

// Venues & Courts
router.post(
  '/venues',
  validate({
    body: z.object({
      id: z.string().min(2).max(36).optional(),
      name: z.string().min(2).max(160),
      address: z.string().min(2).max(255),
      city: z.string().min(2).max(80),
      latitude: z.number(),
      longitude: z.number(),
      supportedSports: z.array(z.string()).min(1),
      imageUrls: z.array(z.string()).default([]),
      facilities: z.array(z.string()).default([]),
      operatingHours: z.string().default('06:00 AM - 11:00 PM'),
      openMinute: z.number().int().min(0).max(1439).default(360),
      closeMinute: z.number().int().min(1).max(1440).default(1380),
      rules: z.array(z.string()).default([]),
      cancellationPolicy: z.string().default('Standard cancellation policy applies.'),
      startingPricePaise: z.number().int().min(0).default(60000),
      timezone: z.string().default('Asia/Kolkata'),
      utcOffsetMinutes: z.number().int().default(330),
      isPopular: z.boolean().default(false),
    }),
  }),
  asyncHandler(async (req, res) => {
    const b = req.body;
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
      capacity: z.number().int().min(1).default(10),
      surfaceType: z.string().default('Turf'),
      hourlyRatePaise: z.number().int().min(0),
      minBookingMinutes: z.number().int().min(30).default(30),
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
    res.status(201).json({ success: true, courtId: id });
  })
);

router.post(
  '/venues/:venueId/holidays',
  validate({
    body: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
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
    res.status(201).json({ success: true });
  })
);

router.delete(
  '/venues/:venueId/holidays/:date',
  asyncHandler(async (req, res) => {
    await getPool().execute('DELETE FROM venue_holidays WHERE venue_id = ? AND holiday_date = ?', [
      req.params.venueId,
      req.params.date,
    ]);
    res.json({ success: true });
  })
);

router.post(
  '/venues/:venueId/blocks',
  validate({
    body: z.object({
      courtId: z.string().max(36).optional().nullable(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      startTime: z.string(),
      endTime: z.string(),
      reason: z.string().max(255).optional().default('Blocked by admin'),
    }),
  }),
  asyncHandler(async (req, res) => {
    const startMinute = parseTimeToMinutes(req.body.startTime);
    const endMinute = parseTimeToMinutes(req.body.endTime);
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
    res.status(201).json({ success: true, blockId: id });
  })
);

// Coupons
router.post(
  '/coupons',
  validate({
    body: z.object({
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
      gradientStartHex: z.string().default('#063E9E'),
      gradientEndHex: z.string().default('#0284C7'),
      imageKey: z.string().nullable().optional(),
      imageUrl: z.string().nullable().optional(),
      ctaRoute: z.string().nullable().optional(),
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
      description: z.string(),
      sportCategory: z.string().nullable().optional(),
      city: z.string().default('Bhavnagar'),
      avatarInitials: z.string().max(8),
      iconKey: z.string().default('groups'),
      iconColorHex: z.string().default('#063E9E'),
      iconBgHex: z.string().default('#EFF6FF'),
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
         ON DUPLICATE KEY UPDATE title = VALUES(title), description = VALUES(description)`,
        [id, b.title, b.description, b.sportCategory || null, b.city, b.avatarInitials, b.iconKey, b.iconColorHex, b.iconBgHex, b.isDiscoverable ? 1 : 0]
      );
      await conn.execute(
        `INSERT INTO chat_rooms (id, room_type, community_id, title, is_active)
         VALUES (?, 'community', ?, ?, 1)
         ON DUPLICATE KEY UPDATE title = VALUES(title), is_active = 1`,
        [id, id, b.title]
      );
    });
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
      iconUrl: z.string().nullable().optional(),
      bgHex: z.string().default('#EFF6FF'),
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
       ON DUPLICATE KEY UPDATE name = VALUES(name), icon_key = VALUES(icon_key), is_explore_category = VALUES(is_explore_category), is_venue_sport = VALUES(is_venue_sport), is_interest_option = VALUES(is_interest_option)`,
      [id, b.slug, b.name, b.iconKey, b.iconUrl || null, b.bgHex, b.isExploreCategory ? 1 : 0, b.isVenueSport ? 1 : 0, b.isInterestOption ? 1 : 0, b.sortOrder]
    );
    res.status(201).json({ success: true, sportId: id });
  })
);

// App Config
router.put(
  '/config/:key',
  asyncHandler(async (req, res) => {
    await getPool().execute(
      `INSERT INTO app_configs (config_key, config_value) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE config_value = VALUES(config_value)`,
      [req.params.key, JSON.stringify(req.body || {})]
    );
    res.json({ success: true });
  })
);

module.exports = router;
