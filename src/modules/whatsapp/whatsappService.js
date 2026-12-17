const fs = require('fs');
const path = require('path');
const pino = require('pino');
const QRCode = require('qrcode');
const { env } = require('../../config/env');
const { AppError } = require('../../middleware/errorHandler');
const { normalizeWhatsAppPhone } = require('./phoneUtils');

let sock = null;
let status = env.WHATSAPP_ENABLED ? 'initializing' : 'disabled';
let currentQrDataUrl = null;
let currentQrRaw = null;
let connectedPhone = null;
let lastError = null;
let initPromise = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let mockSender = null;

function setMockWhatsAppSender(fn) {
  mockSender = fn;
}

function getSessionDir() {
  return path.resolve(env.WHATSAPP_SESSION_DIR || './whatsapp_session');
}

function getStatus() {
  return {
    enabled: Boolean(env.WHATSAPP_ENABLED),
    isConnected: status === 'connected',
    status,
    hasQR: Boolean(currentQrDataUrl),
    connectedPhone,
    senderNumber: env.WHATSAPP_SENDER_NUMBER,
    lastError,
  };
}

function getQrDataUrl() {
  return currentQrDataUrl;
}

async function loadBaileys() {
  const mod = await import('@whiskeysockets/baileys');
  const makeWASocket = mod.makeWASocket || mod.default;
  const { DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion } = mod;
  return { makeWASocket, DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion };
}

function scheduleReconnect() {
  if (reconnectTimer || !env.WHATSAPP_ENABLED) return;
  const delayMs = Math.min(60000, 5000 * Math.pow(2, Math.min(reconnectAttempt, 3)));
  reconnectAttempt += 1;
  status = 'reconnecting';
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    initPromise = null;
    initWhatsApp().catch((err) => {
      lastError = err.message;
    });
  }, delayMs);
  if (typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
}

async function initWhatsApp() {
  if (!env.WHATSAPP_ENABLED) {
    status = 'disabled';
    return null;
  }
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      status = 'initializing';
      lastError = null;
      const sessionDir = getSessionDir();
      fs.mkdirSync(sessionDir, { recursive: true });

      const { makeWASocket, DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion } =
        await loadBaileys();

      const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
      let version;
      try {
        const latest = await fetchLatestBaileysVersion();
        version = latest.version;
      } catch (_) {
        version = undefined;
      }

      sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: ['TOLII Server', 'Chrome', '120.0.0'],
        syncFullHistory: false,
      });

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          currentQrRaw = qr;
          currentQrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          status = 'qr_ready';
        }

        if (connection === 'open') {
          status = 'connected';
          currentQrRaw = null;
          currentQrDataUrl = null;
          lastError = null;
          reconnectAttempt = 0;
          const rawId = sock?.user?.id || '';
          connectedPhone = rawId ? rawId.split(':')[0].split('@')[0] : env.WHATSAPP_SENDER_NUMBER;
          console.log(`WhatsApp Baileys connected as +${connectedPhone}`);
        }

        if (connection === 'close') {
          connectedPhone = null;
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const isLoggedOut = statusCode === DisconnectReason.loggedOut;
          lastError = lastDisconnect?.error?.message || `Disconnected (${statusCode || 'unknown'})`;

          if (isLoggedOut) {
            status = 'logged_out';
            currentQrDataUrl = null;
            currentQrRaw = null;
            sock = null;
            initPromise = null;
            try {
              fs.rmSync(sessionDir, { recursive: true, force: true });
            } catch (_) {
              // Ignore cleanup failure
            }
            // Regenerate fresh QR after logout
            scheduleReconnect();
          } else {
            scheduleReconnect();
          }
        }
      });

      return sock;
    } catch (err) {
      lastError = err.message;
      status = 'error';
      initPromise = null;
      scheduleReconnect();
      return null;
    }
  })();

  return initPromise;
}

async function requestPairingCode(phoneInput = env.WHATSAPP_SENDER_NUMBER) {
  if (!env.WHATSAPP_ENABLED) {
    throw new AppError(400, 'WHATSAPP_DISABLED', 'WHATSAPP_ENABLED is not true');
  }
  if (status === 'connected') {
    throw new AppError(400, 'ALREADY_CONNECTED', 'WhatsApp is already connected');
  }
  const activeSock = await initWhatsApp();
  if (!activeSock || typeof activeSock.requestPairingCode !== 'function') {
    throw new AppError(503, 'WHATSAPP_NOT_READY', 'WhatsApp socket is not ready for pairing yet');
  }
  const { digits } = normalizeWhatsAppPhone(phoneInput);
  const code = await activeSock.requestPairingCode(digits);
  return { code, phone: digits };
}

async function sendWhatsAppText(phoneInput, text) {
  const { digits, jid } = normalizeWhatsAppPhone(phoneInput);

  if (mockSender) {
    await mockSender(digits, text);
    return { provider: 'mock', recipient: digits, messageId: `mock_${Date.now()}` };
  }

  if (status !== 'connected' || !sock) {
    if (env.NODE_ENV !== 'production' && !env.WHATSAPP_ENABLED) {
      console.info(`[DEV WHATSAPP] To +${digits}: ${text}`);
      return { provider: 'console_dev', recipient: digits, messageId: `dev_${Date.now()}` };
    }
    throw new AppError(
      503,
      'WHATSAPP_NOT_CONNECTED',
      'WhatsApp sender is not linked yet. Please scan the QR code first.'
    );
  }

  if (typeof sock.onWhatsApp === 'function') {
    try {
      const [check] = await sock.onWhatsApp(jid);
      if (check && check.exists === false) {
        throw new AppError(
          400,
          'WHATSAPP_NOT_REGISTERED',
          'This phone number is not registered on WhatsApp'
        );
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      // Ignore transient onWhatsApp check errors and proceed to sendMessage
    }
  }

  const res = await sock.sendMessage(jid, { text });
  return {
    provider: 'baileys',
    recipient: digits,
    messageId: res?.key?.id || null,
  };
}

async function logoutWhatsApp() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (sock) {
    try {
      await sock.logout();
    } catch (_) {
      // Ignore if already closed
    }
  }
  sock = null;
  initPromise = null;
  currentQrDataUrl = null;
  currentQrRaw = null;
  connectedPhone = null;
  status = env.WHATSAPP_ENABLED ? 'initializing' : 'disabled';
  try {
    fs.rmSync(getSessionDir(), { recursive: true, force: true });
  } catch (_) {
    // Ignore
  }
  if (env.WHATSAPP_ENABLED) {
    initWhatsApp().catch(() => {});
  }
  return { success: true };
}

module.exports = {
  initWhatsApp,
  getStatus,
  getQrDataUrl,
  requestPairingCode,
  sendWhatsAppText,
  logoutWhatsApp,
  setMockWhatsAppSender,
};
