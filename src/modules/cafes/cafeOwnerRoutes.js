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
  serializeCoupon,
  computeOfferBadge,
  menuItemBodySchema,
  offerBodySchema,
} = require('./cafeService');

const router = express.Router();

router.use(verifyJwt);

async function requireCafeStaffRole(req, _res, next) {
  try {
    const cafeId = req.params.cafeId;
    if (!cafeId) {
      return next(new AppError(400, 'MISSING_CAFE_ID', 'Cafe ID is required'));
    }
    if (req.user.role === 'admin') {
      req.cafeStaffRole = 'admin';
      return next();
    }
    const [rows] = await getPool().execute(
      'SELECT role FROM cafe_staff WHERE cafe_id = ? AND user_id = ? AND is_active = 1 LIMIT 1',
      [cafeId, req.user.id]
    );
    if (rows.length === 0) {
      return next(new AppError(403, 'FORBIDDEN', 'You do not have staff access to this cafe'));
    }
    req.cafeStaffRole = rows[0].role;
    return next();
  } catch (err) {
    return next(err);
  }
}

// GET /api/cafe-owner/cafes — list cafes accessible to this owner/staff (or all for admin)
router.get(
  '/cafes',
  asyncHandler(async (req, res) => {
    const pool = getPool();
    let rows;
    if (req.user.role === 'admin') {
      [rows] = await pool.execute('SELECT * FROM cafes ORDER BY created_at DESC');
    } else {
      [rows] = await pool.execute(
        `SELECT c.*, cs.role AS staff_role
         FROM cafe_staff cs
         JOIN cafes c ON c.id = cs.cafe_id
         WHERE cs.user_id = ? AND cs.is_active = 1
         ORDER BY c.name ASC`,
        [req.user.id]
      );
      if (rows.length === 0) {
        throw new AppError(403, 'FORBIDDEN', 'No cafe owner or staff access assigned to this account');
      }
    }

    res.json({
      success: true,
      cafes: rows.map((r) => ({
        ...serializeCafe(r),
        staffRole: req.user.role === 'admin' ? 'admin' : r.staff_role || 'staff',
      })),
    });
  })
);

// GET /api/cafe-owner/cafes/:cafeId/summary
router.get(
  '/cafes/:cafeId/summary',
  requireCafeStaffRole,
  asyncHandler(async (req, res) => {
    const cafeId = req.params.cafeId;
    const pool = getPool();
    const [[offerRow]] = await pool.execute(
      `SELECT COUNT(*) AS totalActiveOffers FROM cafe_offers
       WHERE cafe_id = ? AND is_active = 1`,
      [cafeId]
    );
    const [[couponRow]] = await pool.execute(
      `SELECT
         SUM(CASE WHEN status IN ('ACTIVE', 'REDEEMED', 'EXPIRED') THEN 1 ELSE 0 END) AS totalCouponsIssued,
         SUM(CASE WHEN status = 'REDEEMED' THEN 1 ELSE 0 END) AS totalCouponsRedeemed,
         COALESCE(SUM(CASE WHEN status IN ('ACTIVE', 'REDEEMED') THEN amount_paid_paise ELSE 0 END), 0) AS totalRevenuePaise
       FROM cafe_coupons WHERE cafe_id = ?`,
      [cafeId]
    );
    const [[menuRow]] = await pool.execute(
      'SELECT COUNT(*) AS totalMenuItems FROM cafe_menu_items WHERE cafe_id = ?',
      [cafeId]
    );

    res.json({
      success: true,
      summary: {
        totalActiveOffers: Number(offerRow.totalActiveOffers || 0),
        totalCouponsIssued: Number(couponRow.totalCouponsIssued || 0),
        totalCouponsRedeemed: Number(couponRow.totalCouponsRedeemed || 0),
        totalRevenuePaise: Number(couponRow.totalRevenuePaise || 0),
        totalMenuItems: Number(menuRow.totalMenuItems || 0),
      },
    });
  })
);

// PATCH /api/cafe-owner/cafes/:cafeId — owner/manager edit basic cafe details
router.patch(
  '/cafes/:cafeId',
  requireCafeStaffRole,
  validate({
    body: z.object({
      shortDescription: z.string().max(280).optional(),
      about: z.string().max(4000).optional(),
      openingHours: z.string().max(120).optional(),
      isOpenNow: z.boolean().optional(),
      phone: z.string().max(32).nullable().optional(),
      email: z.string().email().max(255).nullable().optional(),
      instagramHandle: z.string().max(80).nullable().optional(),
      averageCostForTwoRupees: z.number().int().min(0).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const fields = [];
    const params = [];
    if (b.shortDescription !== undefined) {
      fields.push('short_description = ?');
      params.push(b.shortDescription);
    }
    if (b.about !== undefined) {
      fields.push('about = ?');
      params.push(b.about);
    }
    if (b.openingHours !== undefined) {
      fields.push('opening_hours = ?');
      params.push(b.openingHours);
    }
    if (b.isOpenNow !== undefined) {
      fields.push('is_open_now = ?');
      params.push(b.isOpenNow ? 1 : 0);
    }
    if (b.phone !== undefined) {
      fields.push('phone = ?');
      params.push(b.phone);
    }
    if (b.email !== undefined) {
      fields.push('email = ?');
      params.push(b.email);
    }
    if (b.instagramHandle !== undefined) {
      fields.push('instagram_handle = ?');
      params.push(b.instagramHandle);
    }
    if (b.averageCostForTwoRupees !== undefined) {
      fields.push('average_cost_for_two_rupees = ?');
      params.push(b.averageCostForTwoRupees);
    }
    if (fields.length === 0) {
      throw new AppError(400, 'NO_CHANGES', 'Provide at least one field to update');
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
    res.json({ success: true, cafe: serializeCafe(rows[0]) });
  })
);

// GET /api/cafe-owner/cafes/:cafeId/coupons
router.get(
  '/cafes/:cafeId/coupons',
  requireCafeStaffRole,
  asyncHandler(async (req, res) => {
    const [rows] = await getPool().execute(
      `SELECT cc.*, u.email AS user_email, u.first_name AS user_first_name, u.last_name AS user_last_name
       FROM cafe_coupons cc
       LEFT JOIN users u ON u.id = cc.user_id
       WHERE cc.cafe_id = ?
       ORDER BY cc.claimed_at DESC
       LIMIT 200`,
      [req.params.cafeId]
    );
    res.json({ success: true, coupons: rows.map(serializeCoupon) });
  })
);

// POST /api/cafe-owner/cafes/:cafeId/coupons/verify — preview only
router.post(
  '/cafes/:cafeId/coupons/verify',
  requireCafeStaffRole,
  validate({
    body: z.object({
      code: z.string().trim().min(3).max(64),
    }),
  }),
  asyncHandler(async (req, res) => {
    const code = req.body.code.trim().toUpperCase();
    const [rows] = await getPool().execute(
      `SELECT cc.*, u.email AS user_email, u.first_name AS user_first_name, u.last_name AS user_last_name
       FROM cafe_coupons cc
       LEFT JOIN users u ON u.id = cc.user_id
       WHERE cc.cafe_id = ? AND UPPER(cc.redemption_code) = ?
       LIMIT 1`,
      [req.params.cafeId, code]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'COUPON_NOT_FOUND', 'No coupon found for this code at this cafe');
    }
    const c = rows[0];
    const isExpired = c.expires_at && new Date(c.expires_at).getTime() < Date.now();
    const validForRedemption = c.status === 'ACTIVE' && !isExpired;
    res.json({
      success: true,
      valid: validForRedemption,
      reason: validForRedemption
        ? null
        : isExpired
        ? 'Coupon has expired'
        : `Coupon status is ${c.status}`,
      coupon: serializeCoupon(c),
    });
  })
);

// POST /api/cafe-owner/cafes/:cafeId/coupons/redeem — atomic SELECT ... FOR UPDATE
router.post(
  '/cafes/:cafeId/coupons/redeem',
  requireCafeStaffRole,
  validate({
    body: z.object({
      code: z.string().trim().min(3).max(64),
    }),
  }),
  asyncHandler(async (req, res) => {
    const code = req.body.code.trim().toUpperCase();
    const cafeId = req.params.cafeId;

    const redeemed = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        `SELECT * FROM cafe_coupons
         WHERE cafe_id = ? AND UPPER(redemption_code) = ?
         LIMIT 1 FOR UPDATE`,
        [cafeId, code]
      );
      if (rows.length === 0) {
        throw new AppError(404, 'COUPON_NOT_FOUND', 'No coupon found for this code at this cafe');
      }
      const c = rows[0];
      if (c.status === 'REDEEMED') {
        throw new AppError(409, 'ALREADY_REDEEMED', 'This coupon has already been redeemed');
      }
      if (c.status !== 'ACTIVE') {
        throw new AppError(400, 'COUPON_NOT_ACTIVE', `Coupon cannot be redeemed (status: ${c.status})`);
      }
      if (c.expires_at && new Date(c.expires_at).getTime() < Date.now()) {
        await conn.execute(`UPDATE cafe_coupons SET status = 'EXPIRED' WHERE id = ?`, [c.id]);
        throw new AppError(400, 'COUPON_EXPIRED', 'This coupon has expired');
      }

      await conn.execute(
        `UPDATE cafe_coupons
         SET status = 'REDEEMED',
             redeemed_at = CURRENT_TIMESTAMP(3),
             redeemed_by_user_id = ?
         WHERE id = ?`,
        [req.user.id, c.id]
      );
      const [updated] = await conn.execute('SELECT * FROM cafe_coupons WHERE id = ? LIMIT 1', [
        c.id,
      ]);
      return serializeCoupon(updated[0]);
    });

    res.json({ success: true, coupon: redeemed });
  })
);

// Owner Menu CRUD
router.post(
  '/cafes/:cafeId/menu',
  requireCafeStaffRole,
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
    res.status(201).json({ success: true, item: serializeMenuItem(rows[0]) });
  })
);

router.patch(
  '/cafes/:cafeId/menu/:itemId',
  requireCafeStaffRole,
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
    res.json({ success: true, item: serializeMenuItem(rows[0]) });
  })
);

router.delete(
  '/cafes/:cafeId/menu/:itemId',
  requireCafeStaffRole,
  asyncHandler(async (req, res) => {
    const [result] = await getPool().execute(
      'DELETE FROM cafe_menu_items WHERE id = ? AND cafe_id = ?',
      [req.params.itemId, req.params.cafeId]
    );
    if (result.affectedRows === 0) {
      throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item not found');
    }
    res.json({ success: true });
  })
);

// Owner Offers CRUD
router.post(
  '/cafes/:cafeId/offers',
  requireCafeStaffRole,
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
    res.status(201).json({ success: true, offer: serializeOffer(rows[0]) });
  })
);

router.patch(
  '/cafes/:cafeId/offers/:offerId',
  requireCafeStaffRole,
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
    res.json({ success: true, offer: serializeOffer(rows[0]) });
  })
);

router.delete(
  '/cafes/:cafeId/offers/:offerId',
  requireCafeStaffRole,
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
    res.json({ success: true, softDeleted: false });
  })
);

module.exports = router;
