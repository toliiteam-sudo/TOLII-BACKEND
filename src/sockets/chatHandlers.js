const chatService = require('../modules/chat/chatService');

function registerChatHandlers(io, socket) {
  const userId = socket.user.id;

  socket.on('room:join', async (payload = {}, ack) => {
    try {
      const { roomId } = payload;
      await chatService.verifyRoomMembership(require('../config/db').getPool(), roomId, userId);
      await socket.join(`room:${roomId}`);
      if (typeof ack === 'function') ack({ success: true, roomId });
    } catch (err) {
      if (typeof ack === 'function') ack({ success: false, code: err.code || 'ERROR', message: err.message });
    }
  });

  socket.on('room:leave', async (payload = {}, ack) => {
    try {
      const { roomId } = payload;
      if (roomId) await socket.leave(`room:${roomId}`);
      if (typeof ack === 'function') ack({ success: true });
    } catch (err) {
      if (typeof ack === 'function') ack({ success: false, message: err.message });
    }
  });

  socket.on('message:send', async (payload = {}, ack) => {
    try {
      const { roomId, ...msgInput } = payload;
      const saved = await chatService.sendMessage(userId, roomId, msgInput);
      if (typeof ack === 'function') ack({ success: true, message: saved });
    } catch (err) {
      if (typeof ack === 'function') ack({ success: false, code: err.code || 'ERROR', message: err.message });
    }
  });

  socket.on('message:delivered', async (payload = {}, ack) => {
    try {
      const { roomId, messageIds = [] } = payload;
      const updates = await chatService.markDelivered(userId, roomId, messageIds);
      if (typeof ack === 'function') ack({ success: true, updates });
    } catch (err) {
      if (typeof ack === 'function') ack({ success: false, code: err.code || 'ERROR', message: err.message });
    }
  });

  socket.on('message:read', async (payload = {}, ack) => {
    try {
      const { roomId, messageIds = [] } = payload;
      const updates = await chatService.markRead(userId, roomId, messageIds);
      if (typeof ack === 'function') ack({ success: true, updates });
    } catch (err) {
      if (typeof ack === 'function') ack({ success: false, code: err.code || 'ERROR', message: err.message });
    }
  });

  socket.on('poll:vote', async (payload = {}, ack) => {
    try {
      const { messageId, optionId } = payload;
      const poll = await chatService.votePoll(userId, messageId, optionId);
      if (typeof ack === 'function') ack({ success: true, poll });
    } catch (err) {
      if (typeof ack === 'function') ack({ success: false, code: err.code || 'ERROR', message: err.message });
    }
  });

  socket.on('typing:start', (payload = {}) => {
    if (!payload.roomId) return;
    socket.to(`room:${payload.roomId}`).emit('typing:start', {
      roomId: payload.roomId,
      userId,
      name: socket.user.firstName || socket.user.username || 'Player',
    });
  });

  socket.on('typing:stop', (payload = {}) => {
    if (!payload.roomId) return;
    socket.to(`room:${payload.roomId}`).emit('typing:stop', {
      roomId: payload.roomId,
      userId,
    });
  });
}

module.exports = { registerChatHandlers };
