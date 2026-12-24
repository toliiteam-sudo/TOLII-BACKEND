const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { io: ioClient } = require('socket.io-client');
const {
  setupTestDatabase,
  createTestUser,
  startTestServer,
  teardownTests,
} = require('./helpers/testSetup');

describe('13. Outings Module (Public + Admin + Media) & Chat Reply Support', () => {
  let srv;
  let admin;
  let user;
  let member;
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

  beforeEach(async () => {
    await setupTestDatabase();
    admin = await createTestUser({
      role: 'admin',
      email: 'admin@outings.test',
      firstName: 'Admin',
      lastName: 'User',
    });
    user = await createTestUser({
      role: 'user',
      email: 'host@outings.test',
      firstName: 'Karan',
      lastName: 'Patel',
    });
    member = await createTestUser({
      role: 'user',
      email: 'member@outings.test',
      firstName: 'Riya',
      lastName: 'Shah',
    });
  });

  it('serves seeded outings, filters places/activities/nearby/popular, counts upcoming activities, supports reviews & admin CRUD', async () => {
    // 1. Seeded outings returned
    const listRes = await request(srv.baseUrl).get('/api/outings?city=Bhavnagar');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.success, true);
    assert.ok(listRes.body.outings.length >= 5);

    // 2. Filter by kind = places vs activities
    const placesRes = await request(srv.baseUrl).get('/api/outings?filter=places');
    assert.equal(placesRes.status, 200);
    assert.ok(placesRes.body.outings.every((o) => o.kind === 'place'));

    const actsFilterRes = await request(srv.baseUrl).get('/api/outings?filter=activities');
    assert.equal(actsFilterRes.status, 200);
    assert.ok(actsFilterRes.body.outings.every((o) => o.kind === 'activity'));

    // 3. Distance calculation when lat/lng passed + category filter
    const nearbyRes = await request(srv.baseUrl).get(
      '/api/outings?filter=nearby&lat=21.7418&lng=72.1445'
    );
    assert.equal(nearbyRes.status, 200);
    assert.equal(typeof nearbyRes.body.outings[0].distanceKm, 'number');

    // 4. Create an upcoming activity at Ghogha Beach Sunset Point and verify upcomingActivityCount increments
    const actRes = await request(srv.baseUrl)
      .post('/api/activities')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        title: 'Golden Hour Jam at Ghogha',
        sportCategory: 'hangouts',
        venueName: 'Ghogha Beach Sunset Point',
        venueLocation: 'Ghogha, Bhavnagar',
        totalPlayers: 10,
        startTimestampMs: Date.now() + 2 * 24 * 60 * 60 * 1000,
        durationMinutes: 90,
        isInviteOnly: false,
      });
    assert.equal(actRes.status, 201);

    const detailRes = await request(srv.baseUrl).get('/api/outings/outing_ghogha_beach');
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.outing.id, 'outing_ghogha_beach');
    assert.equal(detailRes.body.outing.upcomingActivityCount, 1);

    // 5. Post outing review -> rating & reviewCount recomputed cleanly + admin review moderation
    const revRes = await request(srv.baseUrl)
      .post('/api/outings/outing_ghogha_beach/reviews')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ rating: 5, comment: 'Amazing sunset spot with friends!' });
    assert.equal(revRes.status, 201);
    assert.equal(revRes.body.review.rating, 5);
    assert.equal(revRes.body.reviewCount, 1);

    const delRevRes = await request(srv.baseUrl)
      .delete(`/api/admin/reviews/outing/${revRes.body.review.id}`)
      .set('Authorization', `Bearer ${admin.token}`);
    assert.equal(delRevRes.status, 200);

    // 6. Media upload purpose 'outing_image' requires admin
    const jpgBytes = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    ]);
    const userUpload = await request(srv.baseUrl)
      .post('/api/media/upload')
      .set('Authorization', `Bearer ${user.token}`)
      .field('purpose', 'outing_image')
      .attach('file', jpgBytes, { filename: 'outing.jpg', contentType: 'image/jpeg' });
    assert.equal(userUpload.status, 403);

    const adminUpload = await request(srv.baseUrl)
      .post('/api/media/upload')
      .set('Authorization', `Bearer ${admin.token}`)
      .field('purpose', 'outing_image')
      .attach('file', jpgBytes, { filename: 'outing.jpg', contentType: 'image/jpeg' });
    assert.equal(adminUpload.status, 200);
    assert.ok(adminUpload.body.url.includes('/outing-image/'));

    // 7. Admin outings CRUD + feature toggle (and non-admin rejected)
    const forbiddenCreate = await request(srv.baseUrl)
      .post('/api/admin/outings')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        name: 'Blocked Spot',
        city: 'Bhavnagar',
        address: 'Road 1',
        latitude: 21.75,
        longitude: 72.14,
      });
    assert.equal(forbiddenCreate.status, 403);

    const createOutingRes = await request(srv.baseUrl)
      .post('/api/admin/outings')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        name: 'Atabhai Heritage Walk',
        category: 'Walking',
        kind: 'activity',
        shortDescription: 'Evening group heritage trail',
        city: 'Bhavnagar',
        area: 'Atabhai Chowk',
        address: 'Atabhai Road, Bhavnagar',
        latitude: 21.762,
        longitude: 72.148,
        coverImageUrl: adminUpload.body.url,
        thingsToDo: ['Heritage Walk', 'Tea Stop'],
        facilities: ['Parking'],
        bestTimeToVisit: '6:00 PM - 7:30 PM',
      });
    assert.equal(createOutingRes.status, 201);
    const createdId = createOutingRes.body.outingId;

    const patchRes = await request(srv.baseUrl)
      .patch(`/api/admin/outings/${createdId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ shortDescription: 'Updated heritage walk' });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.outing.shortDescription, 'Updated heritage walk');

    const featureRes = await request(srv.baseUrl)
      .post(`/api/admin/outings/${createdId}/feature`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ isFeatured: true, isActive: false });
    assert.equal(featureRes.status, 200);
    assert.equal(featureRes.body.outing.isFeatured, true);
    assert.equal(featureRes.body.outing.isActive, false);

    // Admin detail route still reads inactive outing + reviews
    const adminDetailRes = await request(srv.baseUrl)
      .get(`/api/admin/outings/${createdId}`)
      .set('Authorization', `Bearer ${admin.token}`);
    assert.equal(adminDetailRes.status, 200);
    assert.equal(adminDetailRes.body.outing.id, createdId);
    assert.ok(Array.isArray(adminDetailRes.body.outing.reviews));

    const adminListRes = await request(srv.baseUrl)
      .get('/api/admin/outings?kind=activity')
      .set('Authorization', `Bearer ${admin.token}`);
    assert.equal(adminListRes.status, 200);
    assert.ok(adminListRes.body.outings.some((o) => o.id === createdId));

    const deleteRes = await request(srv.baseUrl)
      .delete(`/api/admin/outings/${createdId}`)
      .set('Authorization', `Bearer ${admin.token}`);
    assert.equal(deleteRes.status, 200);
  });

  it('persists and broadcasts replyToMessageId + replyTo in REST chat APIs and Socket.IO message:new', async () => {
    const actRes = await request(srv.baseUrl)
      .post('/api/activities')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        title: 'Reply Test Group',
        sportCategory: 'boxCricket',
        totalPlayers: 6,
        startTimestampMs: Date.now() + 2 * 24 * 60 * 60 * 1000,
        durationMinutes: 60,
        isInviteOnly: false,
      });
    assert.equal(actRes.status, 201);
    const roomId = actRes.body.activity.id;

    await request(srv.baseUrl)
      .post(`/api/activities/${roomId}/join`)
      .set('Authorization', `Bearer ${member.token}`)
      .send({});

    // Send original message via REST
    const origRes = await request(srv.baseUrl)
      .post(`/api/chat/rooms/${roomId}/messages`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ type: 'text', text: 'Meet near gate 2 at 6 PM' });
    assert.equal(origRes.status, 201);
    const origMsg = origRes.body.message;

    // Connect member via Socket.IO to observe message:new on reply
    const sMember = ioClient(srv.baseUrl, { auth: { token: member.token }, transports: ['websocket'] });
    activeSockets.push(sMember);
    await new Promise((resolve) => sMember.on('connect', resolve));
    await new Promise((resolve) => sMember.emit('room:join', { roomId }, resolve));

    const socketReplyPromise = new Promise((resolve) => {
      sMember.on('message:new', (msg) => {
        if (msg.replyToMessageId === origMsg.id) resolve(msg);
      });
    });

    // Member replies via REST sending both replyToMessageId & replyTo (with client's 'You' label which backend resolves to real DB senderName)
    const replyRes = await request(srv.baseUrl)
      .post(`/api/chat/rooms/${roomId}/messages`)
      .set('Authorization', `Bearer ${member.token}`)
      .send({
        type: 'text',
        text: 'Got it, see you there!',
        replyToMessageId: origMsg.id,
        replyTo: {
          messageId: origMsg.id,
          senderId: user.user.id,
          senderName: 'You',
          text: 'Meet near gate 2 at 6 PM',
          type: 'text',
        },
      });
    assert.equal(replyRes.status, 201);
    assert.equal(replyRes.body.message.replyToMessageId, origMsg.id);
    assert.equal(replyRes.body.message.replyTo.messageId, origMsg.id);
    assert.equal(replyRes.body.message.replyTo.senderName, 'Karan Patel');
    assert.equal(replyRes.body.message.replyTo.text, 'Meet near gate 2 at 6 PM');

    const socketMsg = await socketReplyPromise;
    assert.equal(socketMsg.replyToMessageId, origMsg.id);
    assert.equal(socketMsg.replyTo.senderName, 'Karan Patel');

    // Socket.IO message:send reply
    const socketSentAck = await new Promise((resolve) => {
      sMember.emit(
        'message:send',
        {
          roomId,
          type: 'text',
          text: 'Socket reply test',
          replyToMessageId: origMsg.id,
        },
        resolve
      );
    });
    assert.equal(socketSentAck.success, true);
    assert.equal(socketSentAck.message.replyToMessageId, origMsg.id);
    assert.equal(socketSentAck.message.replyTo.text, 'Meet near gate 2 at 6 PM');

    // Verify GET /api/chat/rooms/:roomId/messages persists replies
    const historyRes = await request(srv.baseUrl)
      .get(`/api/chat/rooms/${roomId}/messages`)
      .set('Authorization', `Bearer ${user.token}`);
    assert.equal(historyRes.status, 200);
    const persistedReply = historyRes.body.messages.find((m) => m.id === replyRes.body.message.id);
    assert.ok(persistedReply);
    assert.equal(persistedReply.replyToMessageId, origMsg.id);
    assert.equal(persistedReply.replyTo.senderName, 'Karan Patel');
  });
});
