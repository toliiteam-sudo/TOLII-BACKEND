const http = require('http');
const { env } = require('./config/env');
const { getPool, closePool } = require('./config/db');
const { runMigrations } = require('./db/migrate');
const { runSeeds } = require('./db/seeds/seed');
const { createApp } = require('./app');
const { initSocketServer } = require('./sockets');
const { startCleanupScheduler } = require('./jobs/cleanup');
const { initWhatsApp, shutdownWhatsApp } = require('./modules/whatsapp/whatsappService');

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
    }
    console.log('MySQL connected and schema verified.');
  } catch (err) {
    console.error('Database initialization warning:', err.message);
  }
}

httpServer.listen(env.PORT, () => {
  console.log(`TOLII backend listening on port ${env.PORT} (${env.NODE_ENV})`);
  initDatabaseInBackground();
});

const shutdown = async (signal) => {
  console.log(`Received ${signal}, shutting down gracefully...`);
  clearInterval(cleanupTimer);
  await shutdownWhatsApp();
  httpServer.close(async () => {
    await closePool();
    process.exit(0);
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = { app, httpServer };
