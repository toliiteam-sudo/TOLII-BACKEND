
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
let cachedWaVersion = null;
let initPromise = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let mockSender = null;
let lockConn = null;
let lifecycleGen = 0;
const recentEvents = [];
const connectionWaiters = new Set();

function recordEvent(event, detail = null) {
  recentEvents.unshift({ at: new Date().toISOString(), event, detail });
  if (recentEvents.length > 10) recentEvents.length = 10;
}

function setMockWhatsAppSender(fn) {
  mockSender = fn;
}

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
    recentEvents,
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

async function getFastBaileysVersion(fetchLatestBaileysVersion) {
  if (cachedWaVersion) return cachedWaVersion;
  try {
    const latest = await Promise.race([
      fetchLatestBaileysVersion(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('version_timeout')), 1200)),
    ]);
    if (latest && latest.version) {
      cachedWaVersion = latest.version;
      return cachedWaVersion;
    }
  } catch (_) {
    // Use Baileys built-in default version immediately without blocking startup
  }
  return undefined;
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
    connectTimeout: 3000,
    enableKeepAlive: true,
  });

  try {
    const [rows] = await conn.query('SELECT GET_LOCK(?, 2) AS acquired', [lockName]);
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
      : Math.min(30000, 1500 * Math.pow(2, Math.min(reconnectAttempt, 4)));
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

  const initGen = lifecycleGen;
  initPromise = (async () => {
    try {
      if (status !== 'reconnecting') {
        status = 'initializing';
      }
      lastError = null;
      recordEvent('init_start', status);

      const gotLock = await acquireWorkerLock();
      if (initGen !== lifecycleGen) {
        await releaseWorkerLock();
        return null;
      }
      if (!gotLock) {
        status = 'reconnecting';
        lastError = 'Waiting for active WhatsApp worker lock';
        recordEvent('lock_busy');
        initPromise = null;
        scheduleReconnect(2000);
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

      const [{ state, saveCreds }, version] = await Promise.all([
        useMySQLAuthState(getSessionId(), {
          BufferJSON,
          initAuthCreds,
          proto,
          legacySessionDir: getSessionDir(),
        }),
        getFastBaileysVersion(fetchLatestBaileysVersion),
      ]);

      if (initGen !== lifecycleGen) {
        await releaseWorkerLock();
        return null;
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
          recordEvent('qr_ready');
          notifyWaiters();
        }

        if (connection === 'open') {
          status = 'connected';
          currentQrDataUrl = null;
          lastError = null;
          lastConnectedAt = new Date().toISOString();
          reconnectAttempt = 0;
          const rawId = newSock?.user?.id || '';
          connectedPhone = rawId ? rawId.split(':')[0].split('@')[0] : env.WHATSAPP_SENDER_NUMBER;
          recordEvent('open', connectedPhone);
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
          recordEvent('close', `${statusCode}: ${errMessage}`);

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
            status = 'reconnecting';
            teardownOldSocket();
            initPromise = null;
            scheduleReconnect(100);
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
      recordEvent('init_error', err.message);
      status = 'reconnecting';
      initPromise = null;
      scheduleReconnect();
      return null;
    }
  })();

  return initPromise;
}

async function waitUntilConnected(timeoutMs = 25000) {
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

async function ensureReadySocket(timeoutMs = 25000) {
  if (status === 'qr_ready' || status === 'logged_out') {
    throw new AppError(
      503,
      'WHATSAPP_NOT_CONNECTED',
      'WhatsApp sender is not linked yet. Please scan the QR code first.'
    );
  }

  if (status !== 'connected' || !sock) {
    const hasCreds = await hasSavedAuthState(getSessionId(), getSessionDir()).catch(() => false);
    if (!hasCreds && status !== 'initializing' && status !== 'reconnecting') {
      throw new AppError(
        503,
        'WHATSAPP_NOT_CONNECTED',
        'WhatsApp sender is not linked yet. Please scan the QR code first.'
      );
    }

    const ready = await waitUntilConnected(timeoutMs);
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
  return sock;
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

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const activeSock = await ensureReadySocket(25000);

    if (typeof activeSock.onWhatsApp === 'function') {
      try {
        const [check] = await activeSock.onWhatsApp(jid);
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

    try {
      const res = await activeSock.sendMessage(jid, { text });
      return {
        provider: 'baileys',
        recipient: digits,
        messageId: res?.key?.id || null,
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      const isLastAttempt = attempt === 1;
      lastError = err.message;
      recordEvent('send_retry', err.message);
      if (isLastAttempt) {
        throw new AppError(
          503,
          'WHATSAPP_RECONNECTING',
          'WhatsApp connection interrupted, please retry in a few seconds'
        );
      }
      // Socket dropped mid-send: trigger reconnect and retry once cleanly
      status = 'reconnecting';
      teardownOldSocket();
      initPromise = null;
      scheduleReconnect(100);
    }
  }
}

async function logoutWhatsApp() {
  lifecycleGen += 1;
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
  lifecycleGen += 1;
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
