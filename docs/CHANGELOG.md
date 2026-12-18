# Changelog

All notable changes to the **TOLII Standalone Backend** are documented in this file.

## [1.1.0] - 2026-12-17
### Added
- WhatsApp OTP authentication via `@whiskeysockets/baileys` (`POST /api/auth/whatsapp/request-otp`, `POST /api/auth/whatsapp/verify-otp`).
- Database migration `002_whatsapp_otp.sql` (`phone_otp_sessions` table, nullable `users.email`, unique `users.phone_number`, `is_phone_verified`, `whatsapp_otp` auth provider).
- WhatsApp Gateway management routes (`/api/whatsapp/status`, `/api/whatsapp/qr`, `/api/whatsapp/pairing-code`, `/api/whatsapp/test-send`, `/api/whatsapp/logout`).
- Automated test suite `tests/10_whatsapp_auth.test.js` (20/20 total tests passing).

### Security & Deployment
- Non-blocking synchronous `httpServer.listen()` startup in `src/server.js` with background DB migration/seeding for Hostinger compatibility.
- Automatic `DATABASE_URL` parsing in `src/config/env.js`.
- Production security hardening in `src/app.js` (`X-Powered-By` disabled, strict `CORS_ORIGINS` allowlist, `nosniff` + `dotfiles: 'deny'` on `/uploads`).

## [1.0.0] - 2026-12-15
### Added
- Initial standalone Node.js + Express + MySQL 8.0 + Socket.IO backend replacing Firestore, Firebase Storage, and Render.
- Full schema `001_init_schema.sql` (37 tables) and idempotent `seed.js` catalog.
- Hybrid Auth (Google ID token exchange, Email OTP, JWT + refresh token rotation).
- Venues, 30-min server-authoritative availability, coupons, Razorpay bookings/webhooks, activities with schedule overlap locks, communities, real-time chat/polls/ticks, media uploads, notifications/FCM, deep links, and admin CRUD endpoints.
- Automated integration & concurrency test suite (`tests/01` through `tests/09`).
