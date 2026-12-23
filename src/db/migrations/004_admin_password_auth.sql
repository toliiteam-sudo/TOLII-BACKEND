-- TOLII Backend - Admin Email/Password Authentication Schema Migration

ALTER TABLE users
  ADD COLUMN password_hash VARCHAR(255) NULL AFTER is_phone_verified,
  MODIFY COLUMN auth_provider ENUM('email_otp', 'google', 'static_email', 'whatsapp_otp', 'password') NOT NULL DEFAULT 'email_otp';
