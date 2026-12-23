const express = require('express');
const { z } = require('zod');
const { v4: uuidv4 } = require('uuid');
const { getPool } = require('../../config/db');
const { verifyJwt } = require('../../middleware/auth');
const { requireAdmin } = require('../../middleware/adminAuth');
const { validate } = require('../../middleware/validate');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const {
  CAFE_COUPON_STATUSES,
  safeHttpUrl,
  slugifyCafeName,
  computeOfferBadge,
  serializeCafe,
  serializeMenuItem,
  serializeOffer,
  serializeCoupon,
  serializeStaff,
  menuItemBodySchema,
  offerBodySchema,
} = require('./cafeService');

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

const createCafeSchema = z.object({
  id: z.string().min(2).max(36).optional(),
  slug: z.string().min(2).max(160).optional(),
  name: z.string().min(2).max(160),
  category: z.string().min(2).max(64).default('Coffee'),
  shortDescription: z.string().max(280).optional().default(''),
  about: z.string().max(4000).optional().default(''),
  city: z.string().min(2).max(80),
  area: z.string().max(120).optional().default(''),
  address: z.string().min(2).max(255),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  openingHours: z.string().max(120).optional().default('09:00 AM - 11:00 PM'),
  isOpenNow: z.boolean().default(true),
  phone: z.string().max(32).nullable().optional(),
  email: z.string().email().max(255).nullable().optional(),
  instagramHandle: z.string().max(80).nullable().optional(),
  website: safeHttpUrl.nullable().optional(),
  averageCostForTwoRupees: z.number().int().min(0).default(500),
  facilities: z.array(z.string().max(100)).default([]),
  tags: z.array(z.string().max(64)).default([]),
  coverImageUrl: safeHttpUrl.nullable().optional(),
  galleryUrls: z.array(safeHttpUrl).default([]),
  isVerified: z.boolean().default(false),
  isFeatured: z.boolean().default(false),
  isActive: z.boolean().default(true),
  ownerUserId: z.string().max(36).nullable().optional(),
});

// GET /api/admin/cafes
router.get(
  '/cafes',
  asyncHandler(async (req, res) => {
    const search = String(req.query.search || '').trim().toLowerCase();
    const city = String(req.query.city || '').trim();
    const category = String(req.query.category || '').trim();
    const status = String(req.query.status || '').trim().toLowerCase();

    const where = [];
    const params = [];
    if (search) {
      const q = `%${search}%`;
      where.push('(LOWER(c.name) LIKE ? OR LOWER(c.area) LIKE ? OR LOWER(c.city) LIKE ? OR LOWER(c.slug) LIKE ?)');
      params.push(q, q, q, q);
    }
    if (city && city.toLowerCase() !== 'all') {
      where.push('LOWER(c.city) = LOWER(?)');
      params.push(city);
    }
    if (category && category.toLowerCase() !== 'all') {
      where.push('LOWER(c.category) = LOWER(?)');
      params.push(category);
    }
    if (status === 'active') {
      where.push('c.is_active = 1');
    } else if (status === 'inactive') {
      where.push('c.is_active = 0');
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const pool = getPool();
    const [rows] = await pool.execute(
      `SELECT c.*,
              (SELECT COUNT(*) FROM cafe_offers o WHERE o.cafe_id = c.id AND o.is_active = 1) AS active_offer_count
       FROM cafes c
       ${whereSql}
       ORDER BY c.is_featured DESC, c.created_at DESC`,
      params
    );

    res.json({
      success: true,
      cafes: rows.map((r) => serializeCafe(r)),
    });
  })
);

// GET /api/admin/cafes/:cafeId — full admin detail (including inactive menu/offers + staff)
router.get(
  '/cafes/:cafeId',
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const [cafeRows] = await pool.execute('SELECT * FROM cafes WHERE id = ? LIMIT 1', [
      req.params.cafeId,
    ]);
    if (cafeRows.length === 0) {
      throw new AppError(404, 'CAFE_NOT_FOUND', 'Cafe not found');
    }
    const [[menuRows], [offerRows], [staffRows]] = await Promise.all([
      pool.execute(
        'SELECT * FROM cafe_menu_items WHERE cafe_id = ? ORDER BY display_order ASC, name ASC',
        [req.params.cafeId]
      ),
      pool.execute(
        'SELECT * FROM cafe_offers WHERE cafe_id = ? ORDER BY is_active DESC, created_at DESC',
        [req.params.cafeId]
      ),
      pool.execute(
        `SELECT cs.*, u.email AS user_email, u.first_name AS user_first_name, u.last_name AS user_last_name
         FROM cafe_staff cs
         LEFT JOIN users u ON u.id = cs.user_id
         WHERE cs.cafe_id = ? AND cs.is_active = 1
         ORDER BY cs.created_at ASC`,
        [req.params.cafeId]
      ),
    ]);

    res.json({
      success: true,
      cafe: serializeCafe(cafeRows[0], {
        activeOfferCount: offerRows.filter((o) => Boolean(o.is_active)).length,
      }),
      menuItems: menuRows.map(serializeMenuItem),
      offers: offerRows.map(serializeOffer),
      staff: staffRows.map(serializeStaff),
    });
  })
);

// POST /api/admin/cafes
router.post(
  '/cafes',
  validate({ body: createCafeSchema }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const id = b.id || `cafe_${uuidv4().slice(0, 12)}`;
    const pool = getPool();
    let slug = slugifyCafeName(b.slug || b.name) || id;
    const [existingSlug] = await pool.execute('SELECT id FROM cafes WHERE slug = ? LIMIT 1', [slug]);
    if (existingSlug.length > 0) {
      if (b.slug) {
        throw new AppError(409, 'DUPLICATE_SLUG', `Cafe slug "${slug}" is already in use`);
      }
      slug = `${slug}-${uuidv4().slice(0, 6)}`;
    }

    await pool.execute(
      `INSERT INTO cafes (
         id, slug, name, category, short_description, about, city, area, address,
         latitude, longitude, opening_hours, is_open_now, phone, email, instagram_handle,
         website, average_cost_for_two_rupees, facilities, tags, cover_image_url,
         gallery_urls, is_verified, is_featured, is_active, created_by_user_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        slug,
        b.name,
        b.category,
        b.shortDescription,
        b.about,
        b.city,
        b.area,
        b.address,
        b.latitude,
        b.longitude,
        b.openingHours,
        b.isOpenNow ? 1 : 0,
        b.phone || null,
        b.email || null,
        b.instagramHandle || null,
        b.website || null,
        b.averageCostForTwoRupees,
        JSON.stringify(b.facilities),
        JSON.stringify(b.tags),
        b.coverImageUrl || null,
        JSON.stringify(b.galleryUrls),
        b.isVerified ? 1 : 0,
        b.isFeatured ? 1 : 0,
        b.isActive ? 1 : 0,
        req.user.id,
      ]
    );

    if (b.ownerUserId) {
      await pool.execute(
        `INSERT INTO cafe_staff (id, cafe_id, user_id, role, is_active)
         VALUES (?, ?, ?, 'owner', 1)
         ON DUPLICATE KEY UPDATE role = 'owner', is_active = 1`,
        [uuidv4(), id, b.ownerUserId]
      );
    }

    const [rows] = await pool.execute('SELECT * FROM cafes WHERE id = ? LIMIT 1', [id]);
    logAdminAction(req, 'create_cafe', id);
    res.status(201).json({ success: true, cafeId: id, cafe: serializeCafe(rows[0]) });
  })
);

// PATCH /api/admin/cafes/:cafeId
router.patch(
  '/cafes/:cafeId',
  validate({ body: createCafeSchema.partial() }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const fields = [];
    const params = [];
    const set = (col, val) => {
      fields.push(`${col} = ?`);
      params.push(val);
    };

    if (b.slug !== undefined) set('slug', slugifyCafeName(b.slug));
    if (b.name !== undefined) set('name', b.name);
    if (b.category !== undefined) set('category', b.category);
    if (b.shortDescription !== undefined) set('short_description', b.shortDescription);
    if (b.about !== undefined) set('about', b.about);
    if (b.city !== undefined) set('city', b.city);
    if (b.area !== undefined) set('area', b.area);
    if (b.address !== undefined) set('address', b.address);
    if (b.latitude !== undefined) set('latitude', b.latitude);
    if (b.longitude !== undefined) set('longitude', b.longitude);
    if (b.openingHours !== undefined) set('opening_hours', b.openingHours);
    if (b.isOpenNow !== undefined) set('is_open_now', b.isOpenNow ? 1 : 0);
    if (b.phone !== undefined) set('phone', b.phone);
    if (b.email !== undefined) set('email', b.email);
    if (b.instagramHandle !== undefined) set('instagram_handle', b.instagramHandle);
    if (b.website !== undefined) set('website', b.website);
    if (b.averageCostForTwoRupees !== undefined) set('average_cost_for_two_rupees', b.averageCostForTwoRupees);
    if (b.facilities !== undefined) set('facilities', JSON.stringify(b.facilities));
    if (b.tags !== undefined) set('tags', JSON.stringify(b.tags));
    if (b.coverImageUrl !== undefined) set('cover_image_url', b.coverImageUrl);
    if (b.galleryUrls !== undefined) set('gallery_urls', JSON.stringify(b.galleryUrls));
    if (b.isVerified !== undefined) set('is_verified', b.isVerified ? 1 : 0);
    if (b.isFeatured !== undefined) set('is_featured', b.isFeatured ? 1 : 0);
    if (b.isActive !== undefined) set('is_active', b.isActive ? 1 : 0);

    const pool = getPool();
    if (fields.length > 0) {
      params.push(req.params.cafeId);
      const [result] = await pool.execute(
        `UPDATE cafes SET ${fields.join(', ')} WHERE id = ?`,
        params
      );
      if (result.affectedRows === 0) {
        throw new AppError(404, 'CAFE_NOT_FOUND', 'Cafe not found');
      }
    }

    if (b.ownerUserId) {
      await pool.execute(
        `INSERT INTO cafe_staff (id, cafe_id, user_id, role, is_active)
         VALUES (?, ?, ?, 'owner', 1)
         ON DUPLICATE KEY UPDATE role = 'owner', is_active = 1`,
        [uuidv4(), req.params.cafeId, b.ownerUserId]
      );
    }

    const [rows] = await pool.execute('SELECT * FROM cafes WHERE id = ? LIMIT 1', [
      req.params.cafeId,
    ]);
    if (rows.length === 0) {
      throw new AppError(404, 'CAFE_NOT_FOUND', 'Cafe not found');
    }
    logAdminAction(req, 'update_cafe', req.params.cafeId);
    res.json({ success: true, cafe: serializeCafe(rows[0]) });
  })
);

// DELETE /api/admin/cafes/:cafeId — preserves coupon history via soft-delete when coupons exist
router.delete(
  '/cafes/:cafeId',
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const [[couponCnt]] = await pool.execute(
      'SELECT COUNT(*) AS cnt FROM cafe_coupons WHERE cafe_id = ?',
      [req.params.cafeId]
    );
    if (Number(couponCnt.cnt || 0) > 0) {
      const [upd] = await pool.execute(
        'UPDATE cafes SET is_active = 0, is_featured = 0 WHERE id = ?',
        [req.params.cafeId]
      );
      if (upd.affectedRows === 0) {
        throw new AppError(404, 'CAFE_NOT_FOUND', 'Cafe not found');
      }
      logAdminAction(req, 'soft_delete_cafe', req.params.cafeId);
      return res.json({
        success: true,
        softDeleted: true,
        message: 'Cafe deactivated instead of hard-deleted to preserve coupon history.',
      });
    }
    const [result] = await pool.execute('DELETE FROM cafes WHERE id = ?', [
      req.params.cafeId,
    ]);
    if (result.affectedRows === 0) {
      throw new AppError(404, 'CAFE_NOT_FOUND', 'Cafe not found');
    }
    logAdminAction(req, 'delete_cafe', req.params.cafeId);
    res.json({ success: true, softDeleted: false });
  })
);

// POST /api/admin/cafes/:cafeId/feature — toggle active / verified / featured
router.post(
  '/cafes/:cafeId/feature',
  validate({
    body: z
      .object({
        isActive: z.boolean().optional(),
        isVerified: z.boolean().optional(),
        isFeatured: z.boolean().optional(),
      })
      .refine(
        (v) =>
          v.isActive !== undefined ||
          v.isVerified !== undefined ||
          v.isFeatured !== undefined,
        { message: 'Provide at least one flag to update' }
      ),
  }),
  asyncHandler(async (req, res) => {
    const fields = [];
    const params = [];
    if (req.body.isActive !== undefined) {
      fields.push('is_active = ?');
      params.push(req.body.isActive ? 1 : 0);
    }
    if (req.body.isVerified !== undefined) {
      fields.push('is_verified = ?');
      params.push(req.body.isVerified ? 1 : 0);
    }
    if (req.body.isFeatured !== undefined) {
      fields.push('is_featured = ?');
      params.push(req.body.isFeatured ? 1 : 0);
    }
    params.push(req.params.cafeId);

    const [result] = await getPool().execute(
      `UPDATE cafes SET ${fields.join(', ')} WHERE id = ?`,
      params
    );
    if (result.affectedRows === 0) {
      throw new AppError(404, 'CAFE_NOT_FOUND', 'Cafe not found');
    }
    const [rows] = await getPool().execute('SELECT * FROM cafes WHERE id = ? LIMIT 1', [
      req.params.cafeId,
    ]);
    logAdminAction(req, 'feature_cafe', { cafeId: req.params.cafeId, ...req.body });
    res.json({ success: true, cafe: serializeCafe(rows[0]) });
  })
);

// Staff assignment
router.post(
  '/cafes/:cafeId/staff',
  validate({
    body: z.object({
      userId: z.string().min(1).max(36),
      role: z.enum(['owner', 'manager', 'staff']).default('owner'),
    }),
  }),
  asyncHandler(async (req, res) => {
    await getPool().execute(
      `INSERT INTO cafe_staff (id, cafe_id, user_id, role, is_active)
       VALUES (?, ?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE role = VALUES(role), is_active = 1`,
      [uuidv4(), req.params.cafeId, req.body.userId, req.body.role]
    );
    logAdminAction(req, 'assign_cafe_staff', {
      cafeId: req.params.cafeId,
      userId: req.body.userId,
      role: req.body.role,
    });
    res.status(201).json({ success: true });
  })
);

router.delete(
  '/cafes/:cafeId/staff/:userId',
  asyncHandler(async (req, res) => {
    await getPool().execute('DELETE FROM cafe_staff WHERE cafe_id = ? AND user_id = ?', [
      req.params.cafeId,
      req.params.userId,
    ]);
    logAdminAction(req, 'remove_cafe_staff', {
      cafeId: req.params.cafeId,
      userId: req.params.userId,
    });
    res.json({ success: true });
  })
);

// Admin Menu CRUD
router.post(
  '/cafes/:cafeId/menu',
  validate({ body: menuItemBodySchema }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const id = `cmi_${uuidv4().slice(0, 12)}`;
    await getPool().execute(
      `INSERT INTO cafe_menu_items (
         id, cafe_id, name, description, category, price_paise, discounted_price_paise,
         offer_label, image_url, is_veg, is_available, is_bestseller, display_order
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        req.params.cafeId,
        b.name,
        b.description,
        b.category,
        b.pricePaise,
        b.discountedPricePaise ?? null,
        b.offerLabel || null,
        b.imageUrl || null,
        b.isVeg ? 1 : 0,
        b.isAvailable ? 1 : 0,
        b.isBestseller ? 1 : 0,
        b.displayOrder,
      ]
    );
    const [rows] = await getPool().execute('SELECT * FROM cafe_menu_items WHERE id = ? LIMIT 1', [id]);
    logAdminAction(req, 'create_cafe_menu_item', { cafeId: req.params.cafeId, itemId: id });
    res.status(201).json({ success: true, item: serializeMenuItem(rows[0]) });
  })
);

router.patch(
  '/cafes/:cafeId/menu/:itemId',
  validate({ body: menuItemBodySchema.innerType().partial() }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const fields = [];
    const params = [];
    if (b.name !== undefined) { fields.push('name = ?'); params.push(b.name); }
    if (b.description !== undefined) { fields.push('description = ?'); params.push(b.description); }
    if (b.category !== undefined) { fields.push('category = ?'); params.push(b.category); }
    if (b.pricePaise !== undefined) { fields.push('price_paise = ?'); params.push(b.pricePaise); }
    if (b.discountedPricePaise !== undefined) { fields.push('discounted_price_paise = ?'); params.push(b.discountedPricePaise); }
    if (b.offerLabel !== undefined) { fields.push('offer_label = ?'); params.push(b.offerLabel); }
    if (b.imageUrl !== undefined) { fields.push('image_url = ?'); params.push(b.imageUrl); }
    if (b.isVeg !== undefined) { fields.push('is_veg = ?'); params.push(b.isVeg ? 1 : 0); }
    if (b.isAvailable !== undefined) { fields.push('is_available = ?'); params.push(b.isAvailable ? 1 : 0); }
    if (b.isBestseller !== undefined) { fields.push('is_bestseller = ?'); params.push(b.isBestseller ? 1 : 0); }
    if (b.displayOrder !== undefined) { fields.push('display_order = ?'); params.push(b.displayOrder); }
    if (fields.length === 0) {
      throw new AppError(400, 'NO_CHANGES', 'Provide at least one field to update');
    }
    params.push(req.params.itemId, req.params.cafeId);
    const [result] = await getPool().execute(
      `UPDATE cafe_menu_items SET ${fields.join(', ')} WHERE id = ? AND cafe_id = ?`,
      params
    );
    if (result.affectedRows === 0) {
      throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item not found');
    }
    const [rows] = await getPool().execute('SELECT * FROM cafe_menu_items WHERE id = ? LIMIT 1', [
      req.params.itemId,
    ]);
    logAdminAction(req, 'update_cafe_menu_item', {
      cafeId: req.params.cafeId,
      itemId: req.params.itemId,
    });
    res.json({ success: true, item: serializeMenuItem(rows[0]) });
  })
);

router.delete(
  '/cafes/:cafeId/menu/:itemId',
  asyncHandler(async (req, res) => {
    const [result] = await getPool().execute(
      'DELETE FROM cafe_menu_items WHERE id = ? AND cafe_id = ?',
      [req.params.itemId, req.params.cafeId]
    );
    if (result.affectedRows === 0) {
      throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item not found');
    }
    logAdminAction(req, 'delete_cafe_menu_item', {
      cafeId: req.params.cafeId,
      itemId: req.params.itemId,
    });
    res.json({ success: true });
  })
);

// Admin Offers CRUD
router.post(
  '/cafes/:cafeId/offers',
  validate({ body: offerBodySchema }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const id = `cofr_${uuidv4().slice(0, 12)}`;
    const isFree =
      b.isFreeClaim !== undefined
        ? b.isFreeClaim
        : b.offerType !== 'paid_voucher' && (b.pricePaise || 0) === 0;
    const badge = computeOfferBadge(b);
    await getPool().execute(
      `INSERT INTO cafe_offers (
         id, cafe_id, title, description, offer_type, offer_badge,
         discount_percent, discount_flat_paise, price_paise, min_spend_paise,
         max_discount_paise, is_free_claim, total_limit, per_user_limit,
         starts_at, expires_at, terms_and_conditions, is_active
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        req.params.cafeId,
        b.title,
        b.description,
        b.offerType,
        badge,
        b.discountPercent ?? null,
        b.discountFlatPaise ?? null,
        isFree ? 0 : b.pricePaise,
        b.minSpendPaise,
        b.maxDiscountPaise,
        isFree ? 1 : 0,
        b.totalLimit ?? null,
        b.perUserLimit,
        b.startsAt ? new Date(b.startsAt) : null,
        b.expiresAt ? new Date(b.expiresAt) : null,
        b.termsAndConditions,
        b.isActive ? 1 : 0,
      ]
    );
    const [rows] = await getPool().execute('SELECT * FROM cafe_offers WHERE id = ? LIMIT 1', [id]);
    logAdminAction(req, 'create_cafe_offer', { cafeId: req.params.cafeId, offerId: id });
    res.status(201).json({ success: true, offer: serializeOffer(rows[0]) });
  })
);

router.patch(
  '/cafes/:cafeId/offers/:offerId',
  validate({ body: offerBodySchema.partial() }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const fields = [];
    const params = [];
    if (b.title !== undefined) { fields.push('title = ?'); params.push(b.title); }
    if (b.description !== undefined) { fields.push('description = ?'); params.push(b.description); }
    if (b.offerType !== undefined) { fields.push('offer_type = ?'); params.push(b.offerType); }
    if (b.offerBadge !== undefined) { fields.push('offer_badge = ?'); params.push(b.offerBadge); }
    if (b.discountPercent !== undefined) { fields.push('discount_percent = ?'); params.push(b.discountPercent); }
    if (b.discountFlatPaise !== undefined) { fields.push('discount_flat_paise = ?'); params.push(b.discountFlatPaise); }
    if (b.pricePaise !== undefined) { fields.push('price_paise = ?'); params.push(b.pricePaise); }
    if (b.minSpendPaise !== undefined) { fields.push('min_spend_paise = ?'); params.push(b.minSpendPaise); }
    if (b.maxDiscountPaise !== undefined) { fields.push('max_discount_paise = ?'); params.push(b.maxDiscountPaise); }
    if (b.isFreeClaim !== undefined) { fields.push('is_free_claim = ?'); params.push(b.isFreeClaim ? 1 : 0); }
    if (b.totalLimit !== undefined) { fields.push('total_limit = ?'); params.push(b.totalLimit); }
    if (b.perUserLimit !== undefined) { fields.push('per_user_limit = ?'); params.push(b.perUserLimit); }
    if (b.startsAt !== undefined) { fields.push('starts_at = ?'); params.push(b.startsAt ? new Date(b.startsAt) : null); }
    if (b.expiresAt !== undefined) { fields.push('expires_at = ?'); params.push(b.expiresAt ? new Date(b.expiresAt) : null); }
    if (b.termsAndConditions !== undefined) { fields.push('terms_and_conditions = ?'); params.push(b.termsAndConditions); }
    if (b.isActive !== undefined) { fields.push('is_active = ?'); params.push(b.isActive ? 1 : 0); }
    if (fields.length === 0) {
      throw new AppError(400, 'NO_CHANGES', 'Provide at least one field to update');
    }
    params.push(req.params.offerId, req.params.cafeId);
    const [result] = await getPool().execute(
      `UPDATE cafe_offers SET ${fields.join(', ')} WHERE id = ? AND cafe_id = ?`,
      params
    );
    if (result.affectedRows === 0) {
      throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    }
    const [rows] = await getPool().execute('SELECT * FROM cafe_offers WHERE id = ? LIMIT 1', [
      req.params.offerId,
    ]);
    logAdminAction(req, 'update_cafe_offer', {
      cafeId: req.params.cafeId,
      offerId: req.params.offerId,
    });
    res.json({ success: true, offer: serializeOffer(rows[0]) });
  })
);

router.delete(
  '/cafes/:cafeId/offers/:offerId',
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const [[couponCnt]] = await pool.execute(
      'SELECT COUNT(*) AS cnt FROM cafe_coupons WHERE offer_id = ? AND cafe_id = ?',
      [req.params.offerId, req.params.cafeId]
    );
    if (Number(couponCnt.cnt || 0) > 0) {
      const [upd] = await pool.execute(
        'UPDATE cafe_offers SET is_active = 0 WHERE id = ? AND cafe_id = ?',
        [req.params.offerId, req.params.cafeId]
      );
      if (upd.affectedRows === 0) {
        throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer not found');
      }
      logAdminAction(req, 'soft_delete_cafe_offer', {
        cafeId: req.params.cafeId,
        offerId: req.params.offerId,
      });
      return res.json({
        success: true,
        softDeleted: true,
        message: 'Offer deactivated to preserve claimed coupon history.',
      });
    }
    const [result] = await pool.execute(
      'DELETE FROM cafe_offers WHERE id = ? AND cafe_id = ?',
      [req.params.offerId, req.params.cafeId]
    );
    if (result.affectedRows === 0) {
      throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    }
    logAdminAction(req, 'delete_cafe_offer', {
      cafeId: req.params.cafeId,
      offerId: req.params.offerId,
    });
    res.json({ success: true, softDeleted: false });
  })
);

// GET /api/admin/cafe-coupons — audit log (does NOT touch GET /api/admin/coupons)
router.get(
  '/cafe-coupons',
  asyncHandler(async (req, res) => {
    const cafeId = String(req.query.cafeId || '').trim();
    const status = String(req.query.status || '').trim().toUpperCase();
    const search = String(req.query.search || '').trim().toLowerCase();

    const where = [];
    const params = [];
    if (cafeId) {
      where.push('cc.cafe_id = ?');
      params.push(cafeId);
    }
    if (status && CAFE_COUPON_STATUSES.includes(status)) {
      where.push('cc.status = ?');
      params.push(status);
    }
    if (search) {
      const q = `%${search}%`;
      where.push(
        '(LOWER(cc.redemption_code) LIKE ? OR LOWER(cc.cafe_name_snapshot) LIKE ? OR LOWER(cc.offer_title_snapshot) LIKE ? OR LOWER(u.email) LIKE ?)'
      );
      params.push(q, q, q, q);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const [rows] = await getPool().execute(
      `SELECT cc.*, u.email AS user_email, u.first_name AS user_first_name, u.last_name AS user_last_name
       FROM cafe_coupons cc
       LEFT JOIN users u ON u.id = cc.user_id
       ${whereSql}
       ORDER BY cc.claimed_at DESC
       LIMIT 200`,
      params
    );

    res.json({ success: true, coupons: rows.map(serializeCoupon) });
  })
);

module.exports = router;
