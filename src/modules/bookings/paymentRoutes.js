const express = require('express');
const { z } = require('zod');
const { verifyJwt } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { asyncHandler } = require('../../middleware/errorHandler');
const bookingService = require('./bookingService');

const router = express.Router();

router.post(
  '/verify',
  verifyJwt,
  validate({
    body: z.object({
      bookingId: z.string().min(1),
      razorpayOrderId: z.string().min(1),
      razorpayPaymentId: z.string().min(1),
      razorpaySignature: z.string().min(1),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await bookingService.verifyPayment(req.user.id, req.body);
    res.json(result);
  })
);

module.exports = router;
