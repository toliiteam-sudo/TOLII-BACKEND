-- TOLII Standalone Backend - Cafes Module Schema (MySQL 8.0+)
-- Migration: 005_cafes_module.sql
-- Engine: InnoDB, Charset: utf8mb4, Collation: utf8mb4_unicode_ci

CREATE TABLE IF NOT EXISTS cafes (
  id VARCHAR(36) PRIMARY KEY,
  slug VARCHAR(160) NOT NULL UNIQUE,
  name VARCHAR(160) NOT NULL,
  category VARCHAR(64) NOT NULL DEFAULT 'Coffee',
  short_description VARCHAR(280) NOT NULL DEFAULT '',
  about TEXT NULL,
  city VARCHAR(80) NOT NULL,
  area VARCHAR(120) NOT NULL DEFAULT '',
  address VARCHAR(255) NOT NULL,
  latitude DECIMAL(10,7) NOT NULL,
  longitude DECIMAL(10,7) NOT NULL,
  opening_hours VARCHAR(120) NOT NULL DEFAULT '09:00 AM - 11:00 PM',
  is_open_now TINYINT(1) NOT NULL DEFAULT 1,
  phone VARCHAR(32) NULL,
  email VARCHAR(255) NULL,
  instagram_handle VARCHAR(80) NULL,
  website VARCHAR(512) NULL,
  average_cost_for_two_rupees INT NOT NULL DEFAULT 500,
  facilities JSON NOT NULL,
  tags JSON NOT NULL,
  cover_image_url VARCHAR(512) NULL,
  gallery_urls JSON NOT NULL,
  rating DECIMAL(3,2) NOT NULL DEFAULT 0.00,
  review_count INT NOT NULL DEFAULT 0,
  is_verified TINYINT(1) NOT NULL DEFAULT 0,
  is_featured TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by_user_id VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_cafes_city_active (city, is_active),
  INDEX idx_cafes_category_active (category, is_active),
  INDEX idx_cafes_featured_rating (is_featured, rating),
  INDEX idx_cafes_geo (latitude, longitude)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cafe_staff (
  id VARCHAR(36) PRIMARY KEY,
  cafe_id VARCHAR(36) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  role ENUM('owner', 'manager', 'staff') NOT NULL DEFAULT 'staff',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_cafe_staff (cafe_id, user_id),
  FOREIGN KEY (cafe_id) REFERENCES cafes(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_cafe_staff_user (user_id, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cafe_menu_items (
  id VARCHAR(36) PRIMARY KEY,
  cafe_id VARCHAR(36) NOT NULL,
  name VARCHAR(140) NOT NULL,
  description VARCHAR(500) NOT NULL DEFAULT '',
  category ENUM(
    'coffee',
    'tea',
    'cold_drinks',
    'snacks',
    'pizza_burgers',
    'desserts',
    'meals',
    'special_items'
  ) NOT NULL DEFAULT 'coffee',
  price_paise INT NOT NULL DEFAULT 0,
  discounted_price_paise INT NULL,
  offer_label VARCHAR(80) NULL,
  image_url VARCHAR(512) NULL,
  is_veg TINYINT(1) NOT NULL DEFAULT 1,
  is_available TINYINT(1) NOT NULL DEFAULT 1,
  is_bestseller TINYINT(1) NOT NULL DEFAULT 0,
  display_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  FOREIGN KEY (cafe_id) REFERENCES cafes(id) ON DELETE CASCADE,
  INDEX idx_cafe_menu_cafe_order (cafe_id, category, display_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cafe_offers (
  id VARCHAR(36) PRIMARY KEY,
  cafe_id VARCHAR(36) NOT NULL,
  title VARCHAR(160) NOT NULL,
  description VARCHAR(500) NOT NULL DEFAULT '',
  offer_type ENUM('percent_off', 'flat_off', 'bogo', 'freebie', 'paid_voucher') NOT NULL DEFAULT 'percent_off',
  offer_badge VARCHAR(64) NOT NULL DEFAULT '',
  discount_percent INT NULL,
  discount_flat_paise INT NULL,
  price_paise INT NOT NULL DEFAULT 0,
  min_spend_paise INT NOT NULL DEFAULT 0,
  max_discount_paise INT NOT NULL DEFAULT 0,
  is_free_claim TINYINT(1) NOT NULL DEFAULT 1,
  total_limit INT NULL,
  claimed_count INT NOT NULL DEFAULT 0,
  per_user_limit INT NOT NULL DEFAULT 1,
  starts_at DATETIME(3) NULL,
  expires_at DATETIME(3) NULL,
  terms_and_conditions TEXT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  FOREIGN KEY (cafe_id) REFERENCES cafes(id) ON DELETE CASCADE,
  INDEX idx_cafe_offers_cafe_active (cafe_id, is_active, expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cafe_coupons (
  id VARCHAR(36) PRIMARY KEY,
  cafe_id VARCHAR(36) NOT NULL,
  offer_id VARCHAR(36) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  redemption_code VARCHAR(40) NOT NULL UNIQUE,
  qr_payload VARCHAR(255) NOT NULL,
  status ENUM(
    'PENDING_PAYMENT',
    'ACTIVE',
    'REDEEMED',
    'EXPIRED',
    'CANCELLED',
    'REFUNDED'
  ) NOT NULL DEFAULT 'PENDING_PAYMENT',
  amount_paid_paise INT NOT NULL DEFAULT 0,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  razorpay_order_id VARCHAR(80) NULL UNIQUE,
  razorpay_payment_id VARCHAR(80) NULL UNIQUE,
  cafe_name_snapshot VARCHAR(160) NOT NULL DEFAULT '',
  offer_title_snapshot VARCHAR(160) NOT NULL DEFAULT '',
  offer_badge_snapshot VARCHAR(64) NOT NULL DEFAULT '',
  terms_snapshot TEXT NULL,
  claimed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NULL,
  redeemed_at DATETIME(3) NULL,
  redeemed_by_user_id VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  FOREIGN KEY (cafe_id) REFERENCES cafes(id) ON DELETE RESTRICT,
  FOREIGN KEY (offer_id) REFERENCES cafe_offers(id) ON DELETE RESTRICT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (redeemed_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_cafe_coupons_user_status (user_id, status),
  INDEX idx_cafe_coupons_cafe_status (cafe_id, status),
  INDEX idx_cafe_coupons_offer_user (offer_id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cafe_reviews (
  id VARCHAR(36) PRIMARY KEY,
  cafe_id VARCHAR(36) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  rating TINYINT UNSIGNED NOT NULL,
  comment TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_cafe_review_user (cafe_id, user_id),
  FOREIGN KEY (cafe_id) REFERENCES cafes(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_cafe_reviews_cafe_created (cafe_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Extend media_assets.purpose enum to support admin cafe image uploads
ALTER TABLE media_assets
  MODIFY COLUMN purpose ENUM(
    'profile_photo',
    'chat_image',
    'chat_video',
    'venue_image',
    'banner_image',
    'cafe_image'
  ) NOT NULL;
