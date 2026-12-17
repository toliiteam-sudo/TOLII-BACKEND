const express = require('express');
const { asyncHandler } = require('../../middleware/errorHandler');
const bookingService = require('./bookingService');

const router = express.Router();

router.post(
  '/razorpay',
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
