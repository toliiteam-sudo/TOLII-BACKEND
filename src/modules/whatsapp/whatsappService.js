const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const pino = require('pino');
const QRCode = require('qrcode');
const { env } = require('../../config/env');
const { AppError } = require('../../middleware/errorHandler');
const { normalizeWhatsAppPhone } = require('./phoneUtils');
const {
  useMySQLAuthState,
  clearMySQLAuthState,
  hasSavedAuthState,
} = require('./mysqlAuthState');

let sock = null;
let status = env.WHATSAPP_ENABLED ? 'initializing' : 'disabled';
let currentQrDataUrl = null;
let connectedPhone = null;
let lastError = null;
let lastDisconnectCode = null;
let lastDisconnectReason = null;
let lastDisconnectAt = null;
let lastConnectedAt = null;
let initPromise = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let mockSender = null;
let lockConn = null;
const connectionWaiters = new Set();

function setMockWhatsAppSender(fn) {
  mockSender = fn;
}

// Test helper to inspect or simulate connection transitions cleanly
function _setTestState(patch = {}) {
  if (patch.status !== undefined) status = patch.status;
  if (patch.sock !== undefined) sock = patch.sock;
  if (patch.connectedPhone !== undefined) connectedPhone = patch.connectedPhone;
  if (patch.initPromise !== undefined) initPromise = patch.initPromise;
  notifyWaiters();
}

function getSessionId() {
  return String(env.WHATSAPP_SENDER_NUMBER || 'default').replace(/\D/g, '') || 'default';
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
    authStorage: 'mysql',
    reconnectAttempts: reconnectAttempt,
    lastConnectedAt,
    lastDisconnectCode,
    lastDisconnectReason,
    lastDisconnectAt,
    lastError,
  };
}

function getQrDataUrl() {
  return currentQrDataUrl;
}

function notifyWaiters() {
  for (const resolver of Array.from(connectionWaiters)) {
    resolver();
  }
}

async function loadBaileys() {
  const mod = await import('@whiskeysockets/baileys');
  const makeWASocket = mod.makeWASocket || mod.default;
  const { DisconnectReason, fetchLatestBaileysVersion, BufferJSON, initAuthCreds, proto } = mod;
  return {
    makeWASocket,
    DisconnectReason,
    fetchLatestBaileysVersion,
    BufferJSON,
    initAuthCreds,
    proto,
  };
}

async function acquireWorkerLock() {
  if (lockConn) {
    try {
      await lockConn.ping();
      return true;
    } catch (_) {
      try {
        await lockConn.end();
      } catch (_) {}
      lockConn = null;
    }
  }

  const lockName = `tolii_wa_${getSessionId()}`;
  const conn = await mysql.createConnection({
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    enableKeepAlive: true,
  });

  try {
    // Wait up to 5s for any dying worker during rolling restart to release the lock
    const [rows] = await conn.query('SELECT GET_LOCK(?, 5) AS acquired', [lockName]);
    if (Number(rows[0]?.acquired || 0) === 1) {
      lockConn = conn;
      return true;
    }
    await conn.end();
    return false;
  } catch (err) {
    try {
      await conn.end();
    } catch (_) {}
    throw err;
  }
}

async function releaseWorkerLock() {
  if (!lockConn) return;
  const lockName = `tolii_wa_${getSessionId()}`;
  const conn = lockConn;
  lockConn = null;
  try {
    await conn.query('SELECT RELEASE_LOCK(?)', [lockName]);
  } catch (_) {}
  try {
    await conn.end();
  } catch (_) {}
}

function teardownOldSocket() {
  if (!sock) return;
  const old = sock;
  sock = null;
  try {
    if (old.ev && typeof old.ev.removeAllListeners === 'function') {
      old.ev.removeAllListeners('connection.update');
      old.ev.removeAllListeners('creds.update');
    }
    if (typeof old.end === 'function') {
      old.end(undefined);
    }
  } catch (_) {
    // Ignore socket cleanup errors
  }
}

function scheduleReconnect(delayOverrideMs = null) {
  if (reconnectTimer || !env.WHATSAPP_ENABLED) return;
  const delayMs =
    delayOverrideMs !== null
      ? delayOverrideMs
      : Math.min(30000, 2000 * Math.pow(2, Math.min(reconnectAttempt, 4)));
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
  if (status === 'connected' && sock) {
    return sock;
  }
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      if (status !== 'reconnecting') {
        status = 'initializing';
      }
      lastError = null;

      const gotLock = await acquireWorkerLock();
      if (!gotLock) {
        status = 'reconnecting';
        lastError = 'Waiting for active WhatsApp worker lock';
        initPromise = null;
        scheduleReconnect(5000);
        return null;
      }

      const {
        makeWASocket,
        DisconnectReason,
        fetchLatestBaileysVersion,
        BufferJSON,
        initAuthCreds,
        proto,
      } = await loadBaileys();

      const { state, saveCreds } = await useMySQLAuthState(getSessionId(), {
        BufferJSON,
        initAuthCreds,
        proto,
        legacySessionDir: getSessionDir(),
      });

      let version;
      try {
        const latest = await fetchLatestBaileysVersion();
        version = latest.version;
      } catch (_) {
        version = undefined;
      }

      teardownOldSocket();

      const newSock = makeWASocket({
        ...(version ? { version } : {}),
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: ['TOLII Server', 'Chrome', '120.0.0'],
        keepAliveIntervalMs: 25000,
        connectTimeoutMs: 30000,
        markOnlineOnConnect: false,
        syncFullHistory: false,
      });

      sock = newSock;

      newSock.ev.on('creds.update', async () => {
        try {
          await saveCreds();
        } catch (err) {
          console.error('WhatsApp saveCreds error:', err.message);
        }
      });

      newSock.ev.on('connection.update', async (update) => {
        if (sock !== newSock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          currentQrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          status = 'qr_ready';
          notifyWaiters();
        }

        if (connection === 'open') {
          status = 'connected';
          currentQrDataUrl = null;
          lastError = null;
          lastDisconnectCode = null;
          lastDisconnectReason = null;
          lastConnectedAt = new Date().toISOString();
          reconnectAttempt = 0;
          const rawId = newSock?.user?.id || '';
          connectedPhone = rawId ? rawId.split(':')[0].split('@')[0] : env.WHATSAPP_SENDER_NUMBER;
          console.log(`WhatsApp Baileys connected as +${connectedPhone}`);
          notifyWaiters();
        }

        if (connection === 'close') {
          connectedPhone = null;
          const statusCode = lastDisconnect?.error?.output?.statusCode ?? null;
          const errMessage = lastDisconnect?.error?.message || `Disconnected (${statusCode || 'unknown'})`;
          lastDisconnectCode = statusCode;
          lastDisconnectReason = errMessage;
          lastDisconnectAt = new Date().toISOString();
          lastError = errMessage;

          const isLoggedOut = statusCode === DisconnectReason.loggedOut;
          const isRestartRequired =
            statusCode === DisconnectReason.restartRequired || statusCode === 515;
          const isConflictReplaced =
            statusCode === DisconnectReason.connectionReplaced || statusCode === 440;

          if (isLoggedOut) {
            status = 'logged_out';
            currentQrDataUrl = null;
            teardownOldSocket();
            initPromise = null;
            notifyWaiters();
            await clearMySQLAuthState(getSessionId()).catch(() => {});
            try {
              fs.rmSync(getSessionDir(), { recursive: true, force: true });
            } catch (_) {}
            scheduleReconnect(1000);
          } else if (isRestartRequired) {
            // 515 Restart Required: reconnect immediately instead of exponential backoff
            status = 'reconnecting';
            teardownOldSocket();
            initPromise = null;
            scheduleReconnect(250);
          } else if (isConflictReplaced) {
            status = 'reconnecting';
            teardownOldSocket();
            initPromise = null;
            await releaseWorkerLock();
            scheduleReconnect(15000);
          } else {
            status = 'reconnecting';
            teardownOldSocket();
            initPromise = null;
            scheduleReconnect();
          }
        }
      });

      return newSock;
    } catch (err) {
      lastError = err.message;
      status = 'reconnecting';
      initPromise = null;
      scheduleReconnect();
      return null;
    }
  })();

  return initPromise;
}

async function waitUntilConnected(timeoutMs = 10000) {
  if (status === 'connected' && sock) return true;
  if (status === 'qr_ready' || status === 'logged_out' || status === 'disabled') return false;

  if (!initPromise && env.WHATSAPP_ENABLED) {
    initWhatsApp().catch(() => {});
  }

  return new Promise((resolve) => {
    let settled = false;
    let timer;

    const checkAndResolve = () => {
      if (settled) return;
      if (status === 'connected' && sock) {
        settled = true;
        clearTimeout(timer);
        connectionWaiters.delete(checkAndResolve);
        resolve(true);
      } else if (status === 'qr_ready' || status === 'logged_out' || status === 'disabled') {
        settled = true;
        clearTimeout(timer);
        connectionWaiters.delete(checkAndResolve);
        resolve(false);
      }
    };

    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      connectionWaiters.delete(checkAndResolve);
      resolve(status === 'connected' && Boolean(sock));
    }, timeoutMs);

    connectionWaiters.add(checkAndResolve);
    checkAndResolve();
  });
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

  if (status === 'disabled' && env.NODE_ENV !== 'production' && !env.WHATSAPP_ENABLED) {
    console.info(`[DEV WHATSAPP] To +${digits}: ${text}`);
    return { provider: 'console_dev', recipient: digits, messageId: `dev_${Date.now()}` };
  }

  if (status === 'qr_ready' || status === 'logged_out') {
    throw new AppError(
      503,
      'WHATSAPP_NOT_CONNECTED',
      'WhatsApp sender is not linked yet. Please scan the QR code first.'
    );
  }

  if (status !== 'connected' || !sock) {
    // Check if idle with saved creds or currently initializing/reconnecting
    const hasCreds = await hasSavedAuthState(getSessionId(), getSessionDir()).catch(() => false);
    if (!hasCreds && status !== 'initializing' && status !== 'reconnecting') {
      throw new AppError(
        503,
        'WHATSAPP_NOT_CONNECTED',
        'WhatsApp sender is not linked yet. Please scan the QR code first.'
      );
    }

    const ready = await waitUntilConnected(10000);
    if (!ready) {
      if (status === 'qr_ready' || status === 'logged_out') {
        throw new AppError(
          503,
          'WHATSAPP_NOT_CONNECTED',
          'WhatsApp sender is not linked yet. Please scan the QR code first.'
        );
      }
      throw new AppError(
        503,
        'WHATSAPP_RECONNECTING',
        'WhatsApp service is reconnecting, please retry in a few seconds'
      );
    }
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
    } catch (_) {}
  }
  teardownOldSocket();
  initPromise = null;
  currentQrDataUrl = null;
  connectedPhone = null;
  status = env.WHATSAPP_ENABLED ? 'initializing' : 'disabled';
  notifyWaiters();

  await clearMySQLAuthState(getSessionId()).catch(() => {});
  try {
    fs.rmSync(getSessionDir(), { recursive: true, force: true });
  } catch (_) {}

  if (env.WHATSAPP_ENABLED) {
    initWhatsApp().catch(() => {});
  }
  return { success: true };
}

async function shutdownWhatsApp() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  teardownOldSocket();
  initPromise = null;
  await releaseWorkerLock();
}

module.exports = {
  initWhatsApp,
  waitUntilConnected,
  getStatus,
  getQrDataUrl,
  requestPairingCode,
  sendWhatsAppText,
  logoutWhatsApp,
  shutdownWhatsApp,
  setMockWhatsAppSender,
  _setTestState,
};
