const express = require('express');
const { z } = require('zod');
const { validate } = require('../../middleware/validate');
const { verifyJwt } = require('../../middleware/auth');
const { otpLimiter, authLimiter } = require('../../middleware/rateLimiter');
const { asyncHandler } = require('../../middleware/errorHandler');
const authService = require('./authService');

const router = express.Router();

router.post(
  '/admin-login',
  authLimiter,
  validate({
    body: z.object({
      email: z.string().trim().email().max(255),
      password: z.string().min(6).max(128),
      deviceInfo: z.string().max(255).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await authService.loginAdminWithPassword(req.body.email, req.body.password, {
      deviceInfo: req.body.deviceInfo || req.headers['user-agent'],
      ipAddress: req.ip,
    });
    res.json(result);
  })
);

router.post(
  '/request-otp',
  otpLimiter,
  validate({
    body: z.object({
      email: z.string().email().max(255),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await authService.requestEmailOtp(req.body.email);
    res.json(result);
  })
);

router.post(
  '/verify-otp',
  authLimiter,
  validate({
    body: z.object({
      email: z.string().email().max(255),
      otp: z.string().regex(/^\d{6}$/, 'OTP must be a 6-digit code'),
      deviceInfo: z.string().max(255).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await authService.verifyEmailOtp(req.body.email, req.body.otp, {
      deviceInfo: req.body.deviceInfo || req.headers['user-agent'],
      ipAddress: req.ip,
    });
    res.json(result);
  })
);

router.post(
  '/whatsapp/request-otp',
  otpLimiter,
  validate({
    body: z.object({
      phone: z.string().min(10).max(20),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await authService.requestWhatsAppOtp(req.body.phone);
    res.json(result);
  })
);

router.post(
  '/whatsapp/verify-otp',
  authLimiter,
  validate({
    body: z.object({
      phone: z.string().min(10).max(20),
      otp: z.string().regex(/^\d{6}$/, 'OTP must be a 6-digit code'),
      deviceInfo: z.string().max(255).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await authService.verifyWhatsAppOtp(req.body.phone, req.body.otp, {
      deviceInfo: req.body.deviceInfo || req.headers['user-agent'],
      ipAddress: req.ip,
    });
    res.json(result);
  })
);

router.post(
  '/google',
  authLimiter,
  validate({
    body: z.object({
      idToken: z.string().min(10),
      deviceInfo: z.string().max(255).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await authService.loginWithGoogle(req.body.idToken, {
      deviceInfo: req.body.deviceInfo || req.headers['user-agent'],
      ipAddress: req.ip,
    });
    res.json(result);
  })
);

router.post(
  '/static-login',
  authLimiter,
  validate({
    body: z.object({
      email: z.string().email().max(255),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await authService.loginStaticDemo(req.body.email, {
      deviceInfo: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    res.json(result);
  })
);

router.post(
  '/refresh',
  authLimiter,
  validate({
    body: z.object({
      refreshToken: z.string().min(16),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await authService.refreshSession(req.body.refreshToken, {
      deviceInfo: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    res.json(result);
  })
);

router.post(
  '/logout',
  verifyJwt,
  validate({
    body: z.object({
      refreshToken: z.string().optional(),
      fcmToken: z.string().optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await authService.logoutSession(req.user.id, req.body.refreshToken, req.body.fcmToken);
    res.json(result);
  })
);

module.exports = router;
