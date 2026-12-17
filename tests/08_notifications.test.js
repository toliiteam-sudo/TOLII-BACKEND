const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { setupTestDatabase, createTestUser, teardownTests } = require('./helpers/testSetup');
const { createApp } = require('../src/app');
const { setMockFirebase } = require('../src/config/firebase');
const { getPool } = require('../src/config/db');

describe('08. Notifications, Coalescing, Ownership & FCM Cleanup', () => {
  let app;

  before(async () => {
    await setupTestDatabase();
    app = createApp();
  });

  after(async () => {
    setMockFirebase(null);
    await teardownTests();
  });

  it('delivers join request/decision alerts, coalesces chat messages, enforces ownership, and prunes dead FCM tokens', async () => {
    const host = await createTestUser({ username: 'notif_host' });
    const player = await createTestUser({ username: 'notif_player' });
    const other = await createTestUser({ username: 'notif_other' });

    const sentFcmPayloads = [];
    setMockFirebase({
      sendEachForMulticast: async (msg) => {
        sentFcmPayloads.push(msg);
        return {
          successCount: 0,
          failureCount: msg.tokens.length,
          responses: msg.tokens.map((t) => ({
            success: false,
            error: {
              code: t.includes('dead')
                ? 'messaging/registration-token-not-registered'
                : 'messaging/internal-error',
            },
          })),
        };
      },
    });

    // Register live + dead FCM tokens for host
    await request(app)
      .post('/api/notifications/register-token')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ fcmToken: 'dead_token_1234567890', platform: 'android' });
    await request(app)
      .post('/api/notifications/register-token')
      .set('Authorization', `Bearer ${host.token}`)
      .send({ fcmToken: 'live_token_1234567890', platform: 'android' });

    const actRes = await request(app)
      .post('/api/activities')
      .set('Authorization', `Bearer ${host.token}`)
      .send({
        title: 'Notification Turf Match',
        sportCategory: 'boxCricket',
        totalPlayers: 4,
        startTimestampMs: Date.now() + 4 * 24 * 60 * 60 * 1000,
        durationMinutes: 60,
        isInviteOnly: true,
      });
    const activityId = actRes.body.activity.id;

    // Player requests join -> host gets join_request notification & dead FCM token gets pruned
    await request(app)
      .post(`/api/activities/${activityId}/request-join`)
      .set('Authorization', `Bearer ${player.token}`)
      .send({});

    const hostFeed1 = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${host.token}`);
    assert.equal(hostFeed1.status, 200);
    assert.equal(hostFeed1.body.notifications.length, 1);
    assert.equal(hostFeed1.body.notifications[0].type, 'join_request');

    // Verify dead token was pruned
    const [tokensLeft] = await getPool().execute(
      'SELECT fcm_token FROM user_fcm_tokens WHERE user_id = ?',
      [host.user.id]
    );
    assert.equal(tokensLeft.length, 1);
    assert.equal(tokensLeft[0].fcm_token, 'live_token_1234567890');

    // Host approves -> player receives request_accepted, stale join_request deleted for host
    await request(app)
      .post(`/api/activities/${activityId}/respond-request`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ targetUid: player.user.id, accept: true });

    const playerFeed = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${player.token}`);
    assert.equal(playerFeed.body.notifications.some((n) => n.type === 'request_accepted'), true);

    const acceptedNotifId = playerFeed.body.notifications[0].id;

    // Another user cannot read/delete player's notification (403)
    const forbiddenRead = await request(app)
      .post(`/api/notifications/${acceptedNotifId}/read`)
      .set('Authorization', `Bearer ${other.token}`);
    assert.equal(forbiddenRead.status, 403);

    const forbiddenDel = await request(app)
      .delete(`/api/notifications/${acceptedNotifId}`)
      .set('Authorization', `Bearer ${other.token}`);
    assert.equal(forbiddenDel.status, 403);

    // Chat notifications exclude sender and coalesce unread count
    await request(app)
      .post(`/api/chat/rooms/${activityId}/messages`)
      .set('Authorization', `Bearer ${player.token}`)
      .send({ type: 'text', text: 'Hey host 1' });
    await request(app)
      .post(`/api/chat/rooms/${activityId}/messages`)
      .set('Authorization', `Bearer ${player.token}`)
      .send({ type: 'text', text: 'Hey host 2' });

    const hostFeed2 = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${host.token}`);
    const chatNotif = hostFeed2.body.notifications.find((n) => n.type === 'chat_message');
    assert.ok(chatNotif);
    assert.equal(chatNotif.messageCount, 2);
    assert.ok(chatNotif.title.includes('2 new messages'));

    // Sender did not get their own chat notification
    const playerFeed2 = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${player.token}`);
    assert.equal(playerFeed2.body.notifications.some((n) => n.type === 'chat_message'), false);
  });
});
