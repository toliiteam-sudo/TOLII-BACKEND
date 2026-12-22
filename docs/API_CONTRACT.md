# TOLII Backend API & Real-Time Contract (`v1.1.0`)

**Base URL (Production):** `https://api.tolii.in`  
**Base URL (Local Dev):** `http://localhost:3000`  
**Auth Header:** `Authorization: Bearer <accessToken>`  
**Content-Type:** `application/json` (except `POST /api/media/upload` which uses `multipart/form-data`)

---

## 1. Architecture & Code Structure
The backend uses a clean modular architecture (`routes -> service -> db/mysql2 transaction -> sockets/notifications`):

```text
src/
├── app.js                 # Express app, Helmet, CORS, rate limiters, route mounting
├── server.js              # HTTP + Socket.IO entrypoint (non-blocking listen + background DB init)
├── config/                # env.js (Zod validated), db.js (mysql2 pool + withTransaction), firebase.js, razorpay.js
├── middleware/            # auth.js, adminAuth.js, rawBody.js, rateLimiter.js, validate.js, errorHandler.js
├── db/
│   ├── migrate.js         # Idempotent SQL migration runner
│   ├── migrations/        # 001_init_schema.sql, 002_whatsapp_otp.sql
│   └── seeds/seed.js      # Idempotent initial catalog seed
├── modules/
│   ├── auth/              # WhatsApp OTP, Email OTP, Google ID Token, Refresh Rotation, Logout
│   ├── whatsapp/          # Baileys v7 WebSocket gateway, QR/Pairing UI, JID normalization
│   ├── users/             # Profile CRUD, atomic username claim, fitness sync, dynamic activity-summary
│   ├── catalog/           # Dynamic sports_categories, banners, app_configs
│   ├── venues/            # Venues & courts with Haversine distance
│   ├── coupons/           # Coupon evaluation & redemption rules
│   ├── bookings/          # 30-min availability, FOR UPDATE holds, Razorpay verify & webhooks, tiered refunds
│   ├── activities/        # Explore/Mine/Detail, schedule overlap locks, join/request/approve/leave
│   ├── communities/       # Public communities + chat room sync
│   ├── chat/              # REST history, messages, polls, delivery/read receipts
│   ├── media/             # Multipart image/video upload (local_disk or S3/R2)
│   ├── notifications/     # In-app feed, chat coalescing, FCM multicast push + token pruning
│   ├── sharing/           # .well-known assetlinks/AASA, public preview, share attribution, OG fallback
│   └── admin/             # Admin-only CRUD routes (role === 'admin')
├── sockets/               # Socket.IO JWT auth, room registry, real-time chat/ticks/polls/notifications
└── jobs/cleanup.js        # Periodic cleanup of expired holds, OTPs, and past activities
```

### Standard Response Envelope
- **Success:** `{ "success": true, ... }`
- **Error:** `{ "success": false, "code": "ERROR_CODE", "message": "Human readable message", "details": {} }`

---

## 2. Authentication Flow (Plug-and-Play for Flutter)
1. **WhatsApp OTP Login:**
   - `POST /api/auth/whatsapp/request-otp` `{ "phone": "7984551150" }` -> normalizes to `+917984551150`, sends 6-digit OTP via Baileys, 60s cooldown (`429 OTP_COOLDOWN`).
   - `POST /api/auth/whatsapp/verify-otp` `{ "phone": "7984551150", "otp": "123456" }` -> 5-attempt lock (`429 OTP_MAX_ATTEMPTS`), returns `{ accessToken, refreshToken, isNewUser, user }`.
2. **Google Sign-In:**
   - Flutter signs in with Google + Firebase Auth, extracts `Firebase ID Token`, calls `POST /api/auth/google` `{ "idToken": "..." }` -> returns `{ accessToken, refreshToken, isNewUser, user }`.
3. **Email OTP Login (when SMTP configured):**
   - `POST /api/auth/request-otp` `{ "email": "..." }`
   - `POST /api/auth/verify-otp` `{ "email": "...", "otp": "123456" }`
4. **Token Lifecycle:**
   - Store `accessToken` + `refreshToken` in `flutter_secure_storage`.
   - On `401 TOKEN_EXPIRED`, call `POST /api/auth/refresh` `{ "refreshToken": "..." }` to rotate tokens and retry once.
   - On logout, call `POST /api/auth/logout` `{ "refreshToken": "...", "fcmToken": "..." }`.
5. **Onboarding Routing:**
   - Check `user.isProfileComplete`: if `false`, route user through Location -> Interests -> Username (`PATCH /api/users/me` with `isProfileComplete: true`).

---

## 3. Complete Endpoint Reference

### Health & Config
- `GET /` -> `{ status: 'ok', service: 'tolii-api', timestampMs }`
- `GET /api/config` -> App settings (`minSupportedVersion`, `latestVersion`, `forceUpdate`, `maintenanceMode`, `razorpayMode`)
- `GET /api/catalog/sports` -> `{ exploreCategories, venueSports, interestOptions, sports }`
- `GET /api/catalog/banners` -> `{ banners }`

### Users (`/api/users`) — Auth Required
- `GET /api/users/me`
- `PATCH /api/users/me` (atomic username uniqueness `409 USERNAME_TAKEN`, interests, location, `isProfileComplete`)
- `DELETE /api/users/me` (blocks `409` if hosting active future activities or confirmed bookings; otherwise anonymizes & revokes sessions)
- `GET /api/users/username-available?username=...`
- `POST /api/users/me/fitness-sync` `{ date, steps, calories, distanceKm, source }`
- `GET /api/users/me/activity-summary` -> `{ activeLevel, progressFactor, gamesPlayedCount, gamesHostedCount, bookingsCount, recentFeed }`

### Venues, Coupons & Bookings
- `GET /api/venues?city=&sport=&search=&lat=&lng=&filter=&sort=&limit=`
- `GET /api/venues/:venueId`
- `GET /api/bookings/availability?venueId=&courtId=&date=YYYY-MM-DD`
- `GET /api/coupons?venueId=&sportId=&amountPaise=`
- `POST /api/coupons/validate` `{ code, venueId, sportId?, sportName?, amountPaise }`
- `GET /api/bookings/me` (Auth)
- `GET /api/bookings/:bookingId` (Auth)
- `POST /api/bookings/prepare-payment` (Auth) `{ venueId, courtId, date, startTime, durationMinutes, couponCode?, sportId? }` -> `409 SLOT_UNAVAILABLE` on overlap
- `POST /api/payments/verify` (Auth) `{ bookingId, razorpayOrderId, razorpayPaymentId, razorpaySignature }`
- `POST /api/bookings/:bookingId/release-hold` (Auth)
- `POST /api/bookings/:bookingId/cancel` (Auth) -> tiered refunds (`>=24h: 100%`, `12..24h: 50%`, `<12h: 0%`)
- `PATCH /api/bookings/:bookingId/link-game` (Auth) `{ gameId }`
- `POST /api/webhooks/razorpay` (HMAC `X-Razorpay-Signature` verified via `req.rawBody`)

### Activities & Communities
- `GET /api/activities?city=&sport=&date=&lat=&lng=&radiusKm=&search=&includeMine=`
- `GET /api/activities/mine` (Auth)
- `GET /api/activities/:activityId`
- `POST /api/activities` (Auth)
- `PATCH /api/activities/:activityId` (Auth, host/co-host)
- `DELETE /api/activities/:activityId` or `POST /api/activities/:activityId/cancel` (Auth, host)
- `POST /api/activities/:activityId/join` (Auth) `{ viaShareLink?, optInWaitlist? }` (`403 INVITE_ONLY` on share links/invite-only)
- `POST /api/activities/:activityId/request-join` (Auth) `{ viaShareLink? }` (`409 TIME_CONFLICT` on overlap)
- `POST /api/activities/:activityId/respond-request` (Auth, host/co-host) `{ targetUid, accept }`
- `POST /api/activities/:activityId/leave` (Auth) `{ targetUid? }`
- `GET /api/communities`
- `POST /api/communities/:communityId/join` (Auth)
- `POST /api/communities/:communityId/leave` (Auth)

### Chat, Media & Notifications
- `GET /api/chat/rooms` (Auth — active non-expired activities + joined communities)
- `GET /api/chat/rooms/:roomId/messages?before=&limit=50` (Auth)
- `POST /api/chat/rooms/:roomId/messages` (Auth) `{ type: 'text'|'image'|'video'|'location'|'poll', text?, mediaAssetId?, mediaUrl?, location?, poll? }`
- `POST /api/chat/rooms/:roomId/read` (Auth) `{ messageIds? }`
- `POST /api/chat/polls/:messageId/vote` (Auth) `{ optionId }`
- `POST /api/media/upload` (Auth, multipart `file` + `purpose`: `profile_photo` | `chat_image` | `chat_video` | `venue_image` | `banner_image`)
- `GET /api/notifications?limit=50&offset=0` (Auth)
- `POST /api/notifications/register-token` (Auth) `{ fcmToken, platform }`
- `POST /api/notifications/:notificationId/read` (Auth)
- `POST /api/notifications/read-all` (Auth)
- `DELETE /api/notifications/:notificationId` (Auth)
- `DELETE /api/notifications/clear-all` (Auth)

### Deep Links & Sharing
- `GET /.well-known/assetlinks.json`
- `GET /.well-known/apple-app-site-association`
- `GET /api/activities/:activityId/public`
- `POST /api/activities/:activityId/share-events` `{ eventType, visitorId? }`
- `GET /g/:activityId` (primary branded short share page, e.g. `https://tolii.in/g/g_7k9m2x4p`; `activity.shareUrl` returned in activity responses)
- `GET /activity/:activityId` (backward-compatible alias)

### Admin & WhatsApp Gateway
- `GET /api/whatsapp/status`, `GET /api/whatsapp/qr`, `POST /api/whatsapp/pairing-code`, `POST /api/whatsapp/test-send`, `POST /api/whatsapp/logout` (Admin JWT or `WHATSAPP_ADMIN_KEY`)
- `POST /api/admin/venues`, `POST /api/admin/venues/:venueId/courts`, `POST /api/admin/venues/:venueId/holidays`, `DELETE /api/admin/venues/:venueId/holidays/:date`, `POST /api/admin/venues/:venueId/blocks`, `POST /api/admin/coupons`, `POST /api/admin/banners`, `POST /api/admin/communities`, `POST /api/admin/sports`, `PUT /api/admin/config/:key` (Admin JWT)

---

## 4. Socket.IO Real-Time Protocol
- **URL:** `https://api.tolii.in`
- **Transports:** `['websocket', 'polling']`
- **Handshake Auth:** `{ auth: { token: "<accessToken>" } }`
- **Client -> Server:** `room:join`, `room:leave`, `message:send`, `message:delivered`, `message:read`, `poll:vote`, `typing:start`, `typing:stop`
- **Server -> Client:** `message:new`, `receipt:updated`, `poll:updated`, `room:updated`, `notification:new`, `notification:updated`, `notification:deleted`, `activity:updated`
