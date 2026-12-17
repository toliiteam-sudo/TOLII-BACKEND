const express = require('express');
const { z } = require('zod');
const { getPool } = require('../../config/db');
const { optionalJwt } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const { evaluateCouponRow, evaluateCouponByCode } = require('./couponService');

const router = express.Router();

async function resolveSportName(pool, sportId, sportName) {
  if (sportName) return sportName;
  if (!sportId) return null;
  const [rows] = await pool.execute(
    'SELECT name FROM sports_categories WHERE id = ? OR slug = ? OR LOWER(name) = LOWER(?) LIMIT 1',
    [sportId, sportId, sportId]
  );
  return rows.length > 0 ? rows[0].name : sportId;
}

router.get(
  '/',
  optionalJwt,
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const userId = req.user?.id || req.query.userId || null;
    const venueId = req.query.venueId || null;
    const amountPaise = Number(req.query.amountPaise || 0);
    const sportName = await resolveSportName(pool, req.query.sportId, req.query.sportName);

    const [coupons] = await pool.execute(
      'SELECT * FROM coupons WHERE is_active = 1 ORDER BY min_booking_paise ASC, code ASC'
    );

    const evaluated = [];
    for (const c of coupons) {
      evaluated.push(
        await evaluateCouponRow(pool, c, {
          userId,
          venueId,
          sportName,
          amountPaise,
        })
      );
    }

    res.json({
      success: true,
      coupons: evaluated,
    });
  })
);

router.post(
  '/validate',
  optionalJwt,
  validate({
    body: z.object({
      code: z.string().min(1).max(40),
      venueId: z.string().optional(),
      sportId: z.string().optional(),
      sportName: z.string().optional(),
      amountPaise: z.number().int().min(0),
      bookingDate: z.string().optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const userId = req.user?.id || null;
    const sportName = await resolveSportName(pool, req.body.sportId, req.body.sportName);

    const result = await evaluateCouponByCode(pool, req.body.code, {
      userId,
      venueId: req.body.venueId,
      sportName,
      amountPaise: req.body.amountPaise,
    });

    if (!result) {
      throw new AppError(404, 'COUPON_NOT_FOUND', 'Coupon code not found');
    }

    res.json({
      success: true,
      ...result,
    });
  })
);

module.exports = router;
