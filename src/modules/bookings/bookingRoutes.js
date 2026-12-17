const express = require('express');
const { z } = require('zod');
const { getPool } = require('../../config/db');
const { verifyJwt } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const bookingService = require('./bookingService');

const router = express.Router();

router.get(
  '/availability',
  validate({
    query: z.object({
      venueId: z.string().min(1),
      courtId: z.string().min(1),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
    }),
  }),
  asyncHandler(async (req, res) => {
    const snapshot = await bookingService.getCourtAvailability(req.query);
    res.json(snapshot);
  })
);

router.get(
  '/me',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const [rows] = await getPool().execute(
      'SELECT * FROM bookings WHERE user_id = ? ORDER BY created_at DESC LIMIT 100',
      [req.user.id]
    );
    res.json({
      success: true,
      bookings: rows.map(bookingService.serializeBooking),
    });
  })
);

router.get(
  '/:bookingId',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const [rows] = await getPool().execute(
      'SELECT * FROM bookings WHERE id = ? AND user_id = ? LIMIT 1',
      [req.params.bookingId, req.user.id]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
    }
    res.json({
      success: true,
      booking: bookingService.serializeBooking(rows[0]),
    });
  })
);

router.post(
  '/prepare-payment',
  verifyJwt,
  validate({
    body: z.object({
      venueId: z.string().min(1),
      courtId: z.string().min(1),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      startTime: z.string().min(3),
      durationMinutes: z.number().int().min(30).max(480),
      couponCode: z.string().max(40).optional().nullable(),
      sportId: z.string().optional().nullable(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await bookingService.preparePayment(req.user.id, req.body);
    res.json(result);
  })
);

router.post(
  '/:bookingId/release-hold',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const result = await bookingService.releaseHold(req.user.id, req.params.bookingId);
    res.json(result);
  })
);

router.post(
  '/:bookingId/cancel',
  verifyJwt,
  asyncHandler(async (req, res) => {
    const result = await bookingService.cancelBooking(req.user.id, req.params.bookingId);
    res.json(result);
  })
);

router.patch(
  '/:bookingId/link-game',
  verifyJwt,
  validate({
    body: z.object({
      gameId: z.string().min(1).max(36),
    }),
  }),
  asyncHandler(async (req, res) => {
    const [result] = await getPool().execute(
      'UPDATE bookings SET created_game_id = ? WHERE id = ? AND user_id = ?',
      [req.body.gameId, req.params.bookingId, req.user.id]
    );
    if (result.affectedRows === 0) {
      throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
    }
    res.json({ success: true, bookingId: req.params.bookingId, createdGameId: req.body.gameId });
  })
);

router.post(
  '/webhook',
  asyncHandler(async (req, res) => {
    const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
    const signature = req.headers['x-razorpay-signature'];
    const result = await bookingService.processRazorpayWebhook({
      rawBody,
      signature,
      headers: req.headers,
      body: req.body || {},
    });
    res.json(result);
  })
);

module.exports = router;
