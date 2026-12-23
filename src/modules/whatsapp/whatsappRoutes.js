const crypto = require('crypto');
const express = require('express');
const { z } = require('zod');
const { env } = require('../../config/env');
const { optionalJwt } = require('../../middleware/auth');
const { authLimiter } = require('../../middleware/rateLimiter');
const { validate } = require('../../middleware/validate');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const whatsappService = require('./whatsappService');

const router = express.Router();

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function timingSafeEquals(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const requireWhatsAppAdmin = [
  authLimiter,
  optionalJwt,
  (req, _res, next) => {
    if (req.user && req.user.role === 'admin') {
      return next();
    }
    const providedKey = req.query.key || req.headers['x-whatsapp-key'] || '';
    if (env.WHATSAPP_ADMIN_KEY && timingSafeEquals(providedKey, env.WHATSAPP_ADMIN_KEY)) {
      return next();
    }
    return next(
      new AppError(
        401,
        'UNAUTHORIZED',
        'Admin JWT or valid WHATSAPP_ADMIN_KEY (?key=...) is required'
      )
    );
  },
];

router.get(
  '/status',
  requireWhatsAppAdmin,
  asyncHandler(async (_req, res) => {
    res.json({ success: true, ...whatsappService.getStatus() });
  })
);

router.get(
  '/qr',
  requireWhatsAppAdmin,
  asyncHandler(async (req, res) => {
    if (env.WHATSAPP_ENABLED && !whatsappService.getStatus().isConnected) {
      await whatsappService.initWhatsApp();
    }

    const st = whatsappService.getStatus();
    const qrDataUrl = whatsappService.getQrDataUrl();
    const keyParam = req.query.key
      ? `?key=${encodeURIComponent(String(req.query.key)).replace(/'/g, '%27')}`
      : '';

    const safeConnectedPhone = escapeHtml(st.connectedPhone || st.senderNumber);
    const safeSenderNumber = escapeHtml(st.senderNumber);
    const safeStatus = escapeHtml(st.status);
    const safeLastError = st.lastError ? escapeHtml(st.lastError) : '';
    const safeQrDataUrl = qrDataUrl && qrDataUrl.startsWith('data:image/') ? escapeHtml(qrDataUrl) : '';

    let bodyHtml;
    if (!st.enabled) {
      bodyHtml = `<h2>WhatsApp is Disabled</h2><p>Set <code>WHATSAPP_ENABLED=true</code> in Hostinger Environment Variables and redeploy.</p>`;
    } else if (st.isConnected) {
      bodyHtml = `
        <div style="color:#15803d;font-weight:700;font-size:18px;margin-bottom:8px;">Connected & Ready!</div>
        <p>Linked Number: <strong>+${safeConnectedPhone}</strong></p>
        <p>WhatsApp OTPs will now be sent automatically from this number.</p>
      `;
    } else if (safeQrDataUrl) {
      bodyHtml = `
        <h2>Link WhatsApp (+${safeSenderNumber})</h2>
        <p>Open WhatsApp on <strong>${safeSenderNumber}</strong> → <strong>Linked Devices</strong> → <strong>Link a Device</strong> → Scan below:</p>
        <img src="${safeQrDataUrl}" alt="WhatsApp QR Code" style="width:280px;height:280px;border:1px solid #cbd5e1;border-radius:12px;margin:12px 0;" />
        <p style="font-size:12px;color:#64748b;">Auto-refreshing every 5 seconds...</p>
        <div style="margin-top:14px;padding-top:14px;border-top:1px solid #e2e8f0;">
          <button onclick="getCode()" style="background:#063E9E;color:#fff;border:none;padding:10px 16px;border-radius:8px;font-weight:600;cursor:pointer;">Or Get 8-Digit Pairing Code</button>
          <div id="pairBox" style="margin-top:10px;font-size:20px;font-weight:700;letter-spacing:3px;color:#063E9E;"></div>
        </div>
        <script>
          let timer = setTimeout(() => location.reload(), 5000);
          async function getCode() {
            clearTimeout(timer);
            const box = document.getElementById('pairBox');
            box.textContent = 'Generating...';
            const r = await fetch('/api/whatsapp/pairing-code${keyParam}', { method: 'POST', headers: {'Content-Type':'application/json'}, body: '{}' });
            const d = await r.json();
            box.textContent = d.code || d.message || 'Error';
          }
        </script>
      `;
    } else {
      bodyHtml = `
        <h2>Initializing WhatsApp...</h2>
        <p>Status: <strong>${safeStatus}</strong>${safeLastError ? ` (${safeLastError})` : ''}</p>
        <p style="font-size:12px;color:#64748b;">Auto-refreshing every 3 seconds...</p>
        <script>setTimeout(() => location.reload(), 3000);</script>
      `;
    }

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>TOLII WhatsApp Link</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 24px; display: flex; justify-content: center; align-items: center; min-height: 100vh; }
    .card { background: #fff; border-radius: 16px; padding: 28px; max-width: 420px; width: 100%; text-align: center; box-shadow: 0 10px 30px rgba(15,23,42,0.08); }
  </style>
</head>
<body>
  <div class="card">
    ${bodyHtml}
    <p style="margin-top:16px;font-size:12px;color:#94a3b8;">TOLII WhatsApp OTP Gateway (${keyParam ? 'Key Auth' : 'Admin Auth'})</p>
  </div>
</body>
</html>`;

    res.type('html').send(html);
  })
);

router.post(
  '/pairing-code',
  requireWhatsAppAdmin,
  validate({
    body: z.object({
      phone: z.string().min(10).max(20).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await whatsappService.requestPairingCode(req.body.phone);
    res.json({ success: true, ...result });
  })
);

router.post(
  '/test-send',
  requireWhatsAppAdmin,
  validate({
    body: z.object({
      phone: z.string().min(10).max(20),
      message: z.string().min(1).max(1000).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const text =
      req.body.message ||
      'TOLII WhatsApp OTP Gateway test message. Your connection is working!';
    const result = await whatsappService.sendWhatsAppText(req.body.phone, text);
    res.json({ success: true, ...result });
  })
);

router.post(
  '/logout',
  requireWhatsAppAdmin,
  asyncHandler(async (_req, res) => {
    const result = await whatsappService.logoutWhatsApp();
    res.json(result);
  })
);

module.exports = router;
