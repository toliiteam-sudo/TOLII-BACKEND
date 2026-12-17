const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { env } = require('./config/env');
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

function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  const corsOrigins =
    env.CORS_ORIGINS === '*'
      ? '*'
      : env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);
  app.use(cors({ origin: corsOrigins }));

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

  // Serve local uploads cleanly when MEDIA_STORAGE_DRIVER=local_disk
  if (env.MEDIA_STORAGE_DRIVER === 'local_disk') {
    app.use('/uploads', express.static(path.resolve(env.UPLOAD_DIR)));
  }

  // Deep links, .well-known & public sharing
  app.use('/', sharingRoutes);

  // Core API Routes
  app.use('/api', catalogRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/venues', venueRoutes);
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

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
