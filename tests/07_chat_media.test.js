const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { io: ioClient } = require('socket.io-client');
const {
  setupTestDatabase,
  createTestUser,
  startTestServer,
  teardownTests,
} = require('./helpers/testSetup');

describe('07. Real-Time Chat (Socket.IO), Ticks, Polls & Media Uploads', () => {
  let srv;
  const activeSockets = [];

  before(async () => {
    await setupTestDatabase();
    srv = await startTestServer();
  });

  after(async () => {
    for (const sock of activeSockets) {
      try {
        sock.disconnect();
      } catch (_) {}
    }
    if (srv) await srv.close();
    await teardownTests();
  });

  it('filters active-only rooms, delivers real-time Socket.IO messages + ticks + polls, and validates media uploads', async () => {
    const host = await createTestUser({ username: 'chat_host' });
    const member = await createTestUser({ username: 'chat_member' });

    const actRes = await request(srv.baseUrl)
      .post('/api/activities')
      .set('Authorization', `Bearer ${host.token}`)
      .send({
        title: 'Chat Squad Cricket',
        sportCategory: 'boxCricket',
        totalPlayers: 6,
        startTimestampMs: Date.now() + 2 * 24 * 60 * 60 * 1000,
        durationMinutes: 60,
        isInviteOnly: false,
      });
    assert.equal(actRes.status, 201);
    const roomId = actRes.body.activity.id;

    // Member joins activity
    await request(srv.baseUrl)
      .post(`/api/activities/${roomId}/join`)
      .set('Authorization', `Bearer ${member.token}`)
      .send({});

    // Connect Socket.IO clients
    const sHost = ioClient(srv.baseUrl, { auth: { token: host.token }, transports: ['websocket'] });
    const sMember = ioClient(srv.baseUrl, { auth: { token: member.token }, transports: ['websocket'] });
    activeSockets.push(sHost, sMember);

    await Promise.all([
      new Promise((res) => sHost.on('connect', res)),
      new Promise((res) => sMember.on('connect', res)),
    ]);

    await Promise.all([
      new Promise((res) => sHost.emit('room:join', { roomId }, res)),
      new Promise((res) => sMember.emit('room:join', { roomId }, res)),
    ]);

    // Host sends text message -> Member receives `message:new`
    const receivedPromise = new Promise((resolve) => {
      sMember.once('message:new', (msg) => {
        if (msg.msgType === 'text') resolve(msg);
      });
    });

    const sentMsg = await new Promise((resolve) => {
      sHost.emit(
        'message:send',
        { roomId, clientTempId: 'tmp_1', type: 'text', text: 'Bring extra tennis balls!' },
        (ack) => resolve(ack)
      );
    });
    assert.equal(sentMsg.success, true);

    const received = await receivedPromise;
    assert.equal(received.text, 'Bring extra tennis balls!');

    // Member emits message:read -> Host receives receipt:updated with deliveryStatus: 'read'
    const receiptPromise = new Promise((resolve) => {
      sHost.once('receipt:updated', resolve);
    });
    sMember.emit('message:read', { roomId, messageIds: [received.id] });
    const receipt = await receiptPromise;
    assert.equal(receipt.deliveryStatus, 'read');
    assert.equal(receipt.readByCount, 1);

    // Single-select vs multi-select polls
    const pollSingle = await request(srv.baseUrl)
      .post(`/api/chat/rooms/${roomId}/messages`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({
        type: 'poll',
        poll: { question: 'Best slot?', allowMultiple: false, options: ['6 PM', '7 PM'] },
      });
    assert.equal(pollSingle.status, 201);
    const pollMsgId = pollSingle.body.message.id;

    await request(srv.baseUrl)
      .post(`/api/chat/polls/${pollMsgId}/vote`)
      .set('Authorization', `Bearer ${member.token}`)
      .send({ optionId: 'opt_1' });

    const vote2 = await request(srv.baseUrl)
      .post(`/api/chat/polls/${pollMsgId}/vote`)
      .set('Authorization', `Bearer ${member.token}`)
      .send({ optionId: 'opt_2' });
    assert.equal(vote2.status, 200);
    // Single-select moved vote from opt_1 to opt_2
    assert.equal(vote2.body.poll.options[0].voteCount, 0);
    assert.equal(vote2.body.poll.options[1].voteCount, 1);

    // Media upload: valid PNG (200) & invalid MIME (400)
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const okUpload = await request(srv.baseUrl)
      .post('/api/media/upload')
      .set('Authorization', `Bearer ${host.token}`)
      .field('purpose', 'chat_image')
      .attach('file', pngBytes, { filename: 'test.png', contentType: 'image/png' });
    assert.equal(okUpload.status, 200);
    assert.ok(okUpload.body.url.includes('/chat-image/'));

    // Flutter MultipartFile fallback (application/octet-stream + .jpg extension) + save to profile
    const jpgBytes = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
      0x49, 0x46, 0x00, 0x01,
    ]);
    const okProfileUpload = await request(srv.baseUrl)
      .post('/api/media/upload')
      .set('Authorization', `Bearer ${host.token}`)
      .field('purpose', 'profile_photo')
      .attach('file', jpgBytes, { filename: 'avatar.jpg', contentType: 'application/octet-stream' });
    assert.equal(okProfileUpload.status, 200);
    assert.equal(okProfileUpload.body.mimeType, 'image/jpeg');
    assert.ok(okProfileUpload.body.url.includes('/profile-photo/'));

    const savePhotoRes = await request(srv.baseUrl)
      .patch('/api/users/me')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ photoUrl: okProfileUpload.body.url });
    assert.equal(savePhotoRes.status, 200);
    assert.equal(savePhotoRes.body.user.photoUrl, okProfileUpload.body.url);

    const badUpload = await request(srv.baseUrl)
      .post('/api/media/upload')
      .set('Authorization', `Bearer ${host.token}`)
      .attach('file', Buffer.from('hello'), { filename: 'evil.txt', contentType: 'text/plain' });
    assert.equal(badUpload.status, 400);
    assert.equal(badUpload.body.code, 'INVALID_MIME_TYPE');

    sHost.disconnect();
    sMember.disconnect();

    // Cancel activity -> room disappears from active rooms list
    await request(srv.baseUrl)
      .delete(`/api/activities/${roomId}`)
      .set('Authorization', `Bearer ${host.token}`);

    const roomsAfterCancel = await request(srv.baseUrl)
      .get('/api/chat/rooms')
      .set('Authorization', `Bearer ${host.token}`);
    assert.equal(roomsAfterCancel.status, 200);
    assert.equal(roomsAfterCancel.body.rooms.some((r) => r.id === roomId), false);
  });
});
