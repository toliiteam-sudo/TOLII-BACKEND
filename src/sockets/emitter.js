let ioInstance = null;

function setIo(io) {
  ioInstance = io;
}

function getIo() {
  return ioInstance;
}

function emitToUser(userId, event, payload) {
  if (!ioInstance || !userId) return;
  ioInstance.to(`user:${userId}`).emit(event, payload);
}

function emitToRoom(roomId, event, payload) {
  if (!ioInstance || !roomId) return;
  ioInstance.to(`room:${roomId}`).emit(event, payload);
}

module.exports = {
  setIo,
  getIo,
  emitToUser,
  emitToRoom,
};
