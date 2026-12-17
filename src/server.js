const http = require('http');
const { env } = require('./config/env');
const { getPool, closePool } = require('./config/db');
const { runMigrations } = require('./db/migrate');
const { runSeeds } = require('./db/seeds/seed');
const { createApp } = require('./app');
const { initSocketServer } = require('./sockets');
const { startCleanupScheduler } = require('./jobs/cleanup');

async function startServer() {
  // Ensure schema migrations & initial seed data exist (idempotent)
  await runMigrations(env.DB_NAME);

  // Verify MySQL connectivity at startup
  const pool = getPool();
  await pool.query('SELECT 1');

  const [[sportCount]] = await pool.query('SELECT COUNT(*) AS cnt FROM sports_categories');
  if (Number(sportCount.cnt || 0) === 0) {
    await runSeeds(pool);
    console.log('Initial seed data applied automatically.');
  }

  const app = createApp();
  const httpServer = http.createServer(app);
  initSocketServer(httpServer);
  const cleanupTimer = startCleanupScheduler();

  httpServer.listen(env.PORT, () => {
    console.log(`TOLII backend listening on port ${env.PORT} (${env.NODE_ENV})`);
  });

  const shutdown = async (signal) => {
    console.log(`Received ${signal}, shutting down gracefully...`);
    clearInterval(cleanupTimer);
    httpServer.close(async () => {
      await closePool();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return { app, httpServer };
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Failed to start TOLII server:', err);
    process.exit(1);
  });
}

module.exports = { startServer };
