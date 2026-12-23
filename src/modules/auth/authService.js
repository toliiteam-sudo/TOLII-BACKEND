const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { env } = require('../../config/env');
const { withTransaction, getPool } = require('../../config/db');
const { verifyGoogleIdToken } = require('../../config/firebase');
const { AppError } = require('../../middleware/errorHandler');
const { sendOtpEmail } = require('./mailer');
const { normalizeWhatsAppPhone } = require('../whatsapp/phoneUtils');
const { sendWhatsAppText } = require('../whatsapp/whatsappService');

const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const SHORT_ID_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

function hashPassword(plainPassword) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(plainPassword), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(plainPassword, storedHash) {
  if (!plainPassword || !storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hashHex] = parts;
  if (!salt || !hashHex) return false;
  const derived = crypto.scryptSync(String(plainPassword), salt, 64);
  const storedBuf = Buffer.from(hashHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

async function ensureBootstrapAdmin() {
  const email = normalizeEmail(env.ADMIN_LOGIN_EMAIL);
  const password = String(env.ADMIN_LOGIN_PASSWORD || '');
  if (!email || !password) {
    return false;
  }
  if (password.length < 8) {
    console.warn('ADMIN_LOGIN_PASSWORD ignored: must be at least 8 characters.');
    return false;
  }

  const passwordHash = hashPassword(password);
  const pool = getPool();
  const [existing] = await pool.execute('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);

  if (existing.length === 0) {
    const userId = generateShortUserId();
    await pool.execute(
      `INSERT INTO users (
         id, email, is_email_verified, password_hash, auth_provider, role,
         first_name, last_name, is_active, is_profile_complete
       ) VALUES (?, ?, 1, ?, 'password', 'admin', 'Tolii', 'Admin', 1, 1)`,
      [userId, email, passwordHash]
    );
  } else {
    await pool.execute(
      `UPDATE users
       SET role = 'admin',
           is_active = 1,
           is_email_verified = 1,
           password_hash = ?
       WHERE id = ?`,
      [passwordHash, existing[0].id]
    );
  }
  console.info(JSON.stringify({ event: 'admin_bootstrap', status: 'ready', email }));
  return true;
}

async function loginAdminWithPassword(emailInput, passwordInput, meta = {}) {
  const email = normalizeEmail(emailInput);
  const password = String(passwordInput || '');
  if (!email || !password) {
    throw new AppError(400, 'INVALID_CREDENTIALS', 'Email and password are required');
  }

  const pool = getPool();
  const [rows] = await pool.execute('SELECT * FROM users WHERE email = ? LIMIT 1', [email]);
  const userRow = rows[0];

  const valid =
    userRow &&
    Boolean(userRow.is_active) &&
    userRow.role === 'admin' &&
    verifyPassword(password, userRow.password_hash);

  if (!valid) {
    console.warn(
      JSON.stringify({
        event: 'admin_login_failed',
        at: new Date().toISOString(),
        email,
        ip: meta.ipAddress || null,
      })
    );
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid admin email or password');
  }

  const tokens = await withTransaction(async (conn) => {
    return createSessionTokens(conn, userRow, meta);
  });
  const interests = await getUserInterests(pool, userRow.id);

  console.info(
    JSON.stringify({
      event: 'admin_login_success',
      at: new Date().toISOString(),
      adminId: userRow.id,
      ip: meta.ipAddress || null,
    })
  );

  return {
    success: true,
    ...tokens,
    isNewUser: false,
    user: serializeUser(userRow, interests),
  };
}

function generateShortUserId() {
  let suffix = '';
  for (let i = 0; i < 8; i += 1) {
    suffix += SHORT_ID_ALPHABET[crypto.randomInt(0, SHORT_ID_ALPHABET.length)];
  }
  return `u_${suffix}`;
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function computeOtpHmac(normalizedEmail, otp) {
  return crypto.createHmac('sha256', env.OTP_SECRET).update(`${normalizedEmail}:${otp}`).digest('hex');
}

function timingSafeHexMatch(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseDurationMs(expr, fallbackMs) {
  const match = String(expr || '').trim().match(/^(\d+)([smhd])$/i);
  if (!match) return fallbackMs;
  const val = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  const mult = unit === 's' ? 1000 : unit === 'm' ? 60000 : unit === 'h' ? 3600000 : 86400000;
  return val * mult;
}

function serializeUser(row, interests = []) {
  return {
    id: row.id,
    firebaseUid: row.firebase_uid,
    email: row.email,
    isEmailVerified: Boolean(row.is_email_verified),
    phoneNumber: row.phone_number,
    isPhoneVerified: Boolean(row.is_phone_verified),
    authProvider: row.auth_provider,
    role: row.role,
    firstName: row.first_name,
    lastName: row.last_name,
    username: row.username,
    photoUrl: row.photo_url,
    gender: row.gender,
    selectedState: row.selected_state,
    selectedCity: row.selected_city,
    areaLocality: row.area_locality,
    streetAddress: row.street_address,
    pincode: row.pincode,
    landmark: row.landmark,
    locationSummary: row.location_summary,
    latitude: row.latitude !== null ? Number(row.latitude) : null,
    longitude: row.longitude !== null ? Number(row.longitude) : null,
    isProfileComplete: Boolean(row.is_profile_complete),
    interests,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

async function getUserInterests(connOrPool, userId) {
  const [rows] = await connOrPool.execute(
    `SELECT sc.id, sc.slug, sc.name, sc.icon_key
     FROM user_interests ui
     JOIN sports_categories sc ON sc.id = ui.sport_id
     WHERE ui.user_id = ?
     ORDER BY sc.sort_order ASC`,
    [userId]
  );
  return rows.map((r) => ({ id: r.id, slug: r.slug, name: r.name, iconKey: r.icon_key }));
}

function signAccessToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      email: user.email || null,
      phoneNumber: user.phone_number || null,
    },
    env.JWT_ACCESS_SECRET,
    { algorithm: 'HS256', expiresIn: env.JWT_ACCESS_EXPIRES_IN }
  );
}

async function createSessionTokens(conn, user, meta = {}) {
  const accessToken = signAccessToken(user);
  const rawRefreshToken = crypto.randomBytes(64).toString('hex');
  const refreshHash = sha256Hex(rawRefreshToken);
  const refreshTtlMs = parseDurationMs(env.JWT_REFRESH_EXPIRES_IN, 30 * 24 * 60 * 60 * 1000);
  const expiresAt = new Date(Date.now() + refreshTtlMs);

  await conn.execute(
    `INSERT INTO user_sessions (id, user_id, refresh_token_hash, device_info, ip_address, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [uuidv4(), user.id, refreshHash, meta.deviceInfo || null, meta.ipAddress || null, expiresAt]
  );

  return { accessToken, refreshToken: rawRefreshToken };
}

async function requestEmailOtp(emailInput) {
  const email = normalizeEmail(emailInput);
  const emailHash = sha256Hex(email);
  const now = new Date();
  const otp = String(crypto.randomInt(100000, 1000000));
  const otpHmac = computeOtpHmac(email, otp);
  const resendAvailableAt = new Date(now.getTime() + RESEND_COOLDOWN_MS);
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

  await withTransaction(async (conn) => {
    const [existing] = await conn.execute(
      'SELECT resend_available_at FROM otp_sessions WHERE email_hash = ? FOR UPDATE',
      [emailHash]
    );
    if (existing.length > 0) {
      const nextAllowed = new Date(existing[0].resend_available_at).getTime();
      if (nextAllowed > Date.now()) {
        const waitSec = Math.ceil((nextAllowed - Date.now()) / 1000);
        throw new AppError(429, 'OTP_COOLDOWN', `Please wait ${waitSec}s before requesting another OTP`, {
          retryAfterSeconds: waitSec,
        });
      }
    }

    await conn.execute(
      `INSERT INTO otp_sessions (email_hash, email, otp_hmac, attempts, resend_available_at, expires_at)
       VALUES (?, ?, ?, 0, ?, ?)
       ON DUPLICATE KEY UPDATE
         email = VALUES(email),
         otp_hmac = VALUES(otp_hmac),
         attempts = 0,
         resend_available_at = VALUES(resend_available_at),
         expires_at = VALUES(expires_at)`,
      [emailHash, email, otpHmac, resendAvailableAt, expiresAt]
    );
  });

  try {
    await sendOtpEmail(email, otp);
  } catch (err) {
    // Clear cooldown on delivery failure so legitimate users can retry immediately
    await getPool().execute('DELETE FROM otp_sessions WHERE email_hash = ?', [emailHash]);
    throw err;
  }
  return {
    success: true,
    message: 'Verification code sent to email',
    resendAfterSeconds: 60,
    expiresInSeconds: 300,
  };
}

async function verifyEmailOtp(emailInput, otpInput, meta = {}) {
  const email = normalizeEmail(emailInput);
  const emailHash = sha256Hex(email);
  const otp = String(otpInput || '').trim();

  return withTransaction(async (conn) => {
    const [sessions] = await conn.execute(
      'SELECT * FROM otp_sessions WHERE email_hash = ? FOR UPDATE',
      [emailHash]
    );
    if (sessions.length === 0) {
      throw new AppError(400, 'OTP_NOT_FOUND', 'No active OTP session found. Please request a new code.');
    }

    const session = sessions[0];
    if (new Date(session.expires_at).getTime() <= Date.now()) {
      await conn.execute('DELETE FROM otp_sessions WHERE email_hash = ?', [emailHash]);
      await conn.commit();
      throw new AppError(400, 'OTP_EXPIRED', 'Verification code has expired. Please request a new one.');
    }

    if (session.attempts >= MAX_OTP_ATTEMPTS) {
      throw new AppError(429, 'OTP_MAX_ATTEMPTS', 'Too many failed attempts. Please request a new code.');
    }

    const expectedHmac = computeOtpHmac(email, otp);
    if (!timingSafeHexMatch(expectedHmac, session.otp_hmac)) {
      await conn.execute('UPDATE otp_sessions SET attempts = attempts + 1 WHERE email_hash = ?', [emailHash]);
      await conn.commit();
      const remaining = Math.max(0, MAX_OTP_ATTEMPTS - (session.attempts + 1));
      throw new AppError(400, 'OTP_INVALID', 'Invalid verification code', { attemptsRemaining: remaining });
    }

    await conn.execute('DELETE FROM otp_sessions WHERE email_hash = ?', [emailHash]);

    const [existingUsers] = await conn.execute('SELECT * FROM users WHERE email = ? FOR UPDATE', [email]);
    let userRow;
    let isNewUser = false;

    if (existingUsers.length === 0) {
      isNewUser = true;
      const userId = generateShortUserId();
      await conn.execute(
        `INSERT INTO users (id, email, is_email_verified, auth_provider, is_profile_complete)
         VALUES (?, ?, 1, 'email_otp', 0)`,
        [userId, email]
      );
      const [created] = await conn.execute('SELECT * FROM users WHERE id = ?', [userId]);
      userRow = created[0];
    } else {
      userRow = existingUsers[0];
      if (!userRow.is_active) {
        throw new AppError(403, 'ACCOUNT_DISABLED', 'This account has been deactivated');
      }
      await conn.execute('UPDATE users SET is_email_verified = 1 WHERE id = ?', [userRow.id]);
      userRow.is_email_verified = 1;
    }

    const tokens = await createSessionTokens(conn, userRow, meta);
    const interests = await getUserInterests(conn, userRow.id);

    return {
      success: true,
      ...tokens,
      isNewUser,
      user: serializeUser(userRow, interests),
    };
  });
}

async function loginWithGoogle(idToken, meta = {}) {
  let decoded;
  try {
    decoded = await verifyGoogleIdToken(idToken);
  } catch (err) {
    if (err.code === 'FIREBASE_NOT_CONFIGURED') throw err;
    throw new AppError(401, 'INVALID_GOOGLE_TOKEN', 'Invalid or expired Google sign-in token');
  }

  if (!decoded || !decoded.uid || !decoded.email) {
    throw new AppError(401, 'INVALID_GOOGLE_TOKEN', 'Google token did not include required user info');
  }

  const email = normalizeEmail(decoded.email);
  const fullName = String(decoded.name || '').trim();
  const [firstNamePart, ...restName] = fullName ? fullName.split(/\s+/) : [''];
  const lastNamePart = restName.join(' ');

  return withTransaction(async (conn) => {
    const [existing] = await conn.execute(
      'SELECT * FROM users WHERE firebase_uid = ? OR email = ? LIMIT 1 FOR UPDATE',
      [decoded.uid, email]
    );

    let userRow;
    let isNewUser = false;

    if (existing.length === 0) {
      isNewUser = true;
      const userId = generateShortUserId();
      await conn.execute(
        `INSERT INTO users (
           id, firebase_uid, email, is_email_verified, auth_provider,
           first_name, last_name, photo_url, is_profile_complete
         ) VALUES (?, ?, ?, ?, 'google', ?, ?, ?, 0)`,
        [
          userId,
          decoded.uid,
          email,
          decoded.email_verified ? 1 : 0,
          firstNamePart || '',
          lastNamePart || '',
          decoded.picture || null,
        ]
      );
      const [created] = await conn.execute('SELECT * FROM users WHERE id = ?', [userId]);
      userRow = created[0];
    } else {
      userRow = existing[0];
      if (!userRow.is_active) {
        throw new AppError(403, 'ACCOUNT_DISABLED', 'This account has been deactivated');
      }
      const hasUsername = Boolean(userRow.normalized_username);
      const isProfileComplete = hasUsername && userRow.is_profile_complete ? 1 : 0;
      await conn.execute(
        `UPDATE users
         SET firebase_uid = COALESCE(firebase_uid, ?),
             is_email_verified = GREATEST(is_email_verified, ?),
             photo_url = COALESCE(photo_url, ?),
             is_profile_complete = ?
         WHERE id = ?`,
        [decoded.uid, decoded.email_verified ? 1 : 0, decoded.picture || null, isProfileComplete, userRow.id]
      );
      const [refreshed] = await conn.execute('SELECT * FROM users WHERE id = ?', [userRow.id]);
      userRow = refreshed[0];
    }

    const tokens = await createSessionTokens(conn, userRow, meta);
    const interests = await getUserInterests(conn, userRow.id);

    return {
      success: true,
      ...tokens,
      isNewUser,
      user: serializeUser(userRow, interests),
    };
  });
}

async function loginStaticDemo(emailInput, meta = {}) {
  if (!env.ENABLE_STATIC_DEMO_LOGIN) {
    throw new AppError(403, 'STATIC_LOGIN_DISABLED', 'Static demo login is disabled in this environment');
  }
  const email = normalizeEmail(emailInput);
  if (email !== normalizeEmail(env.STATIC_LOGIN_EMAIL)) {
    throw new AppError(403, 'INVALID_DEMO_EMAIL', 'Email is not authorized for static demo login');
  }

  return withTransaction(async (conn) => {
    const [existing] = await conn.execute('SELECT * FROM users WHERE email = ? FOR UPDATE', [email]);
    let userRow;
    let isNewUser = false;

    if (existing.length === 0) {
      isNewUser = true;
      const userId = generateShortUserId();
      await conn.execute(
        `INSERT INTO users (
           id, email, is_email_verified, auth_provider, first_name, last_name,
           username, normalized_username, selected_city, location_summary, is_profile_complete
         ) VALUES (?, ?, 1, 'static_email', 'Tolii', 'Demo', 'tolii_demo', 'tolii_demo', 'Bhavnagar', 'Bhavnagar, Gujarat', 1)`,
        [userId, email]
      );
      const [created] = await conn.execute('SELECT * FROM users WHERE id = ?', [userId]);
      userRow = created[0];
    } else {
      userRow = existing[0];
    }

    const tokens = await createSessionTokens(conn, userRow, meta);
    const interests = await getUserInterests(conn, userRow.id);

    return {
      success: true,
      ...tokens,
      isNewUser,
      user: serializeUser(userRow, interests),
    };
  });
}

async function refreshSession(rawRefreshToken, meta = {}) {
  const hash = sha256Hex(String(rawRefreshToken || ''));
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      'SELECT * FROM user_sessions WHERE refresh_token_hash = ? FOR UPDATE',
      [hash]
    );
    if (rows.length === 0) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid');
    }
    const session = rows[0];
    if (session.revoked_at !== null || new Date(session.expires_at).getTime() <= Date.now()) {
      throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Refresh token is expired or revoked');
    }

    const [users] = await conn.execute('SELECT * FROM users WHERE id = ? AND is_active = 1 LIMIT 1', [
      session.user_id,
    ]);
    if (users.length === 0) {
      throw new AppError(401, 'UNAUTHORIZED', 'User account is inactive or missing');
    }

    await conn.execute('UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP(3) WHERE id = ?', [
      session.id,
    ]);

    const tokens = await createSessionTokens(conn, users[0], meta);
    return {
      success: true,
      ...tokens,
    };
  });
}

async function logoutSession(userId, rawRefreshToken, fcmToken = null) {
  const pool = getPool();
  if (rawRefreshToken) {
    const hash = sha256Hex(rawRefreshToken);
    await pool.execute(
      'UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP(3) WHERE user_id = ? AND refresh_token_hash = ? AND revoked_at IS NULL',
      [userId, hash]
    );
  }
  if (fcmToken) {
    await pool.execute('DELETE FROM user_fcm_tokens WHERE user_id = ? AND fcm_token = ?', [userId, fcmToken]);
  }
  return { success: true };
}

async function requestWhatsAppOtp(phoneInput) {
  const { digits, e164 } = normalizeWhatsAppPhone(phoneInput);
  const phoneHash = sha256Hex(digits);
  const now = new Date();
  const otp = String(crypto.randomInt(100000, 1000000));
  const otpHmac = computeOtpHmac(digits, otp);
  const resendAvailableAt = new Date(now.getTime() + RESEND_COOLDOWN_MS);
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

  await withTransaction(async (conn) => {
    const [existing] = await conn.execute(
      'SELECT resend_available_at FROM phone_otp_sessions WHERE phone_hash = ? FOR UPDATE',
      [phoneHash]
    );
    if (existing.length > 0) {
      const nextAllowed = new Date(existing[0].resend_available_at).getTime();
      if (nextAllowed > Date.now()) {
        const waitSec = Math.ceil((nextAllowed - Date.now()) / 1000);
        throw new AppError(429, 'OTP_COOLDOWN', `Please wait ${waitSec}s before requesting another OTP`, {
          retryAfterSeconds: waitSec,
        });
      }
    }

    await conn.execute(
      `INSERT INTO phone_otp_sessions (phone_hash, phone_number, otp_hmac, attempts, resend_available_at, expires_at)
       VALUES (?, ?, ?, 0, ?, ?)
       ON DUPLICATE KEY UPDATE
         phone_number = VALUES(phone_number),
         otp_hmac = VALUES(otp_hmac),
         attempts = 0,
         resend_available_at = VALUES(resend_available_at),
         expires_at = VALUES(expires_at)`,
      [phoneHash, e164, otpHmac, resendAvailableAt, expiresAt]
    );
  });

  const message =
    `*TOLII Verification Code*\n\n` +
    `Your login OTP is: *${otp}*\n` +
    `Valid for 5 minutes. Do not share this code with anyone.`;

  try {
    const delivery = await sendWhatsAppText(digits, message);
    return {
      success: true,
      message: 'Verification code sent to WhatsApp',
      phoneNumber: e164,
      provider: delivery.provider,
      resendAfterSeconds: 60,
      expiresInSeconds: 300,
    };
  } catch (err) {
    // Clear cooldown if delivery failed so user can retry once connected
    await getPool().execute('DELETE FROM phone_otp_sessions WHERE phone_hash = ?', [phoneHash]);
    throw err;
  }
}

async function verifyWhatsAppOtp(phoneInput, otpInput, meta = {}) {
  const { digits, e164 } = normalizeWhatsAppPhone(phoneInput);
  const phoneHash = sha256Hex(digits);
  const otp = String(otpInput || '').trim();

  return withTransaction(async (conn) => {
    const [sessions] = await conn.execute(
      'SELECT * FROM phone_otp_sessions WHERE phone_hash = ? FOR UPDATE',
      [phoneHash]
    );
    if (sessions.length === 0) {
      throw new AppError(400, 'OTP_NOT_FOUND', 'No active WhatsApp OTP session found. Please request a new code.');
    }

    const session = sessions[0];
    if (new Date(session.expires_at).getTime() <= Date.now()) {
      await conn.execute('DELETE FROM phone_otp_sessions WHERE phone_hash = ?', [phoneHash]);
      await conn.commit();
      throw new AppError(400, 'OTP_EXPIRED', 'Verification code has expired. Please request a new one.');
    }

    if (session.attempts >= MAX_OTP_ATTEMPTS) {
      throw new AppError(429, 'OTP_MAX_ATTEMPTS', 'Too many failed attempts. Please request a new code.');
    }

    const expectedHmac = computeOtpHmac(digits, otp);
    if (!timingSafeHexMatch(expectedHmac, session.otp_hmac)) {
      await conn.execute('UPDATE phone_otp_sessions SET attempts = attempts + 1 WHERE phone_hash = ?', [phoneHash]);
      await conn.commit();
      const remaining = Math.max(0, MAX_OTP_ATTEMPTS - (session.attempts + 1));
      throw new AppError(400, 'OTP_INVALID', 'Invalid verification code', { attemptsRemaining: remaining });
    }

    await conn.execute('DELETE FROM phone_otp_sessions WHERE phone_hash = ?', [phoneHash]);

    const [existingUsers] = await conn.execute(
      'SELECT * FROM users WHERE phone_number = ? FOR UPDATE',
      [e164]
    );
    let userRow;
    let isNewUser = false;

    if (existingUsers.length === 0) {
      isNewUser = true;
      const userId = generateShortUserId();
      await conn.execute(
        `INSERT INTO users (id, email, phone_number, is_phone_verified, auth_provider, is_profile_complete)
         VALUES (?, NULL, ?, 1, 'whatsapp_otp', 0)`,
        [userId, e164]
      );
      const [created] = await conn.execute('SELECT * FROM users WHERE id = ?', [userId]);
      userRow = created[0];
    } else {
      userRow = existingUsers[0];
      if (!userRow.is_active) {
        throw new AppError(403, 'ACCOUNT_DISABLED', 'This account has been deactivated');
      }
      await conn.execute('UPDATE users SET is_phone_verified = 1 WHERE id = ?', [userRow.id]);
      userRow.is_phone_verified = 1;
    }

    const tokens = await createSessionTokens(conn, userRow, meta);
    const interests = await getUserInterests(conn, userRow.id);

    return {
      success: true,
      ...tokens,
      isNewUser,
      user: serializeUser(userRow, interests),
    };
  });
}

module.exports = {
  hashPassword,
  verifyPassword,
  ensureBootstrapAdmin,
  loginAdminWithPassword,
  requestEmailOtp,
  verifyEmailOtp,
  requestWhatsAppOtp,
  verifyWhatsAppOtp,
  loginWithGoogle,
  loginStaticDemo,
  refreshSession,
  logoutSession,
  serializeUser,
  getUserInterests,
  signAccessToken,
  createSessionTokens,
};
