const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { env } = require('../config/env');
const { getPool } = require('../config/db');
const { setIo } = require('./emitter');
const { registerChatHandlers } = require('./chatHandlers');

function initSocketServer(httpServer) {
  const corsOrigins =
    env.CORS_ORIGINS === '*'
      ? '*'
      : env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);

  const io = new Server(httpServer, {
    cors: {
      origin: corsOrigins,
      methods: ['GET', 'POST'],
    },
    transports: ['websocket', 'polling'],
  });

  io.use(async (socket, next) => {
    try {
      const authHeader = socket.handshake.headers?.authorization || '';
      const token =
        socket.handshake.auth?.token ||
        (authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null);

      if (!token) {
        return next(new Error('UNAUTHORIZED: Missing JWT'));
      }

      const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
      const [rows] = await getPool().execute(
        'SELECT id, email, role, first_name, last_name, username, is_active FROM users WHERE id = ? LIMIT 1',
        [decoded.sub]
      );
      if (rows.length === 0 || !rows[0].is_active) {
        return next(new Error('UNAUTHORIZED: Inactive user'));
      }

      socket.user = {
        id: rows[0].id,
        email: rows[0].email,
        role: rows[0].role,
        firstName: rows[0].first_name,
        lastName: rows[0].last_name,
        username: rows[0].username,
      };
      return next();
    } catch (err) {
      return next(new Error('UNAUTHORIZED: Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.user.id}`);
    registerChatHandlers(io, socket);
  });

  setIo(io);
  return io;
}

module.exports = { initSocketServer };
