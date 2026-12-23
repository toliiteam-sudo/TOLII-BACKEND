const express = require('express');
const { z } = require('zod');
const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../../config/db');
const { env } = require('../../config/env');
const { createOrder, verifyPaymentSignature } = require('../../config/razorpay');
const { verifyJwt } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const {
  CAFE_COUPON_STATUSES,
  generateRedemptionCode,
  buildQrPayload,
  serializeCoupon,
  activateCafeCouponTx,
} = require('./cafeService');

const router = express.Router();

// POST /api/cafe-offers/:offerId/prepare — claim free offer or prepare Razorpay order
router.post(
  '/cafe-offers/:offerId/prepare',
  verifyJwt,
  validate({
    body: z
      .object({
        cafeId: z.string().min(1).max(36).optional(),
      })
      .optional(),
  }),
  asyncHandler(async (req, res) => {
    const offerId = req.params.offerId;
    const requestedCafeId = req.body?.cafeId;

    const result = await withTransaction(async (conn) => {
      const [offerRows] = await conn.execute(
        'SELECT * FROM cafe_offers WHERE id = ? LIMIT 1 FOR UPDATE',
        [offerId]
      );
      if (offerRows.length === 0) {
        throw new AppError(404, 'OFFER_NOT_FOUND', 'Cafe offer not found');
      }
      const offer = offerRows[0];

      if (requestedCafeId && offer.cafe_id !== requestedCafeId) {
        throw new AppError(400, 'CAFE_OFFER_MISMATCH', 'Offer does not belong to the specified cafe');
      }
      if (!offer.is_active) {
        throw new AppError(400, 'OFFER_INACTIVE', 'This offer is no longer active');
      }

      const now = Date.now();
      if (offer.starts_at && new Date(offer.starts_at).getTime() > now) {
        throw new AppError(400, 'OFFER_NOT_STARTED', 'This offer is not active yet');
      }
      if (offer.expires_at && new Date(offer.expires_at).getTime() < now) {
        throw new AppError(400, 'OFFER_EXPIRED', 'This offer has expired');
      }

      const [cafeRows] = await conn.execute(
        'SELECT id, name, is_active FROM cafes WHERE id = ? LIMIT 1',
        [offer.cafe_id]
      );
      if (cafeRows.length === 0 || !cafeRows[0].is_active) {
        throw new AppError(404, 'CAFE_NOT_FOUND', 'Cafe not found or inactive');
      }
      const cafe = cafeRows[0];

      if (offer.total_limit !== null && Number(offer.claimed_count) >= Number(offer.total_limit)) {
        throw new AppError(409, 'OFFER_LIMIT_REACHED', 'Offer claim limit has been reached');
      }

      const [[userCountRow]] = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM cafe_coupons
         WHERE offer_id = ? AND user_id = ? AND status IN ('ACTIVE', 'REDEEMED')`,
        [offer.id, req.user.id]
      );
      if (Number(userCountRow.cnt || 0) >= Number(offer.per_user_limit || 1)) {
        throw new AppError(
          409,
          'PER_USER_LIMIT_REACHED',
          'You have already claimed the maximum allowed coupons for this offer'
        );
      }

      const serverAmountPaise = offer.is_free_claim ? 0 : Math.max(0, Number(offer.price_paise || 0));
      const isFree = Boolean(offer.is_free_claim) || serverAmountPaise === 0;
      const couponId = `ccpn_${uuidv4().replace(/-/g, '').slice(0, 18)}`;
      const redemptionCode = generateRedemptionCode();
      const qrPayload = buildQrPayload(couponId, redemptionCode);

      let razorpayOrderId = null;
      if (!isFree) {
        const order = await createOrder({
          amountPaise: serverAmountPaise,
          currency: 'INR',
          receipt: couponId,
          notes: {
            type: 'cafe_offer',
            couponId,
            offerId: offer.id,
            cafeId: cafe.id,
            userId: req.user.id,
          },
        });
        razorpayOrderId = order.id;
      }

      const status = isFree ? 'ACTIVE' : 'PENDING_PAYMENT';
      await conn.execute(
        `INSERT INTO cafe_coupons (
           id, cafe_id, offer_id, user_id, redemption_code, qr_payload, status,
           amount_paid_paise, currency, razorpay_order_id,
           cafe_name_snapshot, offer_title_snapshot, offer_badge_snapshot, terms_snapshot,
           expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?)`,
        [
          couponId,
          cafe.id,
          offer.id,
          req.user.id,
          redemptionCode,
          qrPayload,
          status,
          serverAmountPaise,
          razorpayOrderId,
          cafe.name,
          offer.title,
          offer.offer_badge || '',
          offer.terms_and_conditions || '',
          offer.expires_at || null,
        ]
      );

      if (isFree) {
        await conn.execute(
          'UPDATE cafe_offers SET claimed_count = claimed_count + 1 WHERE id = ?',
          [offer.id]
        );
      }

      const [savedRows] = await conn.execute('SELECT * FROM cafe_coupons WHERE id = ? LIMIT 1', [
        couponId,
      ]);

      return {
        isFree,
        couponId,
        razorpayOrderId,
        amountPaise: serverAmountPaise,
        coupon: serializeCoupon(savedRows[0]),
      };
    });

    if (result.isFree) {
      return res.status(201).json({
        success: true,
        isFreeClaim: true,
        couponId: result.couponId,
        amountPaise: 0,
        currency: 'INR',
        coupon: result.coupon,
      });
    }

    return res.status(201).json({
      success: true,
      isFreeClaim: false,
      couponId: result.couponId,
      razorpayOrderId: result.razorpayOrderId,
      amountPaise: result.amountPaise,
      currency: 'INR',
      keyId: env.RAZORPAY_KEY_ID || '',
      coupon: result.coupon,
    });
  })
);

// POST /api/cafe-payments/verify — HMAC-SHA256 verification (timingSafeEqual)
router.post(
  '/cafe-payments/verify',
  verifyJwt,
  validate({
    body: z.object({
      couponId: z.string().min(1).max(36),
      razorpayOrderId: z.string().min(1).max(80),
      razorpayPaymentId: z.string().min(1).max(80),
      razorpaySignature: z.string().min(1).max(256),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { couponId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body;
    const valid = verifyPaymentSignature({
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
    });
    if (!valid) {
      throw new AppError(400, 'INVALID_PAYMENT_SIGNATURE', 'Payment signature verification failed');
    }

    const coupon = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        'SELECT * FROM cafe_coupons WHERE id = ? AND user_id = ? LIMIT 1 FOR UPDATE',
        [couponId, req.user.id]
      );
      if (rows.length === 0) {
        throw new AppError(404, 'COUPON_NOT_FOUND', 'Cafe coupon not found');
      }
      const existing = rows[0];
      if (existing.razorpay_order_id !== razorpayOrderId) {
        throw new AppError(400, 'ORDER_MISMATCH', 'Razorpay order ID does not match this coupon');
      }
      const outcome = await activateCafeCouponTx(conn, existing, razorpayPaymentId);
      return serializeCoupon(outcome.coupon);
    });

    res.json({ success: true, coupon });
  })
);

// POST /api/cafe-coupons/:couponId/cancel-pending
router.post(
  '/cafe-coupons/:couponId/cancel-pending',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const coupon = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        'SELECT * FROM cafe_coupons WHERE id = ? AND user_id = ? LIMIT 1 FOR UPDATE',
        [req.params.couponId, req.user.id]
      );
      if (rows.length === 0) {
        throw new AppError(404, 'COUPON_NOT_FOUND', 'Cafe coupon not found');
      }
      const existing = rows[0];
      if (existing.status === 'PENDING_PAYMENT') {
        await conn.execute(
          `UPDATE cafe_coupons SET status = 'CANCELLED' WHERE id = ?`,
          [existing.id]
        );
      }
      const [updated] = await conn.execute('SELECT * FROM cafe_coupons WHERE id = ? LIMIT 1', [
        existing.id,
      ]);
      return serializeCoupon(updated[0]);
    });

    res.json({ success: true, coupon });
  })
);

// GET /api/cafe-coupons/me — user's claimed café coupons
router.get(
  '/cafe-coupons/me',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const status = String(req.query.status || '').trim().toUpperCase();
    const where = ['user_id = ?'];
    const params = [req.user.id];

    if (status && CAFE_COUPON_STATUSES.includes(status)) {
      where.push('status = ?');
      params.push(status);
    }

    const [rows] = await getPool().execute(
      `SELECT * FROM cafe_coupons
       WHERE ${where.join(' AND ')}
       ORDER BY claimed_at DESC
       LIMIT 100`,
      params
    );

    res.json({
      success: true,
      coupons: rows.map(serializeCoupon),
    });
  })
);

module.exports = router;
