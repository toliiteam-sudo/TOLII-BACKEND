process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret_key_for_integration_tests_12345';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret_key_for_integration_tests_12345';
process.env.OTP_SECRET = process.env.OTP_SECRET || 'test_otp_secret_12345';
process.env.RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || 'rzp_test_123456';
process.env.RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || 'test_rzp_secret_12345';
process.env.RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || 'test_webhook_secret_12345';
process.env.PUBLIC_WEB_ORIGIN = process.env.PUBLIC_WEB_ORIGIN || 'https://api.tolii-test.example.com';
process.env.PUBLIC_SHARE_ORIGIN = process.env.PUBLIC_SHARE_ORIGIN || 'https://tolii.in';
process.env.MEDIA_STORAGE_DRIVER = 'local_disk';
process.env.UPLOAD_DIR = './tests/.tmp-uploads';
process.env.CDN_BASE_URL = 'https://api.tolii-test.example.com/uploads';
process.env.ANDROID_CERT_SHA256_LIST = 'AA:BB:CC:DD';
process.env.APPLE_TEAM_ID = 'TESTTEAM12';

const http = require('http');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { env } = require('../../src/config/env');
const { getPool, closePool } = require('../../src/config/db');
const { runMigrations } = require('../../src/db/migrate');
const { runSeeds } = require('../../src/db/seeds/seed');
const { createApp } = require('../../src/app');
const { initSocketServer } = require('../../src/sockets');
const { signAccessToken } = require('../../src/modules/auth/authService');
const { setMockRazorpay } = require('../../src/config/razorpay');

let initialized = false;

async function setupTestDatabase() {
  setMockRazorpay({
    orders: {
      create: async ({ amount, currency, receipt }) => ({
        id: `order_test_${crypto.randomBytes(8).toString('hex')}`,
        amount,
        currency,
        receipt,
        status: 'created',
      }),
    },
    payments: {
      refund: async (paymentId, { amount }) => ({
        id: `rfnd_test_${crypto.randomBytes(8).toString('hex')}`,
        payment_id: paymentId,
        amount,
        status: 'processed',
      }),
    },
  });
  if (!initialized) {
    await runMigrations(env.DB_TEST_NAME);
    initialized = true;
  }
  await resetDatabase();
  await runSeeds();
}

async function resetDatabase() {
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    const tables = [
      'activity_share_events',
      'activity_share_metrics',
      'user_chat_read_state',
      'user_fcm_tokens',
      'notifications',
      'chat_poll_votes',
      'chat_poll_options',
      'chat_polls',
      'chat_message_receipts',
      'chat_messages',
      'media_assets',
      'chat_room_members',
      'chat_rooms',
      'community_members',
      'communities',
      'user_schedule_commitments',
      'activity_waitlist',
      'activity_requests',
      'activity_participants',
      'activities',
      'processed_webhooks',
      'outing_reviews',
      'outing_places',
      'cafe_reviews',
      'cafe_coupons',
      'cafe_offers',
      'cafe_menu_items',
      'cafe_staff',
      'cafes',
      'coupon_redemptions',
      'bookings',
      'coupons',
      'venue_blocked_intervals',
      'venue_holidays',
      'venue_courts',
      'venues',
      'app_configs',
      'user_daily_fitness',
      'banners',
      'user_interests',
      'sports_categories',
      'whatsapp_auth_state',
      'phone_otp_sessions',
      'otp_sessions',
      'user_sessions',
      'users',
    ];
    for (const t of tables) {
      await conn.query(`TRUNCATE TABLE \`${t}\``);
    }
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
  } finally {
    conn.release();
  }
}

async function createTestUser({
  email = `user_${uuidv4().slice(0, 8)}@test.tolii.app`,
  username = `usr_${uuidv4().slice(0, 8)}`,
  firstName = 'Test',
  lastName = 'Player',
  role = 'user',
  city = 'Bhavnagar',
  isProfileComplete = 1,
} = {}) {
  const pool = getPool();
  const id = uuidv4();
  const normUsername = username ? username.toLowerCase() : null;
  await pool.execute(
    `INSERT INTO users (
       id, email, is_email_verified, auth_provider, role, first_name, last_name,
       username, normalized_username, selected_city, location_summary, is_profile_complete
     ) VALUES (?, ?, 1, 'email_otp', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, email, role, firstName, lastName, username, normUsername, city, `${city}, Gujarat`, isProfileComplete]
  );
  const [rows] = await pool.execute('SELECT * FROM users WHERE id = ?', [id]);
  const token = signAccessToken(rows[0]);
  return { user: rows[0], token };
}

function getFutureDateStr(daysAhead = 5) {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

async function startTestServer() {
  const app = createApp();
  const server = http.createServer(app);
  const io = initSocketServer(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    app,
    server,
    io,
    baseUrl,
    close: async () => {
      io.close();
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function teardownTests() {
  await closePool();
}

module.exports = {
  setupTestDatabase,
  resetDatabase,
  createTestUser,
  getFutureDateStr,
  startTestServer,
  teardownTests,
};
