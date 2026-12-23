const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const {
  setupTestDatabase,
  createTestUser,
  startTestServer,
  teardownTests,
} = require('./helpers/testSetup');

let serverCtx;

before(async () => {
  await setupTestDatabase();
  serverCtx = await startTestServer();
});

beforeEach(async () => {
  await setupTestDatabase();
});

after(async () => {
  if (serverCtx) await serverCtx.close();
  await teardownTests();
});

describe('Health, Admin APIs & Security Hardening', () => {
  it('GET /health and /api/health report connected DB without leaking secrets', async () => {
    for (const ep of ['/health', '/api/health']) {
      const res = await request(serverCtx.baseUrl).get(ep);
      assert.equal(res.status, 200);
      assert.equal(res.body.status, 'ok');
      assert.equal(res.body.db, 'connected');
      assert.equal(typeof res.body.uptimeSeconds, 'number');
      assert.equal(res.body.password, undefined);
      assert.equal(res.body.host, undefined);
    }
  });

  it('Blocks unauthenticated and non-admin access to all admin endpoints', async () => {
    const { token: userToken } = await createTestUser({ role: 'user' });
    const endpoints = [
      '/api/admin/dashboard',
      '/api/admin/users',
      '/api/admin/bookings',
      '/api/admin/activities',
      '/api/admin/coupons',
      '/api/admin/banners',
      '/api/admin/venues/nonexistent/schedule',
    ];
    for (const ep of endpoints) {
      const r1 = await request(serverCtx.baseUrl).get(ep);
      assert.equal(r1.status, 401, `${ep} should reject missing token with 401`);

      const r2 = await request(serverCtx.baseUrl)
        .get(ep)
        .set('Authorization', 'Bearer invalid.jwt.token');
      assert.equal(r2.status, 401, `${ep} should reject invalid token with 401`);

      const r3 = await request(serverCtx.baseUrl)
        .get(ep)
        .set('Authorization', `Bearer ${userToken}`);
      assert.equal(r3.status, 403, `${ep} should reject non-admin user with 403`);
    }
  });

  it('Allows admin read APIs and prevents self-demotion/deactivation', async () => {
    const { user: admin, token: adminToken } = await createTestUser({ role: 'admin' });
    const { user: regularUser } = await createTestUser({ role: 'user' });

    const dash = await request(serverCtx.baseUrl)
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(dash.status, 200);
    assert.equal(dash.body.success, true);
    assert.equal(typeof dash.body.data.totalUsers, 'number');

    const users = await request(serverCtx.baseUrl)
      .get('/api/admin/users?limit=10')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(users.status, 200);
    assert.ok(users.body.total >= 2);

    const selfDeactivate = await request(serverCtx.baseUrl)
      .patch(`/api/admin/users/${admin.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    assert.equal(selfDeactivate.status, 400);

    const selfDemote = await request(serverCtx.baseUrl)
      .patch(`/api/admin/users/${admin.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'user' });
    assert.equal(selfDemote.status, 400);

    const disableUser = await request(serverCtx.baseUrl)
      .patch(`/api/admin/users/${regularUser.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    assert.equal(disableUser.status, 200);

    const bookings = await request(serverCtx.baseUrl)
      .get('/api/admin/bookings')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(bookings.status, 200);

    const activities = await request(serverCtx.baseUrl)
      .get('/api/admin/activities')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(activities.status, 200);

    const coupons = await request(serverCtx.baseUrl)
      .get('/api/admin/coupons')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(coupons.status, 200);

    const banners = await request(serverCtx.baseUrl)
      .get('/api/admin/banners')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(banners.status, 200);
  });

  it('Rejects unsafe URLs, invalid percentage coupons, invalid config keys, and malformed JSON', async () => {
    const { token: adminToken } = await createTestUser({ role: 'admin' });

    const badBanner = await request(serverCtx.baseUrl)
      .post('/api/admin/banners')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        badge: 'TEST',
        title: 'Bad Banner',
        subtitle: 'XSS test',
        imageUrl: 'javascript:alert(1)',
      });
    assert.equal(badBanner.status, 400);

    const badCoupon = await request(serverCtx.baseUrl)
      .post('/api/admin/coupons')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        code: 'OVER100',
        title: 'Invalid',
        description: 'Over 100%',
        discountType: 'PERCENTAGE',
        discountValue: 150,
      });
    assert.equal(badCoupon.status, 400);

    const badConfigKey = await request(serverCtx.baseUrl)
      .put('/api/admin/config/bad$key!')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ok: true });
    assert.equal(badConfigKey.status, 400);

    const badJson = await request(serverCtx.baseUrl)
      .post('/api/auth/request-otp')
      .set('Content-Type', 'application/json')
      .send('{invalid json');
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.code, 'INVALID_JSON');
  });

  it('Blocks non-admin banner/venue image upload and rejects spoofed magic bytes', async () => {
    const { token: userToken } = await createTestUser({ role: 'user' });
    const { token: adminToken } = await createTestUser({ role: 'admin' });

    const fakePng = Buffer.from('NOT_A_REAL_PNG_FILE_CONTENT');
    const spoofed = await request(serverCtx.baseUrl)
      .post('/api/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('purpose', 'banner_image')
      .attach('file', fakePng, { filename: 'evil.png', contentType: 'image/png' });
    assert.equal(spoofed.status, 400);
    assert.equal(spoofed.body.code, 'INVALID_FILE_CONTENT');

    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const nonAdminBanner = await request(serverCtx.baseUrl)
      .post('/api/media/upload')
      .set('Authorization', `Bearer ${userToken}`)
      .field('purpose', 'banner_image')
      .attach('file', validPng, { filename: 'banner.png', contentType: 'image/png' });
    assert.equal(nonAdminBanner.status, 403);
  });

  it('Authenticates admins via salted scrypt password login and rejects non-admins/bad passwords', async () => {
    const { hashPassword } = require('../src/modules/auth/authService');
    const { getPool } = require('../src/config/db');
    const pool = getPool();

    const { user: adminUser } = await createTestUser({
      email: 'admin_pw@test.tolii.in',
      role: 'admin',
    });
    const { user: normalUser } = await createTestUser({
      email: 'normal_pw@test.tolii.in',
      role: 'user',
    });
    const pwHash = hashPassword('StrongPass@123');
    await pool.execute('UPDATE users SET password_hash = ? WHERE id IN (?, ?)', [
      pwHash,
      adminUser.id,
      normalUser.id,
    ]);

    const ok = await request(serverCtx.baseUrl)
      .post('/api/auth/admin-login')
      .send({ email: 'admin_pw@test.tolii.in', password: 'StrongPass@123' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.success, true);
    assert.ok(ok.body.accessToken);
    assert.equal(ok.body.user.role, 'admin');

    const badPw = await request(serverCtx.baseUrl)
      .post('/api/auth/admin-login')
      .send({ email: 'admin_pw@test.tolii.in', password: 'WrongPassword!' });
    assert.equal(badPw.status, 401);

    const nonAdmin = await request(serverCtx.baseUrl)
      .post('/api/auth/admin-login')
      .send({ email: 'normal_pw@test.tolii.in', password: 'StrongPass@123' });
    assert.equal(nonAdmin.status, 401);
  });
});
