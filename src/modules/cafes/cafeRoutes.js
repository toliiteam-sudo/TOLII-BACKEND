const express = require('express');
const { z } = require('zod');
const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../../config/db');
const { verifyJwt } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const {
  serializeCafe,
  serializeMenuItem,
  serializeOffer,
  serializeReview,
  recomputeCafeRatingTx,
} = require('./cafeService');

const router = express.Router();

// GET /api/cafes — public discovery list
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { city, category, search, lat, lng, filter, sort, limit } = req.query;
    const hasCoords =
      lat !== undefined &&
      lng !== undefined &&
      lat !== '' &&
      lng !== '' &&
      !Number.isNaN(Number(lat)) &&
      !Number.isNaN(Number(lng));
    const userLat = hasCoords ? Number(lat) : null;
    const userLng = hasCoords ? Number(lng) : null;

    const params = [];
    let distanceExpr = 'NULL AS distance_km';
    if (hasCoords) {
      distanceExpr = `(6371 * ACOS(LEAST(1.0, GREATEST(-1.0, COS(RADIANS(?)) * COS(RADIANS(c.latitude)) * COS(RADIANS(c.longitude) - RADIANS(?)) + SIN(RADIANS(?)) * SIN(RADIANS(c.latitude)))))) AS distance_km`;
      params.push(userLat, userLng, userLat);
    }

    const where = ['c.is_active = 1'];
    if (city && String(city).trim() && String(city).trim().toLowerCase() !== 'all') {
      where.push('LOWER(c.city) = LOWER(?)');
      params.push(String(city).trim());
    }
    if (
      category &&
      String(category).trim() &&
      String(category).trim().toLowerCase() !== 'all'
    ) {
      where.push('LOWER(c.category) = LOWER(?)');
      params.push(String(category).trim());
    }
    if (search && String(search).trim()) {
      const q = `%${String(search).trim().toLowerCase()}%`;
      where.push(
        '(LOWER(c.name) LIKE ? OR LOWER(c.area) LIKE ? OR LOWER(c.address) LIKE ? OR LOWER(c.city) LIKE ? OR LOWER(c.category) LIKE ? OR LOWER(CAST(c.tags AS CHAR)) LIKE ?)'
      );
      params.push(q, q, q, q, q, q);
    }

    const filterNorm = String(filter || '').trim().toLowerCase();
    const sortNorm = String(sort || '').trim().toLowerCase();

    if (filterNorm === 'open_now') {
      where.push('c.is_open_now = 1');
    } else if (filterNorm === 'budget_friendly') {
      where.push("(c.average_cost_for_two_rupees <= 600 OR LOWER(c.category) = 'budget friendly')");
    } else if (filterNorm === 'popular') {
      where.push('(c.is_featured = 1 OR c.review_count >= 1)');
    } else if (filterNorm === 'has_offers') {
      where.push(
        `EXISTS (
           SELECT 1 FROM cafe_offers o
           WHERE o.cafe_id = c.id
             AND o.is_active = 1
             AND (o.starts_at IS NULL OR o.starts_at <= CURRENT_TIMESTAMP(3))
             AND (o.expires_at IS NULL OR o.expires_at >= CURRENT_TIMESTAMP(3))
         )`
      );
    }

    let orderBy = 'c.is_featured DESC, c.rating DESC, c.review_count DESC, c.name ASC';
    if ((sortNorm === 'nearby' || filterNorm === 'nearby') && hasCoords) {
      orderBy = 'distance_km ASC, c.rating DESC';
    } else if (sortNorm === 'top_rated' || filterNorm === 'top_rated') {
      orderBy = 'c.rating DESC, c.review_count DESC, c.name ASC';
    } else if (sortNorm === 'popular' || filterNorm === 'popular') {
      orderBy = 'c.is_featured DESC, c.review_count DESC, c.rating DESC';
    } else if (sortNorm === 'budget_friendly' || filterNorm === 'budget_friendly') {
      orderBy = 'c.average_cost_for_two_rupees ASC, c.rating DESC';
    } else if (hasCoords) {
      orderBy = 'distance_km ASC, c.is_featured DESC, c.rating DESC';
    }

    const maxRows = Math.min(100, Math.max(1, parseInt(limit || '50', 10) || 50));
    const sql = `
      SELECT c.*, ${distanceExpr}
      FROM cafes c
      WHERE ${where.join(' AND ')}
      ORDER BY ${orderBy}
      LIMIT ${maxRows}
    `;

    const pool = getPool();
    const [cafeRows] = await pool.execute(sql, params);

    if (cafeRows.length === 0) {
      return res.json({ success: true, cafes: [] });
    }

    const cafeIds = cafeRows.map((r) => r.id);
    const placeholders = cafeIds.map(() => '?').join(',');
    const [offerRows] = await pool.execute(
      `SELECT cafe_id, offer_badge, offer_type, discount_percent, discount_flat_paise, price_paise
       FROM cafe_offers
       WHERE cafe_id IN (${placeholders})
         AND is_active = 1
         AND (starts_at IS NULL OR starts_at <= CURRENT_TIMESTAMP(3))
         AND (expires_at IS NULL OR expires_at >= CURRENT_TIMESTAMP(3))
       ORDER BY is_free_claim DESC, discount_percent DESC, created_at DESC`,
      cafeIds
    );

    const offerStats = new Map();
    for (const o of offerRows) {
      if (!offerStats.has(o.cafe_id)) {
        offerStats.set(o.cafe_id, { count: 0, topBadge: o.offer_badge || null });
      }
      const stat = offerStats.get(o.cafe_id);
      stat.count += 1;
      if (!stat.topBadge && o.offer_badge) stat.topBadge = o.offer_badge;
    }

    const cafes = cafeRows.map((c) => {
      const stat = offerStats.get(c.id) || { count: 0, topBadge: null };
      return serializeCafe(c, {
        activeOfferCount: stat.count,
        topOfferBadge: stat.topBadge,
      });
    });

    res.json({ success: true, cafes });
  })
);

// GET /api/cafes/:cafeId — full detail (cafe + menuItems + offers + reviews)
router.get(
  '/:cafeId',
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const [cafeRows] = await pool.execute(
      'SELECT * FROM cafes WHERE (id = ? OR slug = ?) AND is_active = 1 LIMIT 1',
      [req.params.cafeId, req.params.cafeId]
    );
    if (cafeRows.length === 0) {
      throw new AppError(404, 'CAFE_NOT_FOUND', 'Cafe not found');
    }
    const cafeRow = cafeRows[0];

    const [[menuRows], [offerRows], [reviewRows]] = await Promise.all([
      pool.execute(
        `SELECT * FROM cafe_menu_items
         WHERE cafe_id = ?
         ORDER BY display_order ASC, is_bestseller DESC, name ASC`,
        [cafeRow.id]
      ),
      pool.execute(
        `SELECT * FROM cafe_offers
         WHERE cafe_id = ?
           AND is_active = 1
           AND (starts_at IS NULL OR starts_at <= CURRENT_TIMESTAMP(3))
           AND (expires_at IS NULL OR expires_at >= CURRENT_TIMESTAMP(3))
         ORDER BY is_free_claim DESC, created_at DESC`,
        [cafeRow.id]
      ),
      pool.execute(
        `SELECT r.*, u.first_name AS user_first_name, u.last_name AS user_last_name,
                u.username AS user_username, u.photo_url AS user_photo_url
         FROM cafe_reviews r
         LEFT JOIN users u ON u.id = r.user_id
         WHERE r.cafe_id = ?
         ORDER BY r.created_at DESC
         LIMIT 100`,
        [cafeRow.id]
      ),
    ]);

    const offers = offerRows.map(serializeOffer);
    const cafe = serializeCafe(cafeRow, {
      activeOfferCount: offers.length,
      topOfferBadge: offers[0]?.offerBadge || null,
    });

    res.json({
      success: true,
      cafe,
      menuItems: menuRows.map(serializeMenuItem),
      offers,
      reviews: reviewRows.map(serializeReview),
    });
  })
);

// POST /api/cafes/:cafeId/reviews — JWT required; transactional rating recompute
router.post(
  '/:cafeId/reviews',
  verifyJwt,
  validate({
    body: z.object({
      rating: z.number().int().min(1).max(5),
      comment: z.string().trim().min(1).max(1500),
    }),
  }),
  asyncHandler(async (req, res) => {
    const cafeId = req.params.cafeId;
    const { rating, comment } = req.body;

    const result = await withTransaction(async (conn) => {
      const [cafeRows] = await conn.execute(
        'SELECT id FROM cafes WHERE id = ? AND is_active = 1 LIMIT 1 FOR UPDATE',
        [cafeId]
      );
      if (cafeRows.length === 0) {
        throw new AppError(404, 'CAFE_NOT_FOUND', 'Cafe not found');
      }

      const [existing] = await conn.execute(
        'SELECT id FROM cafe_reviews WHERE cafe_id = ? AND user_id = ? LIMIT 1',
        [cafeId, req.user.id]
      );

      let reviewId;
      if (existing.length > 0) {
        reviewId = existing[0].id;
        await conn.execute(
          'UPDATE cafe_reviews SET rating = ?, comment = ? WHERE id = ?',
          [rating, comment, reviewId]
        );
      } else {
        reviewId = `crev_${uuidv4().slice(0, 16)}`;
        await conn.execute(
          'INSERT INTO cafe_reviews (id, cafe_id, user_id, rating, comment) VALUES (?, ?, ?, ?, ?)',
          [reviewId, cafeId, req.user.id, rating, comment]
        );
      }

      const agg = await recomputeCafeRatingTx(conn, cafeId);
      const [savedRows] = await conn.execute(
        `SELECT r.*, u.first_name AS user_first_name, u.last_name AS user_last_name,
                u.username AS user_username, u.photo_url AS user_photo_url
         FROM cafe_reviews r
         LEFT JOIN users u ON u.id = r.user_id
         WHERE r.id = ? LIMIT 1`,
        [reviewId]
      );
      return { review: serializeReview(savedRows[0]), ...agg };
    });

    res.status(201).json({
      success: true,
      review: result.review,
      rating: result.rating,
      reviewCount: result.reviewCount,
    });
  })
);

module.exports = router;
