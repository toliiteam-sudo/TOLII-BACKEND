const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { setupTestDatabase, createTestUser, teardownTests } = require('./helpers/testSetup');
const { createApp } = require('../src/app');

describe('06. Activities, Schedule Overlap Locks & Share-Link Approval', () => {
  let app;

  before(async () => {
    await setupTestDatabase();
    app = createApp();
  });

  after(async () => {
    await teardownTests();
  });

  it('enforces share-link invite-only guard, host-only approval, schedule overlap locks, and leave release', async () => {
    const hostA = await createTestUser({ username: 'host_a' });
    const hostB = await createTestUser({ username: 'host_b' });
    const player = await createTestUser({ username: 'player_x' });
    const intruder = await createTestUser({ username: 'intruder_z' });

    const startMs = Date.now() + 3 * 24 * 60 * 60 * 1000;

    const act1Res = await request(app)
      .post('/api/activities')
      .set('Authorization', `Bearer ${hostA.token}`)
      .send({
        title: 'Turf Cricket Match 1',
        sportCategory: 'boxCricket',
        totalPlayers: 6,
        startTimestampMs: startMs,
        durationMinutes: 60,
        isInviteOnly: false,
      });
    assert.equal(act1Res.status, 201);
    const act1Id = act1Res.body.activity.id;

    // Overlapping activity by different host
    const act2Res = await request(app)
      .post('/api/activities')
      .set('Authorization', `Bearer ${hostB.token}`)
      .send({
        title: 'Overlapping Pickleball',
        sportCategory: 'pickleball',
        totalPlayers: 4,
        startTimestampMs: startMs + 15 * 60 * 1000,
        durationMinutes: 60,
        isInviteOnly: false,
      });
    assert.equal(act2Res.status, 201);
    const act2Id = act2Res.body.activity.id;

    // Direct join via share link is blocked with 403 INVITE_ONLY even on open activity
    const shareJoinBlocked = await request(app)
      .post(`/api/activities/${act1Id}/join`)
      .set('Authorization', `Bearer ${player.token}`)
      .send({ viaShareLink: true });
    assert.equal(shareJoinBlocked.status, 403);
    assert.equal(shareJoinBlocked.body.code, 'INVITE_ONLY');

    // Request join on act1 locks pending_request commitment
    const reqJoin1 = await request(app)
      .post(`/api/activities/${act1Id}/request-join`)
      .set('Authorization', `Bearer ${player.token}`)
      .send({ viaShareLink: true });
    assert.equal(reqJoin1.status, 200);

    // Concurrent/subsequent attempt to join overlapping act2 is rejected (409 TIME_CONFLICT)
    const overlapJoin2 = await request(app)
      .post(`/api/activities/${act2Id}/join`)
      .set('Authorization', `Bearer ${player.token}`)
      .send({});
    assert.equal(overlapJoin2.status, 409);
    assert.equal(overlapJoin2.body.code, 'TIME_CONFLICT');

    // Non-host cannot approve request (403)
    const nonHostApprove = await request(app)
      .post(`/api/activities/${act1Id}/respond-request`)
      .set('Authorization', `Bearer ${intruder.token}`)
      .send({ targetUid: player.user.id, accept: true });
    assert.equal(nonHostApprove.status, 403);

    // Host declines request -> frees schedule lock
    const hostDecline = await request(app)
      .post(`/api/activities/${act1Id}/respond-request`)
      .set('Authorization', `Bearer ${hostA.token}`)
      .send({ targetUid: player.user.id, accept: false });
    assert.equal(hostDecline.status, 200);
    assert.equal(hostDecline.body.accepted, false);

    // Now player can join act2!
    const join2Ok = await request(app)
      .post(`/api/activities/${act2Id}/join`)
      .set('Authorization', `Bearer ${player.token}`)
      .send({});
    assert.equal(join2Ok.status, 200);
    assert.equal(join2Ok.body.activity.joinedPlayers, 2);

    // Leaving act2 decrements joinedPlayers and frees schedule
    const leave2 = await request(app)
      .post(`/api/activities/${act2Id}/leave`)
      .set('Authorization', `Bearer ${player.token}`)
      .send({});
    assert.equal(leave2.status, 200);
    assert.equal(leave2.body.activity.joinedPlayers, 1);

    // Concurrent join race on two overlapping open activities lets at most 1 succeed
    const [race1, race2] = await Promise.all([
      request(app)
        .post(`/api/activities/${act1Id}/join`)
        .set('Authorization', `Bearer ${player.token}`)
        .send({}),
      request(app)
        .post(`/api/activities/${act2Id}/join`)
        .set('Authorization', `Bearer ${player.token}`)
        .send({}),
    ]);
    const raceStatuses = [race1.status, race2.status].sort();
    assert.deepEqual(raceStatuses, [200, 409]);
  });
});
