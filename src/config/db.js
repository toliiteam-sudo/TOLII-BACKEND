const mysql = require('mysql2/promise');
const { env } = require('./env');

let pool = null;

function createPool(databaseName = env.NODE_ENV === 'test' ? env.DB_TEST_NAME : env.DB_NAME) {
  const newPool = mysql.createPool({
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: databaseName,
    waitForConnections: true,
    connectionLimit: env.DB_POOL_LIMIT,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    timezone: 'Z',
    dateStrings: false,
  });
  newPool.on('connection', (conn) => {
    conn.query("SET time_zone = '+00:00'");
  });
  return newPool;
}

function getPool() {
  if (!pool) {
    pool = createPool();
  }
  return pool;
}

function setPool(customPool) {
  pool = customPool;
}

async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

/**
 * Executes a callback inside an InnoDB ACID transaction.
 * Any post-commit side effects (Socket.IO, FCM) should be returned or executed after withTransaction resolves.
 */
async function withTransaction(fn) {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch (_) {
      // Ignore rollback errors on dropped connections
    }
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = {
  createPool,
  getPool,
  setPool,
  closePool,
  withTransaction,
};
