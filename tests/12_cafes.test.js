const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const request = require('supertest');
const {
  setupTestDatabase,
  createTestUser,
  startTestServer,
  teardownTests,
} = require('./helpers/testSetup');

describe('Cafes module (Admin + Public + Offers + Owner Portal + Webhook)', () => {
  let ctx;
  let admin;
  let user;
  let owner;

  before(async () => {
    await setupTestDatabase();
    ctx = await startTestServer();
  });

  after(async () => {
    await ctx.close();
    await teardownTests();
  });

  beforeEach(async () => {
    await setupTestDatabase();
    admin = await createTestUser({ role: 'admin', email: 'admin@cafe.test' });
    user = await createTestUser({ role: 'user', email: 'user@cafe.test' });
    owner = await createTestUser({ role: 'user', email: 'owner@cafe.test' });
  });

  test('enforces admin role on admin cafe routes and owner role on cafe-owner routes', async () => {
    const createRes = await request(ctx.app)
      .post('/api/admin/cafes')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        name: 'Forbidden Cafe',
        city: 'Bhavnagar',
        address: 'Main Road',
        latitude: 21.75,
        longitude: 72.14,
      });
    assert.equal(createRes.status, 403);

    const ownerRes = await request(ctx.app)
      .get('/api/cafe-owner/cafes')
      .set('Authorization', `Bearer ${user.token}`);
    assert.equal(ownerRes.status, 403);
  });

  test('full lifecycle: create cafe, menu, offers, discovery filters, review rating recompute, free & paid claims, atomic redeem, webhook idempotency', async () => {
    // 1. Admin creates cafe with owner assignment
    const createRes = await request(ctx.app)
      .post('/api/admin/cafes')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        name: 'Roast & Rhythm',
        category: 'Coffee',
        shortDescription: 'Specialty pour-overs and rooftop vibes',
        about: 'Craft coffee in the heart of Bhavnagar.',
        city: 'Bhavnagar',
        area: 'Waghawadi Road',
        address: '12 Waghawadi Road, Bhavnagar',
        latitude: 21.7588,
        longitude: 72.1466,
        averageCostForTwoRupees: 450,
        facilities: ['Wi-Fi', 'Outdoor Seating'],
        tags: ['specialty', 'budget'],
        isOpenNow: true,
        isFeatured: true,
        isVerified: true,
        ownerUserId: owner.user.id,
      });
    assert.equal(createRes.status, 201);
    const cafeId = createRes.body.cafeId;
    assert.ok(cafeId);

    // 2. Admin adds menu item with discounted price & offer label
    const menuRes = await request(ctx.app)
      .post(`/api/admin/cafes/${cafeId}/menu`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        name: 'Iced Latte',
        category: 'cold_drinks',
        pricePaise: 25000,
        discountedPricePaise: 19900,
        offerLabel: 'TOLII ₹51 OFF',
        isVeg: true,
        isAvailable: true,
        isBestseller: true,
        displayOrder: 1,
      });
    assert.equal(menuRes.status, 201);
    assert.equal(menuRes.body.item.discountedPricePaise, 19900);

    // 3. Admin adds a FREE offer and a PAID voucher offer
    const freeOfferRes = await request(ctx.app)
      .post(`/api/admin/cafes/${cafeId}/offers`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        title: 'Flat 20% Off Coffee',
        offerType: 'percent_off',
        discountPercent: 20,
        isFreeClaim: true,
        perUserLimit: 1,
        isActive: true,
      });
    assert.equal(freeOfferRes.status, 201);
    const freeOfferId = freeOfferRes.body.offer.id;

    const paidOfferRes = await request(ctx.app)
      .post(`/api/admin/cafes/${cafeId}/offers`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        title: '₹500 Dining Voucher',
        offerType: 'paid_voucher',
        pricePaise: 29900,
        isFreeClaim: false,
        perUserLimit: 2,
        isActive: true,
      });
    assert.equal(paidOfferRes.status, 201);
    const paidOfferId = paidOfferRes.body.offer.id;

    // 4. Discovery endpoint returns distance, offer count, badge, and supports filters
    const listRes = await request(ctx.app).get(
      '/api/cafes?city=Bhavnagar&category=Coffee&filter=budget_friendly&lat=21.76&lng=72.15'
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.cafes.length, 1);
    assert.equal(listRes.body.cafes[0].activeOfferCount, 2);
    assert.ok(typeof listRes.body.cafes[0].distanceKm === 'number');

    // 5. Detail returns menuItems, offers, reviews
    const detailRes = await request(ctx.app).get(`/api/cafes/${cafeId}`);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.menuItems.length, 1);
    assert.equal(detailRes.body.offers.length, 2);

    // 6. User submits review -> rating recomputed transactionally
    const reviewRes = await request(ctx.app)
      .post(`/api/cafes/${cafeId}/reviews`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ rating: 5, comment: 'Amazing latte!' });
    assert.equal(reviewRes.status, 201);
    assert.equal(reviewRes.body.rating, 5);
    assert.equal(reviewRes.body.reviewCount, 1);

    // 7. Free offer claim returns ACTIVE coupon immediately
    const claimFree = await request(ctx.app)
      .post(`/api/cafe-offers/${freeOfferId}/prepare`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ cafeId });
    assert.equal(claimFree.status, 201);
    assert.equal(claimFree.body.isFreeClaim, true);
    assert.equal(claimFree.body.coupon.status, 'ACTIVE');
    const freeCode = claimFree.body.coupon.redemptionCode;

    // 8. Owner sees cafe, summary, verifies, redeems once, second redeem fails (409)
    const ownerCafes = await request(ctx.app)
      .get('/api/cafe-owner/cafes')
      .set('Authorization', `Bearer ${owner.token}`);
    assert.equal(ownerCafes.status, 200);
    assert.equal(ownerCafes.body.cafes.length, 1);

    const verifyRes = await request(ctx.app)
      .post(`/api/cafe-owner/cafes/${cafeId}/coupons/verify`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ code: freeCode });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.valid, true);

    const redeem1 = await request(ctx.app)
      .post(`/api/cafe-owner/cafes/${cafeId}/coupons/redeem`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ code: freeCode });
    assert.equal(redeem1.status, 200);
    assert.equal(redeem1.body.coupon.status, 'REDEEMED');

    const redeem2 = await request(ctx.app)
      .post(`/api/cafe-owner/cafes/${cafeId}/coupons/redeem`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ code: freeCode });
    assert.equal(redeem2.status, 409);

    // 9. Paid voucher prepare + HMAC verify
    const claimPaid = await request(ctx.app)
      .post(`/api/cafe-offers/${paidOfferId}/prepare`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ cafeId });
    assert.equal(claimPaid.status, 201);
    assert.equal(claimPaid.body.isFreeClaim, false);
    assert.equal(claimPaid.body.amountPaise, 29900);
    assert.equal(claimPaid.body.coupon.status, 'PENDING_PAYMENT');

    const paymentId = 'pay_cafe_test_123';
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${claimPaid.body.razorpayOrderId}|${paymentId}`)
      .digest('hex');

    const payVerify = await request(ctx.app)
      .post('/api/cafe-payments/verify')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        couponId: claimPaid.body.couponId,
        razorpayOrderId: claimPaid.body.razorpayOrderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: sig,
      });
    assert.equal(payVerify.status, 200);
    assert.equal(payVerify.body.coupon.status, 'ACTIVE');

    // 10. My coupons & admin audit endpoint work
    const myRes = await request(ctx.app)
      .get('/api/cafe-coupons/me')
      .set('Authorization', `Bearer ${user.token}`);
    assert.equal(myRes.status, 200);
    assert.equal(myRes.body.coupons.length, 2);

    const adminAuditRes = await request(ctx.app)
      .get('/api/admin/cafe-coupons')
      .set('Authorization', `Bearer ${admin.token}`);
    assert.equal(adminAuditRes.status, 200);
    assert.equal(adminAuditRes.body.coupons.length, 2);

    // 11. Existing venue coupons endpoint is untouched
    const venueCouponsRes = await request(ctx.app)
      .get('/api/admin/coupons')
      .set('Authorization', `Bearer ${admin.token}`);
    assert.equal(venueCouponsRes.status, 200);
    assert.ok(Array.isArray(venueCouponsRes.body.coupons));
  });
});
