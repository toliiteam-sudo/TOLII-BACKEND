const http = require('http');
const { env } = require('./config/env');
const { getPool, closePool } = require('./config/db');
const { runMigrations } = require('./db/migrate');
const { runSeeds, seedOutings } = require('./db/seeds/seed');
const { createApp } = require('./app');
const { initSocketServer } = require('./sockets');
const { startCleanupScheduler } = require('./jobs/cleanup');
const { initWhatsApp, shutdownWhatsApp } = require('./modules/whatsapp/whatsappService');
const { ensureBootstrapAdmin } = require('./modules/auth/authService');

const app = createApp();
const httpServer = http.createServer(app);
initSocketServer(httpServer);
const cleanupTimer = startCleanupScheduler();

async function initDatabaseInBackground() {
  try {
    await runMigrations(env.DB_NAME);

    // Start WhatsApp immediately once migrations exist (do not wait for seed check)
    if (env.WHATSAPP_ENABLED) {
      initWhatsApp().catch((err) => {
        console.error('WhatsApp init warning:', err.message);
      });
    }

    const pool = getPool();
    await pool.query('SELECT 1');

    const [[sportCount]] = await pool.query('SELECT COUNT(*) AS cnt FROM sports_categories');
    if (Number(sportCount.cnt || 0) === 0) {
      await runSeeds(pool);
      console.log('Initial seed data applied automatically.');
    } else {
      const [[outingCount]] = await pool.query('SELECT COUNT(*) AS cnt FROM outing_places');
      if (Number(outingCount.cnt || 0) === 0) {
        await seedOutings(pool);
        console.log('Initial outing places seed applied automatically.');
      }
    }
    await ensureBootstrapAdmin();
    console.log('MySQL connected and schema verified.');
  } catch (err) {
    console.error('Database initialization warning:', err.message);
  }
}

httpServer.listen(env.PORT, () => {
  console.log(`TOLII backend listening on port ${env.PORT} (${env.NODE_ENV})`);
  initDatabaseInBackground();
});

let isShuttingDown = false;
const shutdown = async (signal) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`Received ${signal}, shutting down gracefully...`);
  clearInterval(cleanupTimer);
  const forceExitTimer = setTimeout(() => {
    console.error('Forced shutdown after 10s timeout.');
    process.exit(1);
  }, 10000);
  if (typeof forceExitTimer.unref === 'function') forceExitTimer.unref();

  try {
    await shutdownWhatsApp();
  } catch (err) {
    console.error('WhatsApp shutdown warning:', err.message);
  }
  httpServer.close(async () => {
    try {
      await closePool();
    } catch (err) {
      console.error('DB pool close warning:', err.message);
    }
    clearTimeout(forceExitTimer);
    process.exit(0);
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason instanceof Error ? reason.message : reason);
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err.message);
  shutdown('uncaughtException');
});

module.exports = { app, httpServer };
