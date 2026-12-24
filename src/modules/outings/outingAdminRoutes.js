const express = require('express');
const { z } = require('zod');
const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../../config/db');
const { verifyJwt } = require('../../middleware/auth');
const { requireAdmin } = require('../../middleware/adminAuth');
const { validate } = require('../../middleware/validate');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const { recomputeCafeRatingTx } = require('../cafes/cafeService');
const {
  safeHttpUrl,
  optionalCoverUrl,
  slugifyOutingName,
  serializeOuting,
  serializeOutingReview,
  countUpcomingActivitiesByOuting,
  recomputeOutingRatingTx,
} = require('./outingService');

const router = express.Router();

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

const createOutingSchema = z.object({
  id: z.string().min(2).max(36).optional(),
  slug: z.string().min(2).max(160).optional(),
  name: z.string().trim().min(2).max(160),
  category: z.string().trim().min(2).max(80).default('Hangouts'),
  kind: z.enum(['place', 'activity']).default('place'),
  shortDescription: z.string().max(280).optional().default(''),
  description: z.string().max(4000).optional().default(''),
  city: z.string().trim().min(2).max(100),
  area: z.string().max(120).optional().default(''),
  address: z.string().trim().min(2).max(320),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  coverImageUrl: optionalCoverUrl.nullable().optional().default(''),
  galleryUrls: z.array(safeHttpUrl).default([]),
  thingsToDo: z.array(z.string().max(120)).default([]),
  facilities: z.array(z.string().max(120)).default([]),
  bestTimeToVisit: z.string().max(160).optional().default(''),
  isFeatured: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

// GET /api/admin/outings
router.get(
  '/outings',
  asyncHandler(async (req, res) => {
    const search = String(req.query.search || '').trim().toLowerCase();
    const city = String(req.query.city || '').trim();
    const category = String(req.query.category || '').trim();
    const kind = String(req.query.kind || '').trim().toLowerCase();
    const status = String(req.query.status || '').trim().toLowerCase();

    const where = [];
    const params = [];

    if (search) {
      const q = `%${search}%`;
      where.push('(LOWER(o.name) LIKE ? OR LOWER(o.area) LIKE ? OR LOWER(o.city) LIKE ? OR LOWER(o.category) LIKE ?)');
      params.push(q, q, q, q);
    }
    if (city && city.toLowerCase() !== 'all') {
      where.push('LOWER(o.city) = LOWER(?)');
      params.push(city);
    }
    if (category && category.toLowerCase() !== 'all') {
      where.push('LOWER(o.category) = LOWER(?)');
      params.push(category);
    }
    if (kind === 'place' || kind === 'activity') {
      where.push('o.kind = ?');
      params.push(kind);
    }
    if (status === 'active') {
      where.push('o.is_active = 1');
    } else if (status === 'inactive') {
      where.push('o.is_active = 0');
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const [rows] = await getPool().execute(
      `SELECT o.*
       FROM outing_places o
       ${whereSql}
       ORDER BY o.created_at DESC
       LIMIT 200`,
      params
    );

    res.json({ success: true, outings: rows.map((r) => serializeOuting(r)) });
  })
);

// GET /api/admin/outings/:outingId — full admin detail (including inactive outings & reviews)
router.get(
  '/outings/:outingId',
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const [rows] = await pool.execute('SELECT * FROM outing_places WHERE id = ? LIMIT 1', [
      req.params.outingId,
    ]);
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

// POST /api/admin/outings
router.post(
  '/outings',
  validate({ body: createOutingSchema }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const outingId = b.id || `outing_${uuidv4().slice(0, 12)}`;
    const baseSlug = slugifyOutingName(b.slug || b.name) || outingId;
    const pool = getPool();

    const [dupSlug] = await pool.execute('SELECT id FROM outing_places WHERE slug = ? LIMIT 1', [
      baseSlug,
    ]);
    const finalSlug = dupSlug.length > 0 ? `${baseSlug}-${uuidv4().slice(0, 5)}` : baseSlug;

    await pool.execute(
      `INSERT INTO outing_places (
         id, slug, name, category, kind, short_description, description,
         city, area, address, latitude, longitude, cover_image_url,
         gallery_urls, things_to_do, facilities, best_time_to_visit,
         is_featured, is_active
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        outingId,
        finalSlug,
        b.name,
        b.category,
        b.kind,
        b.shortDescription || '',
        b.description || '',
        b.city,
        b.area || '',
        b.address,
        b.latitude,
        b.longitude,
        b.coverImageUrl || '',
        JSON.stringify(b.galleryUrls || []),
        JSON.stringify(b.thingsToDo || []),
        JSON.stringify(b.facilities || []),
        b.bestTimeToVisit || '',
        b.isFeatured ? 1 : 0,
        b.isActive ? 1 : 0,
      ]
    );

    const [rows] = await pool.execute('SELECT * FROM outing_places WHERE id = ? LIMIT 1', [outingId]);
    logAdminAction(req, 'create_outing', outingId);
    res.status(201).json({ success: true, outingId, outing: serializeOuting(rows[0]) });
  })
);

// PATCH /api/admin/outings/:outingId
router.patch(
  '/outings/:outingId',
  validate({
    body: createOutingSchema.omit({ id: true }).partial(),
  }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const fields = [];
    const params = [];

    if (b.slug !== undefined) {
      fields.push('slug = ?');
      params.push(slugifyOutingName(b.slug));
    }
    if (b.name !== undefined) { fields.push('name = ?'); params.push(b.name); }
    if (b.category !== undefined) { fields.push('category = ?'); params.push(b.category); }
    if (b.kind !== undefined) { fields.push('kind = ?'); params.push(b.kind); }
    if (b.shortDescription !== undefined) { fields.push('short_description = ?'); params.push(b.shortDescription); }
    if (b.description !== undefined) { fields.push('description = ?'); params.push(b.description); }
    if (b.city !== undefined) { fields.push('city = ?'); params.push(b.city); }
    if (b.area !== undefined) { fields.push('area = ?'); params.push(b.area); }
    if (b.address !== undefined) { fields.push('address = ?'); params.push(b.address); }
    if (b.latitude !== undefined) { fields.push('latitude = ?'); params.push(b.latitude); }
    if (b.longitude !== undefined) { fields.push('longitude = ?'); params.push(b.longitude); }
    if (b.coverImageUrl !== undefined) { fields.push('cover_image_url = ?'); params.push(b.coverImageUrl || ''); }
    if (b.galleryUrls !== undefined) { fields.push('gallery_urls = ?'); params.push(JSON.stringify(b.galleryUrls)); }
    if (b.thingsToDo !== undefined) { fields.push('things_to_do = ?'); params.push(JSON.stringify(b.thingsToDo)); }
    if (b.facilities !== undefined) { fields.push('facilities = ?'); params.push(JSON.stringify(b.facilities)); }
    if (b.bestTimeToVisit !== undefined) { fields.push('best_time_to_visit = ?'); params.push(b.bestTimeToVisit); }
    if (b.isFeatured !== undefined) { fields.push('is_featured = ?'); params.push(b.isFeatured ? 1 : 0); }
    if (b.isActive !== undefined) { fields.push('is_active = ?'); params.push(b.isActive ? 1 : 0); }

    if (fields.length === 0) {
      throw new AppError(400, 'NO_CHANGES', 'Provide at least one field to update');
    }

    params.push(req.params.outingId);
    const [result] = await getPool().execute(
      `UPDATE outing_places SET ${fields.join(', ')} WHERE id = ?`,
      params
    );
    if (result.affectedRows === 0) {
      throw new AppError(404, 'OUTING_NOT_FOUND', 'Outing place not found');
    }

    const [rows] = await getPool().execute('SELECT * FROM outing_places WHERE id = ? LIMIT 1', [
      req.params.outingId,
    ]);
    logAdminAction(req, 'update_outing', req.params.outingId);
    res.json({ success: true, outing: serializeOuting(rows[0]) });
  })
);

// DELETE /api/admin/outings/:outingId
router.delete(
  '/outings/:outingId',
  asyncHandler(async (req, res) => {
    const [result] = await getPool().execute('DELETE FROM outing_places WHERE id = ?', [
      req.params.outingId,
    ]);
    if (result.affectedRows === 0) {
      throw new AppError(404, 'OUTING_NOT_FOUND', 'Outing place not found');
    }
    logAdminAction(req, 'delete_outing', req.params.outingId);
    res.json({ success: true });
  })
);

// POST /api/admin/outings/:outingId/feature
router.post(
  '/outings/:outingId/feature',
  validate({
    body: z
      .object({
        isActive: z.boolean().optional(),
        isFeatured: z.boolean().optional(),
      })
      .refine((v) => v.isActive !== undefined || v.isFeatured !== undefined, {
        message: 'Provide at least one flag to update',
      }),
  }),
  asyncHandler(async (req, res) => {
    const fields = [];
    const params = [];
    if (req.body.isActive !== undefined) {
      fields.push('is_active = ?');
      params.push(req.body.isActive ? 1 : 0);
    }
    if (req.body.isFeatured !== undefined) {
      fields.push('is_featured = ?');
      params.push(req.body.isFeatured ? 1 : 0);
    }
    params.push(req.params.outingId);

    const [result] = await getPool().execute(
      `UPDATE outing_places SET ${fields.join(', ')} WHERE id = ?`,
      params
    );
    if (result.affectedRows === 0) {
      throw new AppError(404, 'OUTING_NOT_FOUND', 'Outing place not found');
    }

    const [rows] = await getPool().execute('SELECT * FROM outing_places WHERE id = ? LIMIT 1', [
      req.params.outingId,
    ]);
    logAdminAction(req, 'feature_outing', { outingId: req.params.outingId, ...req.body });
    res.json({ success: true, outing: serializeOuting(rows[0]) });
  })
);

// DELETE /api/admin/reviews/:type/:reviewId — moderate cafe or outing review
router.delete(
  '/reviews/:type/:reviewId',
  asyncHandler(async (req, res) => {
    const reviewType = String(req.params.type || '').toLowerCase();
    const reviewId = req.params.reviewId;

    if (reviewType !== 'cafe' && reviewType !== 'outing') {
      throw new AppError(400, 'INVALID_REVIEW_TYPE', 'type must be "cafe" or "outing"');
    }

    await withTransaction(async (conn) => {
      if (reviewType === 'cafe') {
        const [rows] = await conn.execute('SELECT cafe_id FROM cafe_reviews WHERE id = ? LIMIT 1', [
          reviewId,
        ]);
        if (rows.length === 0) {
          throw new AppError(404, 'REVIEW_NOT_FOUND', 'Review not found');
        }
        await conn.execute('DELETE FROM cafe_reviews WHERE id = ?', [reviewId]);
        await recomputeCafeRatingTx(conn, rows[0].cafe_id);
      } else {
        const [rows] = await conn.execute('SELECT outing_id FROM outing_reviews WHERE id = ? LIMIT 1', [
          reviewId,
        ]);
        if (rows.length === 0) {
          throw new AppError(404, 'REVIEW_NOT_FOUND', 'Review not found');
        }
        await conn.execute('DELETE FROM outing_reviews WHERE id = ?', [reviewId]);
        await recomputeOutingRatingTx(conn, rows[0].outing_id);
      }
    });

    logAdminAction(req, 'delete_review', { type: reviewType, reviewId });
    res.json({ success: true });
  })
);

module.exports = router;
