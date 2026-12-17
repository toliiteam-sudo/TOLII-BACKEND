-- TOLII Standalone Backend - Initial MySQL 8.0+ Schema
-- Engine: InnoDB, Charset: utf8mb4, Collation: utf8mb4_unicode_ci

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(100) PRIMARY KEY,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 1. Auth, Users & Sessions
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(36) PRIMARY KEY,
  firebase_uid VARCHAR(128) NULL UNIQUE,
  email VARCHAR(255) NOT NULL UNIQUE,
  is_email_verified TINYINT(1) NOT NULL DEFAULT 0,
  phone_number VARCHAR(24) NULL,
  auth_provider ENUM('email_otp', 'google', 'static_email') NOT NULL DEFAULT 'email_otp',
  role ENUM('user', 'venue_partner', 'admin') NOT NULL DEFAULT 'user',
  first_name VARCHAR(80) NOT NULL DEFAULT '',
  last_name VARCHAR(80) NOT NULL DEFAULT '',
  username VARCHAR(40) NULL,
  normalized_username VARCHAR(40) NULL UNIQUE,
  photo_url VARCHAR(512) NULL,
  gender ENUM('Male', 'Female', 'Other', 'Prefer not to say') NULL,
  selected_state VARCHAR(80) NULL,
  selected_city VARCHAR(80) NOT NULL DEFAULT 'Bhavnagar',
  area_locality VARCHAR(160) NULL,
  street_address VARCHAR(255) NULL,
  pincode VARCHAR(16) NULL,
  landmark VARCHAR(160) NULL,
  location_summary VARCHAR(255) NOT NULL DEFAULT '',
  latitude DECIMAL(10,7) NULL,
  longitude DECIMAL(10,7) NULL,
  is_profile_complete TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX idx_users_city (selected_city),
  INDEX idx_users_location (latitude, longitude)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_sessions (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  refresh_token_hash CHAR(64) NOT NULL UNIQUE,
  device_info VARCHAR(255) NULL,
  ip_address VARCHAR(64) NULL,
  expires_at DATETIME(3) NOT NULL,
  revoked_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_user_sessions_user (user_id, revoked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS otp_sessions (
  email_hash CHAR(64) PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  otp_hmac CHAR(64) NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  resend_available_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX idx_otp_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Catalog, Interests, Banners & Fitness
CREATE TABLE IF NOT EXISTS sports_categories (
  id VARCHAR(36) PRIMARY KEY,
  slug VARCHAR(64) NOT NULL UNIQUE,
  name VARCHAR(80) NOT NULL,
  icon_key VARCHAR(64) NOT NULL,
  icon_url VARCHAR(512) NULL,
  bg_hex VARCHAR(16) NOT NULL DEFAULT '#EFF6FF',
  is_explore_category TINYINT(1) NOT NULL DEFAULT 0,
  is_venue_sport TINYINT(1) NOT NULL DEFAULT 0,
  is_interest_option TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_interests (
  user_id VARCHAR(36) NOT NULL,
  sport_id VARCHAR(36) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, sport_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (sport_id) REFERENCES sports_categories(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS banners (
  id VARCHAR(36) PRIMARY KEY,
  badge VARCHAR(64) NOT NULL,
  title VARCHAR(140) NOT NULL,
  subtitle VARCHAR(255) NOT NULL,
  gradient_start_hex VARCHAR(16) NOT NULL DEFAULT '#063E9E',
  gradient_end_hex VARCHAR(16) NOT NULL DEFAULT '#0284C7',
  image_key VARCHAR(64) NULL,
  image_url VARCHAR(512) NULL,
  cta_route VARCHAR(120) NULL,
  sort_order INT NOT NULL DEFAULT 0,
  starts_at DATETIME(3) NULL,
  ends_at DATETIME(3) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_daily_fitness (
  user_id VARCHAR(36) NOT NULL,
  activity_date DATE NOT NULL,
  steps INT NOT NULL DEFAULT 0,
  calories INT NOT NULL DEFAULT 0,
  distance_km DECIMAL(8,3) NOT NULL DEFAULT 0.000,
  source ENUM('health_connect', 'google_fit', 'apple_health') NOT NULL DEFAULT 'health_connect',
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, activity_date),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS app_configs (
  config_key VARCHAR(80) PRIMARY KEY,
  config_value JSON NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Venues, Courts, Blocked Intervals & Holidays
CREATE TABLE IF NOT EXISTS venues (
  id VARCHAR(36) PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  address VARCHAR(255) NOT NULL,
  city VARCHAR(80) NOT NULL,
  latitude DECIMAL(10,7) NOT NULL,
  longitude DECIMAL(10,7) NOT NULL,
  rating DECIMAL(3,2) NOT NULL DEFAULT 4.50,
  reviews_count INT NOT NULL DEFAULT 0,
  supported_sports JSON NOT NULL,
  image_urls JSON NOT NULL,
  facilities JSON NOT NULL,
  operating_hours VARCHAR(64) NOT NULL DEFAULT '06:00 AM - 11:00 PM',
  open_minute INT NOT NULL DEFAULT 360,
  close_minute INT NOT NULL DEFAULT 1380,
  rules JSON NOT NULL,
  cancellation_policy TEXT NOT NULL,
  starting_price_paise INT NOT NULL DEFAULT 60000,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  utc_offset_minutes INT NOT NULL DEFAULT 330,
  is_popular TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX idx_venues_city_active (city, is_active),
  INDEX idx_venues_geo (latitude, longitude)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS venue_courts (
  id VARCHAR(36) PRIMARY KEY,
  venue_id VARCHAR(36) NOT NULL,
  name VARCHAR(140) NOT NULL,
  sport_name VARCHAR(80) NOT NULL,
  capacity INT NOT NULL DEFAULT 10,
  surface_type VARCHAR(80) NOT NULL DEFAULT 'Turf',
  hourly_rate_paise INT NOT NULL DEFAULT 60000,
  min_booking_minutes INT NOT NULL DEFAULT 30,
  pricing_periods_json JSON NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  FOREIGN KEY (venue_id) REFERENCES venues(id) ON DELETE CASCADE,
  INDEX idx_courts_venue (venue_id, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS venue_holidays (
  id VARCHAR(36) PRIMARY KEY,
  venue_id VARCHAR(36) NOT NULL,
  holiday_date DATE NOT NULL,
  reason VARCHAR(255) NOT NULL DEFAULT 'Closed for holiday / maintenance',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_venue_holiday (venue_id, holiday_date),
  FOREIGN KEY (venue_id) REFERENCES venues(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS venue_blocked_intervals (
  id VARCHAR(36) PRIMARY KEY,
  venue_id VARCHAR(36) NOT NULL,
  court_id VARCHAR(36) NULL,
  block_date DATE NOT NULL,
  start_time VARCHAR(16) NOT NULL,
  end_time VARCHAR(16) NOT NULL,
  start_minute INT NOT NULL,
  end_minute INT NOT NULL,
  reason VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (venue_id) REFERENCES venues(id) ON DELETE CASCADE,
  FOREIGN KEY (court_id) REFERENCES venue_courts(id) ON DELETE CASCADE,
  INDEX idx_blocks_lookup (venue_id, court_id, block_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Coupons, Bookings, Holds & Processed Webhooks
CREATE TABLE IF NOT EXISTS coupons (
  code VARCHAR(40) PRIMARY KEY,
  title VARCHAR(120) NOT NULL,
  description VARCHAR(255) NOT NULL,
  discount_type ENUM('FIXED_PAISE', 'PERCENTAGE') NOT NULL,
  discount_value INT NOT NULL,
  min_booking_paise INT NOT NULL DEFAULT 0,
  max_discount_paise INT NOT NULL DEFAULT 0,
  max_uses_per_user INT NOT NULL DEFAULT 1,
  max_total_uses INT NULL,
  current_total_uses INT NOT NULL DEFAULT 0,
  applicable_venue_ids JSON NULL,
  applicable_sports JSON NULL,
  starts_at DATETIME(3) NULL,
  expires_at DATETIME(3) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bookings (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  venue_id VARCHAR(36) NOT NULL,
  court_id VARCHAR(36) NOT NULL,
  slot_id VARCHAR(80) NOT NULL,
  sport_id VARCHAR(64) NOT NULL,
  sport_name VARCHAR(80) NOT NULL,
  venue_name VARCHAR(160) NOT NULL,
  venue_address VARCHAR(255) NOT NULL,
  venue_image_url VARCHAR(512) NULL,
  venue_latitude DECIMAL(10,7) NULL,
  venue_longitude DECIMAL(10,7) NULL,
  court_name VARCHAR(140) NOT NULL,
  booking_date DATE NOT NULL,
  start_time VARCHAR(16) NOT NULL,
  end_time VARCHAR(16) NOT NULL,
  start_timestamp_ms BIGINT NOT NULL,
  end_timestamp_ms BIGINT NOT NULL,
  duration_minutes INT NOT NULL,
  amount_paise INT NOT NULL,
  discount_paise INT NOT NULL DEFAULT 0,
  fee_paise INT NOT NULL DEFAULT 0,
  final_amount_paise INT NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  booking_status ENUM(
    'PENDING', 'HELD', 'CONFIRMED', 'COMPLETED',
    'CANCELLED', 'REFUND_PENDING', 'REFUNDED',
    'CONFLICT_REFUND_PENDING', 'PAYMENT_FAILED'
  ) NOT NULL DEFAULT 'HELD',
  payment_status VARCHAR(32) NOT NULL DEFAULT 'CREATED',
  razorpay_order_id VARCHAR(80) NULL UNIQUE,
  razorpay_payment_id VARCHAR(80) NULL UNIQUE,
  applied_coupon_code VARCHAR(40) NULL,
  hold_expires_at_ms BIGINT NULL,
  cancellation_policy_snapshot TEXT NOT NULL,
  refund_amount_paise INT NOT NULL DEFAULT 0,
  refund_status VARCHAR(40) NULL,
  created_game_id VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (venue_id) REFERENCES venues(id),
  FOREIGN KEY (court_id) REFERENCES venue_courts(id),
  INDEX idx_bookings_user (user_id, created_at DESC),
  INDEX idx_bookings_slot_active (court_id, booking_date, booking_status, start_timestamp_ms, end_timestamp_ms),
  INDEX idx_bookings_hold_expiry (booking_status, hold_expires_at_ms)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS coupon_redemptions (
  id VARCHAR(36) PRIMARY KEY,
  coupon_code VARCHAR(40) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  booking_id VARCHAR(36) NOT NULL,
  discount_paise INT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_redemption_booking (booking_id),
  FOREIGN KEY (coupon_code) REFERENCES coupons(code),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE,
  INDEX idx_redemption_user_coupon (user_id, coupon_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS processed_webhooks (
  event_id VARCHAR(120) PRIMARY KEY,
  event_type VARCHAR(80) NOT NULL,
  booking_id VARCHAR(36) NULL,
  payload_summary JSON NULL,
  processed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Activities, Participants, Requests, Waitlist & Schedule Locks
CREATE TABLE IF NOT EXISTS activities (
  id VARCHAR(36) PRIMARY KEY,
  host_id VARCHAR(36) NOT NULL,
  title VARCHAR(160) NOT NULL,
  subtitle VARCHAR(255) NOT NULL DEFAULT '',
  sport_category VARCHAR(48) NOT NULL DEFAULT 'boxCricket',
  skill_level ENUM('Beginner', 'Intermediate', 'All Levels', 'Advanced') NOT NULL DEFAULT 'All Levels',
  joined_players INT NOT NULL DEFAULT 1,
  total_players INT NOT NULL DEFAULT 8,
  price_per_person INT NOT NULL DEFAULT 0,
  note TEXT NULL,
  equipment VARCHAR(255) NOT NULL DEFAULT 'None',
  venue_id VARCHAR(36) NULL,
  venue_name VARCHAR(160) NULL,
  venue_location VARCHAR(255) NULL,
  venue_confirmed TINYINT(1) NOT NULL DEFAULT 1,
  city VARCHAR(80) NOT NULL DEFAULT 'Bhavnagar',
  latitude DECIMAL(10,7) NULL,
  longitude DECIMAL(10,7) NULL,
  start_timestamp_ms BIGINT NOT NULL,
  end_timestamp_ms BIGINT NOT NULL,
  duration_minutes INT NOT NULL DEFAULT 60,
  status ENUM('scheduled', 'live', 'completed', 'cancelled', 'expired') NOT NULL DEFAULT 'scheduled',
  is_invite_only TINYINT(1) NOT NULL DEFAULT 1,
  allow_waitlist TINYINT(1) NOT NULL DEFAULT 0,
  is_private TINYINT(1) NOT NULL DEFAULT 0,
  linked_booking_id VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  FOREIGN KEY (host_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_activities_explore (status, start_timestamp_ms, city),
  INDEX idx_activities_host (host_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS activity_participants (
  activity_id VARCHAR(36) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  role ENUM('HOST', 'CO_HOST', 'MEMBER') NOT NULL DEFAULT 'MEMBER',
  skill_label VARCHAR(40) NOT NULL DEFAULT 'Intermediate',
  is_host TINYINT(1) NOT NULL DEFAULT 0,
  joined_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (activity_id, user_id),
  FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_part_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS activity_requests (
  activity_id VARCHAR(36) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  status ENUM('pending', 'accepted', 'rejected', 'withdrawn', 'cancelled') NOT NULL DEFAULT 'pending',
  via_share_link TINYINT(1) NOT NULL DEFAULT 0,
  requested_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (activity_id, user_id),
  FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_req_user_status (user_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS activity_waitlist (
  activity_id VARCHAR(36) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  position_order INT NOT NULL DEFAULT 1,
  joined_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (activity_id, user_id),
  FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_schedule_commitments (
  user_id VARCHAR(36) NOT NULL,
  activity_id VARCHAR(36) NOT NULL,
  commitment_kind ENUM('hosted', 'co_hosted', 'joined', 'pending_request') NOT NULL,
  start_timestamp_ms BIGINT NOT NULL,
  end_timestamp_ms BIGINT NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, activity_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE,
  INDEX idx_schedule_overlap (user_id, start_timestamp_ms, end_timestamp_ms)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Communities, Real-Time Chat, Media, Polls & Location Messages
CREATE TABLE IF NOT EXISTS communities (
  id VARCHAR(64) PRIMARY KEY,
  title VARCHAR(140) NOT NULL,
  description TEXT NOT NULL,
  sport_category VARCHAR(64) NULL,
  city VARCHAR(80) NOT NULL DEFAULT 'Bhavnagar',
  avatar_initials VARCHAR(8) NOT NULL,
  icon_key VARCHAR(64) NOT NULL DEFAULT 'groups',
  icon_color_hex VARCHAR(16) NOT NULL DEFAULT '#063E9E',
  icon_bg_hex VARCHAR(16) NOT NULL DEFAULT '#EFF6FF',
  is_discoverable TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS community_members (
  community_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  joined_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (community_id, user_id),
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_comm_members_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_rooms (
  id VARCHAR(64) PRIMARY KEY,
  room_type ENUM('activity_group', 'community') NOT NULL,
  activity_id VARCHAR(36) NULL UNIQUE,
  community_id VARCHAR(64) NULL UNIQUE,
  title VARCHAR(180) NOT NULL,
  last_message_text VARCHAR(500) NULL,
  last_message_at DATETIME(3) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE,
  FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
  INDEX idx_rooms_active (room_type, is_active, last_message_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_room_members (
  room_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  joined_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (room_id, user_id),
  FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_room_members_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS media_assets (
  id VARCHAR(36) PRIMARY KEY,
  uploader_id VARCHAR(36) NOT NULL,
  purpose ENUM('profile_photo', 'chat_image', 'chat_video', 'venue_image', 'banner_image') NOT NULL,
  storage_provider ENUM('local_disk', 's3', 'r2') NOT NULL DEFAULT 'local_disk',
  storage_key VARCHAR(512) NOT NULL,
  public_url VARCHAR(512) NOT NULL,
  mime_type VARCHAR(120) NOT NULL,
  size_bytes BIGINT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (uploader_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_messages (
  id VARCHAR(36) PRIMARY KEY,
  room_id VARCHAR(64) NOT NULL,
  sender_id VARCHAR(36) NULL,
  sender_name_snapshot VARCHAR(120) NOT NULL,
  sender_photo_snapshot VARCHAR(512) NULL,
  msg_type ENUM('text', 'image', 'video', 'location', 'poll', 'system') NOT NULL DEFAULT 'text',
  event_type VARCHAR(40) NULL,
  target_user_id VARCHAR(36) NULL,
  text_content TEXT NOT NULL,
  media_asset_id VARCHAR(36) NULL,
  media_url VARCHAR(512) NULL,
  media_mime_type VARCHAR(120) NULL,
  media_name VARCHAR(255) NULL,
  location_lat DECIMAL(10,7) NULL,
  location_lng DECIMAL(10,7) NULL,
  location_name VARCHAR(160) NULL,
  location_address VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE,
  FOREIGN KEY (media_asset_id) REFERENCES media_assets(id) ON DELETE SET NULL,
  INDEX idx_chat_messages_room_time (room_id, created_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_message_receipts (
  message_id VARCHAR(36) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  delivered_at DATETIME(3) NULL,
  read_at DATETIME(3) NULL,
  PRIMARY KEY (message_id, user_id),
  FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_receipts_user_read (user_id, read_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_polls (
  message_id VARCHAR(36) PRIMARY KEY,
  question VARCHAR(300) NOT NULL,
  allow_multiple TINYINT(1) NOT NULL DEFAULT 0,
  FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_poll_options (
  id VARCHAR(40) NOT NULL,
  poll_message_id VARCHAR(36) NOT NULL,
  option_text VARCHAR(200) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  PRIMARY KEY (poll_message_id, id),
  FOREIGN KEY (poll_message_id) REFERENCES chat_polls(message_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_poll_votes (
  poll_message_id VARCHAR(36) NOT NULL,
  option_id VARCHAR(40) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  voted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (poll_message_id, option_id, user_id),
  FOREIGN KEY (poll_message_id, option_id) REFERENCES chat_poll_options(poll_message_id, id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Notifications, FCM Tokens & Share Attribution
CREATE TABLE IF NOT EXISTS notifications (
  id VARCHAR(80) PRIMARY KEY,
  recipient_id VARCHAR(36) NOT NULL,
  type VARCHAR(48) NOT NULL,
  title VARCHAR(200) NOT NULL,
  body VARCHAR(500) NOT NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  related_activity_id VARCHAR(36) NULL,
  related_community_id VARCHAR(64) NULL,
  related_user_id VARCHAR(36) NULL,
  related_chat_room_id VARCHAR(64) NULL,
  chat_room_title VARCHAR(180) NULL,
  is_activity_group TINYINT(1) NOT NULL DEFAULT 0,
  action_type VARCHAR(64) NULL,
  sender_id VARCHAR(36) NULL,
  sender_name VARCHAR(120) NULL,
  sender_photo_url VARCHAR(512) NULL,
  request_status ENUM('PENDING', 'APPROVED', 'DECLINED') NULL,
  event_key VARCHAR(120) NULL,
  message_count INT NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE KEY uq_notif_recipient_event (recipient_id, event_key),
  INDEX idx_notif_feed (recipient_id, is_read, updated_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_fcm_tokens (
  user_id VARCHAR(36) NOT NULL,
  fcm_token VARCHAR(255) NOT NULL,
  platform ENUM('android', 'ios', 'web') NOT NULL DEFAULT 'android',
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, fcm_token),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_chat_read_state (
  user_id VARCHAR(36) NOT NULL,
  room_id VARCHAR(64) NOT NULL,
  last_read_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, room_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS activity_share_metrics (
  activity_id VARCHAR(36) PRIMARY KEY,
  link_opened_count INT NOT NULL DEFAULT 0,
  join_initiated_count INT NOT NULL DEFAULT 0,
  join_succeeded_count INT NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS activity_share_events (
  id VARCHAR(36) PRIMARY KEY,
  activity_id VARCHAR(36) NOT NULL,
  event_type ENUM('link_opened', 'login_completed', 'join_initiated', 'join_succeeded') NOT NULL,
  user_id VARCHAR(36) NULL,
  visitor_hash CHAR(24) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE,
  UNIQUE KEY uq_share_dedup (activity_id, event_type, visitor_hash),
  INDEX idx_share_events_act (activity_id, event_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
