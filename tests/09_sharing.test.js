const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { setupTestDatabase, createTestUser, teardownTests } = require('./helpers/testSetup');
const { createApp } = require('../src/app');
const { getPool } = require('../src/config/db');

describe('09. Deep Links, Universal Links & Public Sharing', () => {
  let app;

  before(async () => {
    await setupTestDatabase();
    app = createApp();
  });

  after(async () => {
    await teardownTests();
  });

  it('serves .well-known assetlinks & AASA, sanitized public activity preview, share attribution, and HTML fallback', async () => {
    const assetLinks = await request(app).get('/.well-known/assetlinks.json');
    assert.equal(assetLinks.status, 200);
    assert.equal(assetLinks.body[0].target.package_name, 'com.tolli.app');

    const aasa = await request(app).get('/.well-known/apple-app-site-association');
    assert.equal(aasa.status, 200);
    assert.equal(aasa.body.applinks.details[0].appID, 'TESTTEAM12.com.tolli.app');

    const host = await createTestUser({ username: 'share_host', email: 'secret@tolii.test' });
    const pubAct = await request(app)
      .post('/api/activities')
      .set('Authorization', `Bearer ${host.token}`)
      .send({
        title: 'Public Share Match',
        sportCategory: 'pickleball',
        totalPlayers: 4,
        startTimestampMs: Date.now() + 3 * 24 * 60 * 60 * 1000,
        durationMinutes: 60,
        isPrivate: false,
      });
    const actId = pubAct.body.activity.id;

    // Public preview redacts PII (no email/phone/hostId)
    const pubPreview = await request(app).get(`/api/activities/${actId}/public`);
    assert.equal(pubPreview.status, 200);
    assert.equal(pubPreview.body.availabilityState, 'INVITE_ONLY');
    assert.equal(pubPreview.body.activity.email, undefined);
    assert.equal(pubPreview.body.activity.hostId, undefined);
    assert.equal(pubPreview.body.activity.participants, undefined);

    // Private activity hides details
    const privAct = await request(app)
      .post('/api/activities')
      .set('Authorization', `Bearer ${host.token}`)
      .send({
        title: 'Secret Private Match',
        sportCategory: 'pickleball',
        totalPlayers: 4,
        startTimestampMs: Date.now() + 5 * 24 * 60 * 60 * 1000,
        durationMinutes: 60,
        isPrivate: true,
      });
    const privPreview = await request(app).get(`/api/activities/${privAct.body.activity.id}/public`);
    assert.equal(privPreview.status, 200);
    assert.equal(privPreview.body.availabilityState, 'PRIVATE_RESTRICTED');
    assert.equal(privPreview.body.activity.title, undefined);

    // Deduplicated share attribution
    const ev1 = await request(app)
      .post(`/api/activities/${actId}/share-events`)
      .send({ eventType: 'link_opened', visitorId: 'visitor_abc' });
    assert.equal(ev1.status, 200);
    assert.equal(ev1.body.recorded, true);

    const ev2 = await request(app)
      .post(`/api/activities/${actId}/share-events`)
      .send({ eventType: 'link_opened', visitorId: 'visitor_abc' });
    assert.equal(ev2.status, 200);
    assert.equal(ev2.body.recorded, false);

    const [metrics] = await getPool().execute(
      'SELECT link_opened_count FROM activity_share_metrics WHERE activity_id = ?',
      [actId]
    );
    assert.equal(metrics[0].link_opened_count, 1);

    // Activity uses short g_xxxxxxxx ID and shareUrl pointing to PUBLIC_SHARE_ORIGIN
    assert.match(actId, /^g_[23456789abcdefghjkmnpqrstuvwxyz]{8}$/);
    assert.equal(pubAct.body.activity.shareUrl, `https://tolii.in/g/${actId}`);

    // Short /g/:id and legacy /activity/:id both render OpenGraph HTML with PUBLIC_SHARE_ORIGIN
    const shortHtmlRes = await request(app).get(`/g/${actId}`);
    assert.equal(shortHtmlRes.status, 200);
    assert.ok(shortHtmlRes.text.includes(`https://tolii.in/g/${actId}`));
    assert.equal(shortHtmlRes.text.includes('tolli-app.onrender.com'), false);

    const htmlRes = await request(app).get(`/activity/${actId}`);
    assert.equal(htmlRes.status, 200);
    assert.ok(htmlRes.text.includes(`https://tolii.in/g/${actId}`));
  });
});
