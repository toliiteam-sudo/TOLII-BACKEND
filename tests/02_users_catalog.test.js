const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { setupTestDatabase, createTestUser, teardownTests } = require('./helpers/testSetup');
const { createApp } = require('../src/app');

describe('02. Users, Profiles & Dynamic Catalog', () => {
  let app;

  before(async () => {
    await setupTestDatabase();
    app = createApp();
  });

  after(async () => {
    await teardownTests();
  });

  it('serves dynamic sports categories, banners, and app config from MySQL', async () => {
    const sportsRes = await request(app).get('/api/catalog/sports');
    assert.equal(sportsRes.status, 200);
    assert.equal(sportsRes.body.interestOptions.length, 20);
    assert.ok(sportsRes.body.exploreCategories.length >= 4);
    assert.ok(sportsRes.body.venueSports.length >= 5);

    const bannersRes = await request(app).get('/api/catalog/banners');
    assert.equal(bannersRes.status, 200);
    assert.equal(bannersRes.body.banners.length, 3);

    const configRes = await request(app).get('/api/config');
    assert.equal(configRes.status, 200);
    assert.equal(configRes.body.config.supportEmail, 'support@tolii.app');
  });

  it('enforces atomic case-insensitive username uniqueness and saves interests', async () => {
    const u1 = await createTestUser({ username: 'rohit_sharma' });
    const u2 = await createTestUser({ username: null, isProfileComplete: 0 });

    const availTaken = await request(app)
      .get('/api/users/username-available?username=ROHIT_SHARMA')
      .set('Authorization', `Bearer ${u2.token}`);
    assert.equal(availTaken.status, 200);
    assert.equal(availTaken.body.available, false);

    const availFree = await request(app)
      .get('/api/users/username-available?username=virat_18')
      .set('Authorization', `Bearer ${u2.token}`);
    assert.equal(availFree.status, 200);
    assert.equal(availFree.body.available, true);

    const conflictUpdate = await request(app)
      .patch('/api/users/me')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ username: 'RoHiT_ShArMa', isProfileComplete: true });
    assert.equal(conflictUpdate.status, 409);
    assert.equal(conflictUpdate.body.code, 'USERNAME_TAKEN');

    const okUpdate = await request(app)
      .patch('/api/users/me')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({
        firstName: 'Virat',
        lastName: 'Kohli',
        username: 'virat_18',
        interests: ['Box Cricket', 'pickleball'],
        isProfileComplete: true,
      });
    assert.equal(okUpdate.status, 200);
    assert.equal(okUpdate.body.user.isProfileComplete, true);
    assert.equal(okUpdate.body.user.interests.length, 2);
    assert.ok(u1.user.id);
  });

  it('computes dynamic activity-summary from real hosted activities, fitness sync, and community joins', async () => {
    const u = await createTestUser({ username: 'summary_user' });

    const actRes = await request(app)
      .post('/api/activities')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        title: 'Evening Box Cricket',
        sportCategory: 'boxCricket',
        totalPlayers: 10,
        startTimestampMs: Date.now() + 2 * 24 * 60 * 60 * 1000,
        durationMinutes: 60,
      });
    assert.equal(actRes.status, 201);

    const commRes = await request(app)
      .post('/api/communities/comm_1/join')
      .set('Authorization', `Bearer ${u.token}`);
    assert.equal(commRes.status, 200);

    const fitRes = await request(app)
      .post('/api/users/me/fitness-sync')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        date: new Date().toISOString().slice(0, 10),
        steps: 12000,
        calories: 500,
        distanceKm: 8.5,
        source: 'health_connect',
      });
    assert.equal(fitRes.status, 200);

    const summary = await request(app)
      .get('/api/users/me/activity-summary')
      .set('Authorization', `Bearer ${u.token}`);
    assert.equal(summary.status, 200);
    assert.equal(summary.body.gamesHostedCount, 1);
    assert.equal(summary.body.gamesPlayedCount, 1);
    assert.ok(summary.body.progressFactor > 0);
    assert.ok(summary.body.recentFeed.length >= 2);

    // Account deletion blocked while hosting active future activity
    const delBlocked = await request(app)
      .delete('/api/users/me')
      .set('Authorization', `Bearer ${u.token}`);
    assert.equal(delBlocked.status, 409);

    // Cancel hosted activity, then delete account succeeds
    await request(app)
      .delete(`/api/activities/${actRes.body.activity.id}`)
      .set('Authorization', `Bearer ${u.token}`);

    const delOk = await request(app)
      .delete('/api/users/me')
      .set('Authorization', `Bearer ${u.token}`);
    assert.equal(delOk.status, 200);
  });
});
