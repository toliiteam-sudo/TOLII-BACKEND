const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { setupTestDatabase, teardownTests } = require('./helpers/testSetup');
const { createApp } = require('../src/app');
const { env } = require('../src/config/env');
const { getPool } = require('../src/config/db');
const {
  setMockWhatsAppSender,
  sendWhatsAppText,
  shutdownWhatsApp,
  _setTestState,
} = require('../src/modules/whatsapp/whatsappService');
const { useMySQLAuthState, clearMySQLAuthState } = require('../src/modules/whatsapp/mysqlAuthState');

describe('10. WhatsApp Baileys OTP Login & Admin Gateway', () => {
  let app;
  let lastPhone = null;
  let lastOtp = null;
  const origAdminKey = env.WHATSAPP_ADMIN_KEY;

  before(async () => {
    await setupTestDatabase();
    env.WHATSAPP_ADMIN_KEY = 'test_wa_admin_key_123';
    app = createApp();
    setMockWhatsAppSender(async (digits, text) => {
      lastPhone = digits;
      const match = text.match(/\*(\d{6})\*/);
      lastOtp = match ? match[1] : null;
    });
  });

  after(async () => {
    env.WHATSAPP_ADMIN_KEY = origAdminKey;
    setMockWhatsAppSender(null);
    await teardownTests();
  });

  it('rejects invalid phone numbers and protects WhatsApp admin gateway routes', async () => {
    const badPhone = await request(app)
      .post('/api/auth/whatsapp/request-otp')
      .send({ phone: '12345' });
    assert.equal(badPhone.status, 400);

    const noKey = await request(app).get('/api/whatsapp/status');
    assert.equal(noKey.status, 401);

    const withKey = await request(app).get('/api/whatsapp/status?key=test_wa_admin_key_123');
    assert.equal(withKey.status, 200);
    assert.equal(withKey.body.senderNumber, '919157218487');
  });

  it('sends WhatsApp OTP to 7984551150, enforces cooldown & max 5 attempts, and logs user in with JWT', async () => {
    const phone = '7984551150';

    const req1 = await request(app).post('/api/auth/whatsapp/request-otp').send({ phone });
    assert.equal(req1.status, 200);
    assert.equal(req1.body.phoneNumber, '+917984551150');
    assert.equal(lastPhone, '917984551150');
    assert.ok(/^\d{6}$/.test(lastOtp));

    // Cooldown enforced
    const req2 = await request(app).post('/api/auth/whatsapp/request-otp').send({ phone });
    assert.equal(req2.status, 429);
    assert.equal(req2.body.code, 'OTP_COOLDOWN');

    // Wrong OTP 5 times locks attempts
    const wrongOtp = lastOtp === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const bad = await request(app)
        .post('/api/auth/whatsapp/verify-otp')
        .send({ phone, otp: wrongOtp });
      assert.equal(bad.status, 400);
    }
    const locked = await request(app)
      .post('/api/auth/whatsapp/verify-otp')
      .send({ phone, otp: lastOtp });
    assert.equal(locked.status, 429);
    assert.equal(locked.body.code, 'OTP_MAX_ATTEMPTS');

    // Bypass cooldown and request fresh OTP
    await getPool().execute(
      'UPDATE phone_otp_sessions SET resend_available_at = ? WHERE phone_number = ?',
      [new Date(Date.now() - 120000), '+917984551150']
    );

    const req3 = await request(app).post('/api/auth/whatsapp/request-otp').send({ phone });
    assert.equal(req3.status, 200);

    // Verify OTP -> returns JWT + user with NULL email and verified phone
    const verify = await request(app)
      .post('/api/auth/whatsapp/verify-otp')
      .send({ phone, otp: lastOtp });
    assert.equal(verify.status, 200);
    assert.equal(verify.body.isNewUser, true);
    assert.match(verify.body.user.id, /^u_[23456789abcdefghjkmnpqrstuvwxyz]{8}$/);
    assert.equal(verify.body.user.phoneNumber, '+917984551150');
    assert.equal(verify.body.user.isPhoneVerified, true);
    assert.equal(verify.body.user.email, null);
    assert.ok(verify.body.accessToken);
    assert.ok(verify.body.refreshToken);

    // Authenticated user can call /api/users/me
    const me = await request(app)
      .get('/api/users/me')
      .set('Authorization', `Bearer ${verify.body.accessToken}`);
    assert.equal(me.status, 200);
    assert.equal(me.body.user.phoneNumber, '+917984551150');
  });

  it('persists Baileys creds & keys in MySQL across restarts and waits cleanly during reconnect', async () => {
    const baileys = await import('@whiskeysockets/baileys');
    const sid = 'test_session_919157218487';
    await clearMySQLAuthState(sid);

    const first = await useMySQLAuthState(sid, {
      BufferJSON: baileys.BufferJSON,
      initAuthCreds: baileys.initAuthCreds,
      proto: baileys.proto,
    });
    first.state.creds.registrationId = 98765;
    await first.saveCreds();
    await first.state.keys.set({
      'pre-key': { '1': { keyPair: { public: Buffer.from('abc'), private: Buffer.from('xyz') } } },
    });

    // Simulate process restart by loading fresh auth state from MySQL
    const second = await useMySQLAuthState(sid, {
      BufferJSON: baileys.BufferJSON,
      initAuthCreds: baileys.initAuthCreds,
      proto: baileys.proto,
    });
    assert.equal(second.state.creds.registrationId, 98765);
    const loadedKeys = await second.state.keys.get('pre-key', ['1']);
    assert.ok(loadedKeys['1']);
    assert.equal(Buffer.from(loadedKeys['1'].keyPair.public).toString('utf8'), 'abc');

    // Test waitUntilConnected & status error codes without mockSender
    setMockWhatsAppSender(null);
    const origEnabled = env.WHATSAPP_ENABLED;
    env.WHATSAPP_ENABLED = true;

    try {
      // qr_ready immediately rejects with WHATSAPP_NOT_CONNECTED
      _setTestState({ status: 'qr_ready', sock: null });
      await assert.rejects(
        () => sendWhatsAppText('7984551150', 'hello'),
        (err) => err.code === 'WHATSAPP_NOT_CONNECTED' && err.statusCode === 503
      );

      // reconnecting waits until connected and delivers
      _setTestState({ status: 'reconnecting', sock: null, initPromise: Promise.resolve(null) });
      const sentTexts = [];
      const fakeSock = {
        onWhatsApp: async () => [{ exists: true }],
        sendMessage: async (_jid, payload) => {
          sentTexts.push(payload.text);
          return { key: { id: 'wa_msg_1' } };
        },
      };
      setTimeout(() => {
        _setTestState({ status: 'connected', sock: fakeSock });
      }, 150);

      const res = await sendWhatsAppText('7984551150', 'Delayed OTP 123456');
      assert.equal(res.provider, 'baileys');
      assert.equal(sentTexts[0], 'Delayed OTP 123456');

      // Transient socket drop mid-send -> retries automatically and succeeds on first call
      let sendCallCount = 0;
      const flakySock = {
        onWhatsApp: async () => [{ exists: true }],
        sendMessage: async () => {
          sendCallCount += 1;
          setTimeout(() => {
            _setTestState({ status: 'connected', sock: fakeSock });
          }, 150);
          throw new Error('Connection Closed');
        },
      };
      _setTestState({ status: 'connected', sock: flakySock, initPromise: Promise.resolve(null) });
      const retryRes = await sendWhatsAppText('7984551150', 'Recovered OTP 654321');
      assert.equal(sendCallCount, 1);
      assert.equal(retryRes.provider, 'baileys');
      assert.equal(sentTexts[1], 'Recovered OTP 654321');
    } finally {
      env.WHATSAPP_ENABLED = origEnabled;
      await shutdownWhatsApp();
      _setTestState({ status: 'disabled', sock: null, initPromise: null });
    }
  });
});
