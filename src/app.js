const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { env } = require('./config/env');
const { getPool } = require('./config/db');
const { captureRawBody } = require('./middleware/rawBody');
const { apiLimiter } = require('./middleware/rateLimiter');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

const authRoutes = require('./modules/auth/authRoutes');
const userRoutes = require('./modules/users/userRoutes');
const catalogRoutes = require('./modules/catalog/catalogRoutes');
const venueRoutes = require('./modules/venues/venueRoutes');
const couponRoutes = require('./modules/coupons/couponRoutes');
const bookingRoutes = require('./modules/bookings/bookingRoutes');
const paymentRoutes = require('./modules/bookings/paymentRoutes');
const webhookRoutes = require('./modules/bookings/webhookRoutes');
const activityRoutes = require('./modules/activities/activityRoutes');
const communityRoutes = require('./modules/communities/communityRoutes');
const chatRoutes = require('./modules/chat/chatRoutes');
const mediaRoutes = require('./modules/media/mediaRoutes');
const notificationRoutes = require('./modules/notifications/notificationRoutes');
const sharingRoutes = require('./modules/sharing/sharingRoutes');
const adminRoutes = require('./modules/admin/adminRoutes');
const cafeRoutes = require('./modules/cafes/cafeRoutes');
const cafeOfferRoutes = require('./modules/cafes/cafeOfferRoutes');
const cafeOwnerRoutes = require('./modules/cafes/cafeOwnerRoutes');
const cafeAdminRoutes = require('./modules/cafes/cafeAdminRoutes');
const outingRoutes = require('./modules/outings/outingRoutes');
const outingAdminRoutes = require('./modules/outings/outingAdminRoutes');
const whatsappRoutes = require('./modules/whatsapp/whatsappRoutes');

function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      contentSecurityPolicy: false,
    })
  );

  const allowedOrigins =
    env.CORS_ORIGINS === '*'
      ? null
      : env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);

  app.use(
    cors({
      origin: (origin, cb) => {
        // Allow native mobile apps / webhooks / curl (no Origin header) or wildcard dev mode
        if (!origin || !allowedOrigins) return cb(null, true);
        if (allowedOrigins.includes(origin)) return cb(null, true);
        return cb(null, false);
      },
      credentials: true,
    })
  );

  app.use(
    express.json({
      limit: '2mb',
      verify: captureRawBody,
    })
  );
  app.use(express.urlencoded({ extended: true }));

  app.use('/api', apiLimiter);

  app.get('/', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'tolii-api',
      timestampMs: Date.now(),
    });
  });

  const healthHandler = async (_req, res) => {
    let dbStatus = 'connected';
    try {
      await Promise.race([
        getPool().query('SELECT 1'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('db_ping_timeout')), 2000)),
      ]);
    } catch (_) {
      dbStatus = 'unavailable';
    }
    const ok = dbStatus === 'connected';
    res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'degraded',
      service: 'tolii-api',
      db: dbStatus,
      uptimeSeconds: Math.floor(process.uptime()),
      timestampMs: Date.now(),
    });
  };

  app.get('/health', healthHandler);
  app.get('/api/health', healthHandler);

  // Serve local uploads cleanly with nosniff & no directory/dotfile exposure
  if (env.MEDIA_STORAGE_DRIVER === 'local_disk') {
    app.use(
      '/uploads',
      express.static(path.resolve(env.UPLOAD_DIR), {
        dotfiles: 'deny',
        index: false,
        maxAge: '7d',
        setHeaders: (res) => {
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Content-Security-Policy', "default-src 'none'");
        },
      })
    );
  }

  // Deep links, .well-known & public sharing
  app.use('/', sharingRoutes);

  // Core API Routes
  app.use('/api', catalogRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/venues', venueRoutes);
  app.use('/api/cafes', cafeRoutes);
  app.use('/api/outings', outingRoutes);
  app.use('/api', cafeOfferRoutes);
  app.use('/api/cafe-owner', cafeOwnerRoutes);
  app.use('/api/coupons', couponRoutes);
  app.use('/api/bookings', bookingRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/webhooks', webhookRoutes);
  app.use('/api/activities', activityRoutes);
  app.use('/api/communities', communityRoutes);
  app.use('/api/chat', chatRoutes);
  app.use('/api/media', mediaRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/admin', cafeAdminRoutes);
  app.use('/api/admin', outingAdminRoutes);
  app.use('/api/whatsapp', whatsappRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
