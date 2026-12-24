const express = require('express');
const { z } = require('zod');
const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../../config/db');
const { verifyJwt } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const {
  serializeOuting,
  serializeOutingReview,
  countUpcomingActivitiesByOuting,
  recomputeOutingRatingTx,
} = require('./outingService');

const router = express.Router();

// GET /api/outings — public discovery list
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { city, category, search, filter, sort, lat, lng, limit } = req.query;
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
      distanceExpr = `(6371 * ACOS(LEAST(1.0, GREATEST(-1.0, COS(RADIANS(?)) * COS(RADIANS(o.latitude)) * COS(RADIANS(o.longitude) - RADIANS(?)) + SIN(RADIANS(?)) * SIN(RADIANS(o.latitude)))))) AS distance_km`;
      params.push(userLat, userLng, userLat);
    }

    const where = ['o.is_active = 1'];
    if (city && String(city).trim() && String(city).trim().toLowerCase() !== 'all') {
      where.push('LOWER(o.city) = LOWER(?)');
      params.push(String(city).trim());
    }
    if (
      category &&
      String(category).trim() &&
      String(category).trim().toLowerCase() !== 'all'
    ) {
      where.push('LOWER(o.category) = LOWER(?)');
      params.push(String(category).trim());
    }
    if (search && String(search).trim()) {
      const q = `%${String(search).trim().toLowerCase()}%`;
      where.push(
        '(LOWER(o.name) LIKE ? OR LOWER(o.area) LIKE ? OR LOWER(o.address) LIKE ? OR LOWER(o.city) LIKE ? OR LOWER(o.category) LIKE ? OR LOWER(o.short_description) LIKE ?)'
      );
      params.push(q, q, q, q, q, q);
    }

    const filterNorm = String(filter || '').trim().toLowerCase();
    const sortNorm = String(sort || '').trim().toLowerCase();

    if (filterNorm === 'places' || filterNorm === 'place') {
      where.push("o.kind = 'place'");
    } else if (filterNorm === 'activities' || filterNorm === 'activity') {
      where.push("o.kind = 'activity'");
    }

    let orderBy = 'o.is_featured DESC, o.rating DESC, o.review_count DESC, o.name ASC';
    if ((sortNorm === 'nearby' || filterNorm === 'nearby') && hasCoords) {
      orderBy = 'distance_km ASC, o.rating DESC';
    } else if (sortNorm === 'top_rated' || filterNorm === 'top_rated') {
      orderBy = 'o.rating DESC, o.review_count DESC, o.name ASC';
    } else if (sortNorm === 'popular' || filterNorm === 'popular') {
      orderBy = 'o.is_featured DESC, o.review_count DESC, o.rating DESC';
    } else if (hasCoords) {
      orderBy = 'distance_km ASC, o.is_featured DESC, o.rating DESC';
    }

    const maxRows = Math.min(100, Math.max(1, parseInt(limit || '50', 10) || 50));
    const sql = `
      SELECT o.*, ${distanceExpr}
      FROM outing_places o
      WHERE ${where.join(' AND ')}
      ORDER BY ${orderBy}
      LIMIT ${maxRows}
    `;

    const pool = getPool();
    const [rows] = await pool.execute(sql, params);
    const activityCounts = await countUpcomingActivitiesByOuting(pool, rows);

    const outings = rows.map((row) =>
      serializeOuting(row, {
        upcomingActivityCount: activityCounts.get(row.id) || 0,
      })
    );

    res.json({ success: true, outings });
  })
);

// GET /api/outings/:outingId — full detail + reviews
router.get(
  '/:outingId',
  asyncHandler(async (req, res) => {
    const { lat, lng } = req.query;
    const hasCoords =
      lat !== undefined &&
      lng !== undefined &&
      lat !== '' &&
      lng !== '' &&
      !Number.isNaN(Number(lat)) &&
      !Number.isNaN(Number(lng));

    const params = [];
    let distanceExpr = 'NULL AS distance_km';
    if (hasCoords) {
      distanceExpr = `(6371 * ACOS(LEAST(1.0, GREATEST(-1.0, COS(RADIANS(?)) * COS(RADIANS(o.latitude)) * COS(RADIANS(o.longitude) - RADIANS(?)) + SIN(RADIANS(?)) * SIN(RADIANS(o.latitude)))))) AS distance_km`;
      params.push(Number(lat), Number(lng), Number(lat));
    }
    params.push(req.params.outingId, req.params.outingId);

    const pool = getPool();
    const [rows] = await pool.execute(
      `SELECT o.*, ${distanceExpr}
       FROM outing_places o
       WHERE (o.id = ? OR o.slug = ?) AND o.is_active = 1
       LIMIT 1`,
      params
    );

    if (rows.length === 0) {
      throw new AppError(404, 'OUTING_NOT_FOUND', 'Outing place not found');
    }
    const row = rows[0];

    const [activityCounts, [reviewRows]] = await Promise.all([
      countUpcomingActivitiesByOuting(pool, [row]),
      pool.execute(
        `SELECT r.*, u.first_name AS user_first_name, u.last_name AS user_last_name,
                u.username AS user_username, u.photo_url AS user_photo_url
         FROM outing_reviews r
         LEFT JOIN users u ON u.id = r.user_id
         WHERE r.outing_id = ?
         ORDER BY r.created_at DESC
         LIMIT 100`,
        [row.id]
      ),
    ]);

    const outing = serializeOuting(row, {
      upcomingActivityCount: activityCounts.get(row.id) || 0,
    });

    res.json({
      success: true,
      outing: {
        ...outing,
        reviews: reviewRows.map(serializeOutingReview),
      },
    });
  })
);

// POST /api/outings/:outingId/reviews — JWT required; transactional rating recompute
router.post(
  '/:outingId/reviews',
  verifyJwt,
  validate({
    body: z.object({
      rating: z.number().int().min(1).max(5),
      comment: z.string().trim().min(1).max(1500),
    }),
  }),
  asyncHandler(async (req, res) => {
    const outingId = req.params.outingId;
    const { rating, comment } = req.body;

    const result = await withTransaction(async (conn) => {
      const [outingRows] = await conn.execute(
        'SELECT id FROM outing_places WHERE id = ? AND is_active = 1 LIMIT 1 FOR UPDATE',
        [outingId]
      );
      if (outingRows.length === 0) {
        throw new AppError(404, 'OUTING_NOT_FOUND', 'Outing place not found');
      }

      const [existing] = await conn.execute(
        'SELECT id FROM outing_reviews WHERE outing_id = ? AND user_id = ? LIMIT 1',
        [outingId, req.user.id]
      );

      let reviewId;
      if (existing.length > 0) {
        reviewId = existing[0].id;
        await conn.execute(
          'UPDATE outing_reviews SET rating = ?, comment = ? WHERE id = ?',
          [rating, comment, reviewId]
        );
      } else {
        reviewId = `orv_${uuidv4().slice(0, 12)}`;
        const userName =
          `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() ||
          req.user.username ||
          'TOLII Explorer';
        await conn.execute(
          'INSERT INTO outing_reviews (id, outing_id, user_id, user_name, rating, comment) VALUES (?, ?, ?, ?, ?, ?)',
          [reviewId, outingId, req.user.id, userName, rating, comment]
        );
      }

      const stats = await recomputeOutingRatingTx(conn, outingId);

      const [reviewRows] = await conn.execute(
        `SELECT r.*, u.first_name AS user_first_name, u.last_name AS user_last_name,
                u.username AS user_username, u.photo_url AS user_photo_url
         FROM outing_reviews r
         LEFT JOIN users u ON u.id = r.user_id
         WHERE r.id = ? LIMIT 1`,
        [reviewId]
      );

      return {
        review: serializeOutingReview(reviewRows[0]),
        ...stats,
      };
    });

    res.status(201).json({ success: true, ...result });
  })
);

module.exports = router;
