-- TOLII Standalone Backend - Outings Module & Chat Reply Metadata
-- Migration: 006_outings_and_chat_replies.sql
-- Engine: InnoDB, Charset: utf8mb4, Collation: utf8mb4_unicode_ci

CREATE TABLE IF NOT EXISTS outing_places (
  id VARCHAR(36) PRIMARY KEY,
  slug VARCHAR(160) NULL UNIQUE,
  name VARCHAR(160) NOT NULL,
  category VARCHAR(80) NOT NULL,
  kind ENUM('place', 'activity') NOT NULL DEFAULT 'place',
  short_description VARCHAR(280) NOT NULL DEFAULT '',
  description TEXT NULL,
  city VARCHAR(100) NOT NULL,
  area VARCHAR(120) NOT NULL DEFAULT '',
  address VARCHAR(320) NOT NULL,
  latitude DECIMAL(10,7) NOT NULL,
  longitude DECIMAL(10,7) NOT NULL,
  cover_image_url VARCHAR(512) NOT NULL DEFAULT '',
  gallery_urls JSON NOT NULL,
  things_to_do JSON NOT NULL,
  facilities JSON NOT NULL,
  best_time_to_visit VARCHAR(160) NOT NULL DEFAULT '',
  rating DECIMAL(3,2) NOT NULL DEFAULT 0.00,
  review_count INT NOT NULL DEFAULT 0,
  is_featured TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX idx_outings_city_active (city, is_active),
  INDEX idx_outings_category (category),
  INDEX idx_outings_kind (kind, is_active),
  INDEX idx_outings_geo (latitude, longitude)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS outing_reviews (
  id VARCHAR(36) PRIMARY KEY,
  outing_id VARCHAR(36) NOT NULL,
  user_id VARCHAR(36) NULL,
  user_name VARCHAR(120) NOT NULL DEFAULT 'TOLII Explorer',
  rating TINYINT UNSIGNED NOT NULL,
  comment TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_outing_review_user (outing_id, user_id),
  FOREIGN KEY (outing_id) REFERENCES outing_places(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_outing_reviews_outing_created (outing_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE media_assets
  MODIFY COLUMN purpose ENUM(
    'profile_photo',
    'chat_image',
    'chat_video',
    'venue_image',
    'banner_image',
    'cafe_image',
    'outing_image'
  ) NOT NULL;

ALTER TABLE chat_messages
  ADD COLUMN reply_to_message_id VARCHAR(36) NULL AFTER target_user_id,
  ADD COLUMN reply_to_json JSON NULL AFTER reply_to_message_id,
  ADD INDEX idx_chat_messages_reply (reply_to_message_id);
