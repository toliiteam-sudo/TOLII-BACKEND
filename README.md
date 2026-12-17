# TOLII Standalone Backend

Production Node.js + Express + MySQL 8.0+ + Socket.IO backend for TOLII, replacing Firebase Firestore, Firebase Storage, and Render workarounds.

## Prerequisites
- Node.js >= 20 LTS
- MySQL 8.0+ (`InnoDB`, `utf8mb4_unicode_ci`)

## Setup
1. Copy `.env.example` to `.env` and fill in your MySQL credentials, JWT/OTP secrets, `PUBLIC_WEB_ORIGIN`, Razorpay keys, email OTP provider, and Firebase Admin service account (for Google Sign-In verification & FCM push only).
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run database migrations and initial seeds:
   ```bash
   npm run migrate
   npm run seed
   ```
4. Start the server:
   ```bash
   npm start
   ```

## Automated Tests
Ensure MySQL 8.0+ is running and `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, and `DB_TEST_NAME` are set in `.env`, then run:
```bash
npm test
```

## Hostinger Deployment Checklist
1. Extract `tolii-backend-hostinger.zip` into your Hostinger Node.js app root directory (or VPS `/var/www/tolii-backend`).
2. Create `.env` from `.env.example` (or set Environment Variables in Hostinger hPanel) with production values:
   - `NODE_ENV=production`
   - `PORT=3000` (Hostinger automatically injects `PORT` if managed)
   - `PUBLIC_WEB_ORIGIN=https://api.yourdomain.com`
   - `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_POOL_LIMIT=10`
   - Strong random `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `OTP_SECRET`
   - `FIREBASE_SERVICE_ACCOUNT`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
   - Email OTP credentials (`SMTP_*` / `BREVO_API_KEY` / `RESEND_API_KEY`)
   - `MEDIA_STORAGE_DRIVER` (`r2`/`s3` recommended, or `local_disk` with `UPLOAD_DIR` outside the deploy folder) and `CDN_BASE_URL`
   - `ANDROID_CERT_SHA256_LIST` and `APPLE_TEAM_ID`
3. Install production dependencies & initialize MySQL:
   ```bash
   npm install --omit=dev
   npm run migrate
   npm run seed
   ```
4. Start entry point: `npm start` (`src/server.js`).

## Key Features Implemented
- **Hybrid Auth (`src/modules/auth/`)**: Google Firebase ID Token verification (`POST /api/auth/google`), custom Email OTP with 60s cooldown + HMAC-SHA256 + 5-attempt lock (`POST /api/auth/request-otp`, `POST /api/auth/verify-otp`), JWT access + rotating DB refresh tokens (`POST /api/auth/refresh`, `POST /api/auth/logout`), and env-gated static demo login.
- **Dynamic Catalog & Users (`src/modules/users/`, `src/modules/catalog/`)**: Atomic username claiming, interests, fitness sync, dynamic `activity-summary`, sports categories, banners, and app config.
- **Venues, Bookings & Razorpay (`src/modules/venues/`, `src/modules/coupons/`, `src/modules/bookings/`)**: Server-authoritative 30-min availability, holidays/blocks, InnoDB `SELECT ... FOR UPDATE` holds, server-side pricing + coupons, Razorpay order/payment HMAC verification, idempotent webhooks (`req.rawBody`), and tiered refunds (`100%` / `50%` / `0%`).
- **Activities & Communities (`src/modules/activities/`, `src/modules/communities/`)**: Schedule overlap locking (`user_schedule_commitments`), share-link invite-only guard, host-only approval, waitlist, system chat pills, and community membership.
- **Real-Time Chat, Media & Notifications (`src/modules/chat/`, `src/modules/media/`, `src/modules/notifications/`, `src/sockets/`)**: Socket.IO (`websocket` + `polling`), delivery/read ticks, single/multi-select polls, location messages, S3/R2 or persistent local disk uploads, coalesced chat notifications, and FCM multicast push with dead-token pruning.
- **Deep Links & Admin (`src/modules/sharing/`, `src/modules/admin/`)**: `/.well-known/assetlinks.json`, `/.well-known/apple-app-site-association`, `/api/activities/:id/public`, deduplicated share attribution, OpenGraph HTML fallback, and `/api/admin/*` management routes.
