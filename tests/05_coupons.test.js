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

describe('05. Coupons Evaluation & Redemptions', () => {
  let app;

  before(async () => {
    await setupTestDatabase();
    app = createApp();
  });

  after(async () => {
    await teardownTests();
  });

  it('calculates flat and percentage discounts, enforces min spend, sport match, and per-user usage limit', async () => {
    const u = await createTestUser({ username: 'coupon_u1' });

    // Min spend rejection (TOLII150 requires 50000 paise)
    const minReject = await request(app)
      .post('/api/coupons/validate')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ code: 'TOLII150', venueId: 'venue_sidsar_arena', sportName: 'Box Cricket', amountPaise: 40000 });
    assert.equal(minReject.status, 200);
    assert.equal(minReject.body.isEligible, false);

    // Sport restriction rejection (CRICKET100 only for Cricket / Box Cricket)
    const sportReject = await request(app)
      .post('/api/coupons/validate')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ code: 'CRICKET100', venueId: 'venue_sidsar_arena', sportName: 'Pickleball', amountPaise: 80000 });
    assert.equal(sportReject.status, 200);
    assert.equal(sportReject.body.isEligible, false);

    // Percentage cap (PLAYSPORTS20: 20% of 120000 = 24000 capped at 20000)
    const pctRes = await request(app)
      .post('/api/coupons/validate')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ code: 'PLAYSPORTS20', venueId: 'venue_sidsar_arena', sportName: 'Box Cricket', amountPaise: 120000 });
    assert.equal(pctRes.status, 200);
    assert.equal(pctRes.body.isEligible, true);
    assert.equal(pctRes.body.discountPaise, 20000);
    assert.equal(pctRes.body.finalPayablePaise, 100000);

    // Redeem TOLII150 on booking and verify second use is blocked (max_uses_per_user = 1)
    const d1 = getFutureDateStr(5);
    const prep = await request(app)
      .post('/api/bookings/prepare-payment')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        venueId: 'venue_sidsar_arena',
        courtId: 'court_sidsar_cricket_1',
        date: d1,
        startTime: '06:00 PM',
        durationMinutes: 60,
        couponCode: 'TOLII150',
      });
    assert.equal(prep.status, 200);
    assert.equal(prep.body.discountPaise, 15000);
    assert.equal(prep.body.amountPaise, 65000);

    const payId = 'pay_cpn_1';
    const sig = crypto
      .createHmac('sha256', env.RAZORPAY_KEY_SECRET)
      .update(`${prep.body.razorpayOrderId}|${payId}`)
      .digest('hex');

    const verify = await request(app)
      .post('/api/payments/verify')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        bookingId: prep.body.bookingId,
        razorpayOrderId: prep.body.razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: sig,
      });
    assert.equal(verify.status, 200);

    // Second booking attempt with TOLII150 fails coupon eligibility
    const prep2 = await request(app)
      .post('/api/bookings/prepare-payment')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        venueId: 'venue_sidsar_arena',
        courtId: 'court_sidsar_cricket_1',
        date: getFutureDateStr(6),
        startTime: '06:00 PM',
        durationMinutes: 60,
        couponCode: 'TOLII150',
      });
    assert.equal(prep2.status, 400);
    assert.equal(prep2.body.code, 'INVALID_COUPON');
  });
});
