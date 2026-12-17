const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { setupTestDatabase, teardownTests } = require('./helpers/testSetup');
const { createApp } = require('../src/app');
const { setMockMailer } = require('../src/modules/auth/mailer');
const { setMockFirebase } = require('../src/config/firebase');
const { getPool } = require('../src/config/db');

describe('01. Authentication & Security', () => {
  let app;
  let lastOtp = null;

  before(async () => {
    await setupTestDatabase();
    app = createApp();
    setMockMailer(async (_email, otp) => {
      lastOtp = otp;
    });
  });

  after(async () => {
    setMockMailer(null);
    setMockFirebase(null);
    await teardownTests();
  });

  it('rejects protected endpoints without JWT (401)', async () => {
    const res = await request(app).get('/api/users/me');
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'UNAUTHORIZED');
  });

  it('enforces Email OTP cooldown, max 5 attempts lock, and issues + rotates JWT/refresh tokens', async () => {
    const email = 'otp.player@tolii.test';

    // 1. Request OTP
    const req1 = await request(app).post('/api/auth/request-otp').send({ email });
    assert.equal(req1.status, 200);
    assert.ok(/^\d{6}$/.test(lastOtp));

    // 2. Immediate resend hits 60s cooldown
    const req2 = await request(app).post('/api/auth/request-otp').send({ email });
    assert.equal(req2.status, 429);
    assert.equal(req2.body.code, 'OTP_COOLDOWN');

    // 3. Wrong OTP 5 times locks attempts
    const wrongOtp = lastOtp === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const bad = await request(app).post('/api/auth/verify-otp').send({ email, otp: wrongOtp });
      assert.equal(bad.status, 400);
    }
    const locked = await request(app).post('/api/auth/verify-otp').send({ email, otp: lastOtp });
    assert.equal(locked.status, 429);
    assert.equal(locked.body.code, 'OTP_MAX_ATTEMPTS');

    // 4. Bypass cooldown in DB to simulate waiting 61s and request fresh OTP
    await getPool().execute(
      'UPDATE otp_sessions SET resend_available_at = ? WHERE email = ?',
      [new Date(Date.now() - 120000), email]
    );
    const req3 = await request(app).post('/api/auth/request-otp').send({ email });
    assert.equal(req3.status, 200);

    // 5. Verify valid OTP -> issues accessToken & refreshToken
    const verify = await request(app).post('/api/auth/verify-otp').send({ email, otp: lastOtp });
    assert.equal(verify.status, 200);
    assert.equal(verify.body.success, true);
    assert.equal(verify.body.isNewUser, true);
    assert.ok(verify.body.accessToken);
    assert.ok(verify.body.refreshToken);

    // 6. Refresh token rotation & old refresh token rejection
    const refresh1 = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: verify.body.refreshToken });
    assert.equal(refresh1.status, 200);
    assert.ok(refresh1.body.accessToken);
    assert.notEqual(refresh1.body.refreshToken, verify.body.refreshToken);

    const replay = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: verify.body.refreshToken });
    assert.equal(replay.status, 401);

    // 7. Logout revokes new refresh token
    const logout = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${refresh1.body.accessToken}`)
      .send({ refreshToken: refresh1.body.refreshToken });
    assert.equal(logout.status, 200);

    const afterLogout = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: refresh1.body.refreshToken });
    assert.equal(afterLogout.status, 401);
  });

  it('verifies Google ID token and creates incomplete profile until username set', async () => {
    setMockFirebase({
      verifyIdToken: async (token) => {
        if (token !== 'valid_google_token_12345') throw new Error('bad token');
        return {
          uid: 'fb_uid_google_1',
          email: 'google.user@tolii.test',
          email_verified: true,
          name: 'Aarav Patel',
          picture: 'https://example.com/pic.jpg',
        };
      },
    });

    const bad = await request(app).post('/api/auth/google').send({ idToken: 'bad_token_1234567' });
    assert.equal(bad.status, 401);

    const ok = await request(app).post('/api/auth/google').send({ idToken: 'valid_google_token_12345' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.isNewUser, true);
    assert.equal(ok.body.user.isProfileComplete, false);
    assert.equal(ok.body.user.firstName, 'Aarav');
    assert.equal(ok.body.user.lastName, 'Patel');
  });

  it('blocks static demo login when ENABLE_STATIC_DEMO_LOGIN is false', async () => {
    const res = await request(app).post('/api/auth/static-login').send({ email: 'tolli@gmail.com' });
    assert.equal(res.status, 403);
  });
});
