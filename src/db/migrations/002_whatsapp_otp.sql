-- TOLII Backend - WhatsApp OTP Login Schema Migration

ALTER TABLE users
  MODIFY COLUMN email VARCHAR(255) NULL,
  ADD COLUMN is_phone_verified TINYINT(1) NOT NULL DEFAULT 0 AFTER is_email_verified,
  MODIFY COLUMN auth_provider ENUM('email_otp', 'google', 'static_email', 'whatsapp_otp') NOT NULL DEFAULT 'email_otp',
  ADD UNIQUE KEY uq_users_phone_number (phone_number);

CREATE TABLE IF NOT EXISTS phone_otp_sessions (
  phone_hash CHAR(64) PRIMARY KEY,
  phone_number VARCHAR(24) NOT NULL,
  otp_hmac CHAR(64) NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  resend_available_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX idx_phone_otp_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
