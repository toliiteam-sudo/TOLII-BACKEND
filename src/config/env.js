const dotenv = require('dotenv');
const { z } = require('zod');

dotenv.config();

// Support managed hosting platforms (e.g. Hostinger) that inject DATABASE_URL=mysql://user:pass@host:port/db
if (process.env.DATABASE_URL) {
  try {
    const dbUrl = new URL(process.env.DATABASE_URL);
    if (!process.env.DB_HOST && dbUrl.hostname) process.env.DB_HOST = dbUrl.hostname;
    if (!process.env.DB_PORT && dbUrl.port) process.env.DB_PORT = dbUrl.port;
    if (!process.env.DB_USER && dbUrl.username) process.env.DB_USER = decodeURIComponent(dbUrl.username);
    if (!process.env.DB_PASSWORD && dbUrl.password) process.env.DB_PASSWORD = decodeURIComponent(dbUrl.password);
    const dbNameFromUrl = dbUrl.pathname ? dbUrl.pathname.replace(/^\/+/, '') : '';
    if (!process.env.DB_NAME && dbNameFromUrl) process.env.DB_NAME = dbNameFromUrl;
  } catch (err) {
    console.warn('Could not parse DATABASE_URL:', err.message);
  }
}

const boolFromEnv = (defaultVal = false) =>
  z.preprocess((val) => {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') {
      const lower = val.trim().toLowerCase();
      if (lower === 'true' || lower === '1') return true;
      if (lower === 'false' || lower === '0' || lower === '') return false;
    }
    return defaultVal;
  }, z.boolean());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  PUBLIC_WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
  PUBLIC_SHARE_ORIGIN: z.string().optional().default(''),

  DB_HOST: z.string().min(1).default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().positive().default(3306),
  DB_NAME: z.string().min(1).default('tolii_dev'),
  DB_TEST_NAME: z.string().min(1).default('tolii_test'),
  DB_USER: z.string().min(1).default('root'),
  DB_PASSWORD: z.string().default(''),
  DB_POOL_LIMIT: z.coerce.number().int().min(1).max(100).default(10),

  JWT_ACCESS_SECRET: z.string().min(16).default('dev_access_secret_change_in_production_64_chars'),
  JWT_REFRESH_SECRET: z.string().min(16).default('dev_refresh_secret_change_in_production_64_chars'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('1d'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('30d'),
  OTP_SECRET: z.string().min(8).default('dev_otp_secret_change_in_production'),

  ENABLE_STATIC_DEMO_LOGIN: boolFromEnv(false),
  STATIC_LOGIN_EMAIL: z.string().email().default('tolli@gmail.com'),

  // Optional Admin Password Login Bootstrap (never commit real passwords)
  ADMIN_LOGIN_EMAIL: z.string().optional().default(''),
  ADMIN_LOGIN_PASSWORD: z.string().optional().default(''),

  FIREBASE_SERVICE_ACCOUNT: z.string().optional().default(''),

  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().default(465),
  SMTP_SECURE: boolFromEnv(true),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  GMAIL_CLIENT_ID: z.string().optional().default(''),
  GMAIL_CLIENT_SECRET: z.string().optional().default(''),
  GMAIL_REFRESH_TOKEN: z.string().optional().default(''),
  BREVO_API_KEY: z.string().optional().default(''),
  MAILJET_API_KEY: z.string().optional().default(''),
  MAILJET_SECRET_KEY: z.string().optional().default(''),
  RESEND_API_KEY: z.string().optional().default(''),
  OTP_FROM_EMAIL: z.string().default('no-reply@tolii.app'),
  OTP_FROM_NAME: z.string().default('TOLII'),

  RAZORPAY_KEY_ID: z.string().optional().default(''),
  RAZORPAY_KEY_SECRET: z.string().optional().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional().default(''),

  MEDIA_STORAGE_DRIVER: z.enum(['local_disk', 's3', 'r2']).default('local_disk'),
  UPLOAD_DIR: z.string().default('./uploads'),
  CDN_BASE_URL: z.string().default('http://localhost:3000/uploads'),
  S3_ENDPOINT: z.string().optional().default(''),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().optional().default(''),
  S3_ACCESS_KEY_ID: z.string().optional().default(''),
  S3_SECRET_ACCESS_KEY: z.string().optional().default(''),

  ANDROID_CERT_SHA256_LIST: z.string().optional().default(''),
  APPLE_TEAM_ID: z.string().optional().default(''),
  PLAY_STORE_URL: z.string().optional().default(''),
  APP_STORE_URL: z.string().optional().default(''),

  COUNT_PENDING_IN_OVERLAP: boolFromEnv(true),
  TRAVEL_BUFFER_MINUTES: z.coerce.number().int().min(0).default(0),
  CORS_ORIGINS: z.string().default('*'),

  // WhatsApp Baileys OTP
  WHATSAPP_ENABLED: boolFromEnv(false),
  WHATSAPP_SENDER_NUMBER: z.string().default('919157218487'),
  WHATSAPP_SESSION_DIR: z.string().default('./whatsapp_session'),
  WHATSAPP_ADMIN_KEY: z.string().optional().default(''),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  throw new Error('Invalid environment variables');
}

const env = parsed.data;

if (env.NODE_ENV === 'production') {
  const missing = [];
  if (!env.DB_PASSWORD && !process.env.DATABASE_URL) missing.push('DB_PASSWORD or DATABASE_URL');
  if (!process.env.JWT_ACCESS_SECRET || env.JWT_ACCESS_SECRET.startsWith('dev_')) {
    missing.push('JWT_ACCESS_SECRET');
  }
  if (!process.env.JWT_REFRESH_SECRET || env.JWT_REFRESH_SECRET.startsWith('dev_')) {
    missing.push('JWT_REFRESH_SECRET');
  }
  if (!process.env.OTP_SECRET || env.OTP_SECRET.startsWith('dev_')) {
    missing.push('OTP_SECRET');
  }
  if (!process.env.PUBLIC_WEB_ORIGIN) missing.push('PUBLIC_WEB_ORIGIN');
  if (env.ENABLE_STATIC_DEMO_LOGIN) {
    missing.push('ENABLE_STATIC_DEMO_LOGIN must be false in production');
  }
  if (!env.CORS_ORIGINS || env.CORS_ORIGINS.trim() === '*') {
    missing.push('CORS_ORIGINS (wildcard * is not allowed in production)');
  }
  if (env.WHATSAPP_ADMIN_KEY && env.WHATSAPP_ADMIN_KEY.length < 16) {
    console.warn('SECURITY WARNING: WHATSAPP_ADMIN_KEY should be at least 16 characters in production.');
  }
  if (missing.length > 0) {
    throw new Error(`Missing or insecure required production env vars: ${missing.join(', ')}`);
  }
}

module.exports = { env };
