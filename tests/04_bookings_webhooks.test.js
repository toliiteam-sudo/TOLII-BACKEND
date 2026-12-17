const crypto = require('crypto');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const {
  setupTestDatabase,
  createTestUser,
  getFutureDateStr,
  teardownTests,
} = require('./helpers/testSetup');
const { createApp } = require('../src/app');
const { env } = require('../src/config/env');
const { getPool } = require('../src/config/db');
const { computeCancellationRefund } = require('../src/modules/bookings/bookingService');

function signPayment(orderId, paymentId) {
  return crypto
    .createHmac('sha256', env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

function signWebhook(payloadObj) {
  const raw = JSON.stringify(payloadObj);
  const sig = crypto.createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
  return { raw, sig };
}

describe('04. Booking Concurrency, Webhooks & Refunds', () => {
  let app;

  before(async () => {
    await setupTestDatabase();
    app = createApp();
  });

  after(async () => {
    await teardownTests();
  });

  it('allows only 1 winner (200) and rejects others (409) under concurrent overlapping prepare-payment', async () => {
    const u1 = await createTestUser({ username: 'conc_u1' });
    const u2 = await createTestUser({ username: 'conc_u2' });
    const u3 = await createTestUser({ username: 'conc_u3' });
    const date = getFutureDateStr(6);

    const [r1, r2, r3] = await Promise.all([
      request(app)
        .post('/api/bookings/prepare-payment')
        .set('Authorization', `Bearer ${u1.token}`)
        .send({
          venueId: 'venue_sidsar_arena',
          courtId: 'court_sidsar_cricket_1',
          date,
          startTime: '06:00 PM',
          durationMinutes: 60,
        }),
      request(app)
        .post('/api/bookings/prepare-payment')
        .set('Authorization', `Bearer ${u2.token}`)
        .send({
          venueId: 'venue_sidsar_arena',
          courtId: 'court_sidsar_cricket_1',
          date,
          startTime: '06:30 PM',
          durationMinutes: 60,
        }),
      request(app)
        .post('/api/bookings/prepare-payment')
        .set('Authorization', `Bearer ${u3.token}`)
        .send({
          venueId: 'venue_sidsar_arena',
          courtId: 'court_sidsar_cricket_1',
          date,
          startTime: '06:00 PM',
          durationMinutes: 90,
        }),
    ]);

    const statuses = [r1.status, r2.status, r3.status].sort();
    assert.deepEqual(statuses, [200, 409, 409]);
  });

  it('verifies payment HMAC, handles idempotent webhooks, and computes tiered refunds', async () => {
    const u1 = await createTestUser({ username: 'pay_u1' });
    const date = getFutureDateStr(10);

    const prep = await request(app)
      .post('/api/bookings/prepare-payment')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({
        venueId: 'venue_victoria_turf',
        courtId: 'court_vpt_football_1',
        date,
        startTime: '07:00 PM',
        durationMinutes: 60,
      });
    assert.equal(prep.status, 200);
    const { bookingId, razorpayOrderId } = prep.body;

    // Invalid signature rejected
    const badVerify = await request(app)
      .post('/api/payments/verify')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({
        bookingId,
        razorpayOrderId,
        razorpayPaymentId: 'pay_fake_1',
        razorpaySignature: 'invalid_sig',
      });
    assert.equal(badVerify.status, 400);

    // Valid signature confirms booking
    const payId = 'pay_valid_1001';
    const okVerify = await request(app)
      .post('/api/payments/verify')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({
        bookingId,
        razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: signPayment(razorpayOrderId, payId),
      });
    assert.equal(okVerify.status, 200);
    assert.equal(okVerify.body.booking.bookingStatus, 'CONFIRMED');

    // Webhook invalid signature rejected
    const badWh = await request(app)
      .post('/api/webhooks/razorpay')
      .set('X-Razorpay-Signature', 'wrong_sig')
      .send({ event: 'payment.captured' });
    assert.equal(badWh.status, 400);

    // Webhook idempotent duplicate check
    const whPayload = {
      event: 'payment.captured',
      payload: { payment: { entity: { id: payId, order_id: razorpayOrderId } } },
    };
    const { raw, sig } = signWebhook(whPayload);

    const wh1 = await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', sig)
      .set('X-Razorpay-Event-Id', 'evt_unique_1001')
      .send(raw);
    assert.equal(wh1.status, 200);
    assert.equal(wh1.body.duplicate, false);

    const wh2 = await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', sig)
      .set('X-Razorpay-Event-Id', 'evt_unique_1001')
      .send(raw);
    assert.equal(wh2.status, 200);
    assert.equal(wh2.body.duplicate, true);

    // Cancellation >= 24h => 100% refund
    const cancelRes = await request(app)
      .post(`/api/bookings/${bookingId}/cancel`)
      .set('Authorization', `Bearer ${u1.token}`);
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.refundTier, 'FULL_REFUND');
    assert.equal(cancelRes.body.refundPercentage, 100);
    assert.equal(cancelRes.body.refundAmountPaise, 120000);
    assert.equal(cancelRes.body.booking.bookingStatus, 'CANCELLED');

    // Tier math unit checks for 50% and 0%
    const now = Date.now();
    const half = computeCancellationRefund(
      { start_timestamp_ms: now + 18 * 3600 * 1000, final_amount_paise: 100000 },
      now
    );
    assert.equal(half.tier, 'HALF_REFUND');
    assert.equal(half.refundAmountPaise, 50000);

    const none = computeCancellationRefund(
      { start_timestamp_ms: now + 6 * 3600 * 1000, final_amount_paise: 100000 },
      now
    );
    assert.equal(none.tier, 'NO_REFUND');
    assert.equal(none.refundAmountPaise, 0);
  });

  it('handles payment.failed webhook by releasing hold and marks expired-hold conflict as CONFLICT_REFUND_PENDING', async () => {
    const u1 = await createTestUser({ username: 'wh_u1' });
    const u2 = await createTestUser({ username: 'wh_u2' });
    const date = getFutureDateStr(11);

    const prep1 = await request(app)
      .post('/api/bookings/prepare-payment')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({
        venueId: 'venue_bhavnagar_club',
        courtId: 'court_bsc_badminton_1',
        date,
        startTime: '08:00 AM',
        durationMinutes: 60,
      });
    assert.equal(prep1.status, 200);

    // payment.failed releases hold
    const failPayload = {
      event: 'payment.failed',
      payload: { payment: { entity: { id: 'pay_fail_1', order_id: prep1.body.razorpayOrderId } } },
    };
    const failWh = signWebhook(failPayload);
    const failRes = await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', failWh.sig)
      .set('X-Razorpay-Event-Id', 'evt_fail_1')
      .send(failWh.raw);
    assert.equal(failRes.status, 200);

    // Now u2 can book the same slot
    const prep2 = await request(app)
      .post('/api/bookings/prepare-payment')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({
        venueId: 'venue_bhavnagar_club',
        courtId: 'court_bsc_badminton_1',
        date,
        startTime: '08:00 AM',
        durationMinutes: 60,
      });
    assert.equal(prep2.status, 200);

    // Expire u2 hold manually, let u1 grab & confirm, then u2 receives late webhook => CONFLICT_REFUND_PENDING
    await getPool().execute('UPDATE bookings SET hold_expires_at_ms = ? WHERE id = ?', [
      Date.now() - 1000,
      prep2.body.bookingId,
    ]);

    const prep3 = await request(app)
      .post('/api/bookings/prepare-payment')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({
        venueId: 'venue_bhavnagar_club',
        courtId: 'court_bsc_badminton_1',
        date,
        startTime: '08:00 AM',
        durationMinutes: 60,
      });
    assert.equal(prep3.status, 200);

    await request(app)
      .post('/api/payments/verify')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({
        bookingId: prep3.body.bookingId,
        razorpayOrderId: prep3.body.razorpayOrderId,
        razorpayPaymentId: 'pay_u1_win',
        razorpaySignature: signPayment(prep3.body.razorpayOrderId, 'pay_u1_win'),
      });

    const latePayload = {
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_u2_late', order_id: prep2.body.razorpayOrderId } } },
    };
    const lateWh = signWebhook(latePayload);
    await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', lateWh.sig)
      .set('X-Razorpay-Event-Id', 'evt_late_2')
      .send(lateWh.raw);

    const [rows] = await getPool().execute('SELECT booking_status FROM bookings WHERE id = ?', [
      prep2.body.bookingId,
    ]);
    assert.equal(rows[0].booking_status, 'CONFLICT_REFUND_PENDING');
  });
});
