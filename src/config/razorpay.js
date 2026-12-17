const crypto = require('crypto');
const Razorpay = require('razorpay');
const { env } = require('./env');

let razorpayClient = null;
let mockRazorpay = null;

function setMockRazorpay(mockImpl) {
  mockRazorpay = mockImpl;
}

function getRazorpayClient() {
  if (mockRazorpay) return mockRazorpay;
  if (razorpayClient) return razorpayClient;
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    return null;
  }
  razorpayClient = new Razorpay({
    key_id: env.RAZORPAY_KEY_ID,
    key_secret: env.RAZORPAY_KEY_SECRET,
  });
  return razorpayClient;
}

async function createOrder({ amountPaise, currency = 'INR', receipt, notes = {} }) {
  const client = getRazorpayClient();
  if (!client) {
    if (env.NODE_ENV === 'production') {
      throw new Error('Razorpay credentials are not configured');
    }
    return {
      id: `order_dev_${crypto.randomBytes(8).toString('hex')}`,
      amount: amountPaise,
      currency,
      receipt,
      status: 'created',
    };
  }
  return client.orders.create({
    amount: amountPaise,
    currency,
    receipt,
    notes,
  });
}

async function createRefund({ paymentId, amountPaise, notes = {} }) {
  const client = getRazorpayClient();
  if (!client) {
    if (env.NODE_ENV === 'production') {
      throw new Error('Razorpay credentials are not configured');
    }
    return {
      id: `rfnd_dev_${crypto.randomBytes(8).toString('hex')}`,
      payment_id: paymentId,
      amount: amountPaise,
      status: 'processed',
    };
  }
  return client.payments.refund(paymentId, {
    amount: amountPaise,
    notes,
  });
}

function timingSafeHexEquals(expectedHex, providedHex) {
  if (!expectedHex || !providedHex || typeof providedHex !== 'string') return false;
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(providedHex.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function verifyPaymentSignature({ razorpayOrderId, razorpayPaymentId, razorpaySignature }) {
  const secret = env.RAZORPAY_KEY_SECRET;
  if (!secret) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
  return timingSafeHexEquals(expected, razorpaySignature);
}

function verifyWebhookSignature(rawBodyBuffer, signatureHeader) {
  const secret = env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !rawBodyBuffer || !signatureHeader) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(rawBodyBuffer)
    .digest('hex');
  return timingSafeHexEquals(expected, signatureHeader);
}

module.exports = {
  getRazorpayClient,
  setMockRazorpay,
  createOrder,
  createRefund,
  verifyPaymentSignature,
  verifyWebhookSignature,
};
