const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const {
  setupTestDatabase,
  createTestUser,
  getFutureDateStr,
  teardownTests,
} = require('./helpers/testSetup');
const { createApp } = require('../src/app');
const { getPool } = require('../src/config/db');
const { utcMsToLocalDateMinutes } = require('../src/utils/time');

describe('03. Venues, Availability, Holidays & Server Pricing', () => {
  let app;
  let user;

  before(async () => {
    await setupTestDatabase();
    app = createApp();
    user = await createTestUser({ username: 'venue_tester' });
  });

  after(async () => {
    await teardownTests();
  });

  it('lists seeded venues and courts with city/sport/geo filtering', async () => {
    const res = await request(app).get('/api/venues?city=Bhavnagar&lat=21.73&lng=72.13');
    assert.equal(res.status, 200);
    assert.equal(res.body.venues.length, 3);
    assert.ok(res.body.venues[0].distanceKm !== null);
    assert.ok(res.body.venues[0].courts.length > 0);

    const pickle = await request(app).get('/api/venues?sport=Pickleball');
    assert.equal(pickle.status, 200);
    assert.equal(pickle.body.venues.length, 2);
  });

  it('computes half-hour and multi-hour pricing strictly on server', async () => {
    const futureDate = getFutureDateStr(5);
    // court_sidsar_cricket_1 is 80000 paise/hr => 90 mins = 120000 paise
    const prep = await request(app)
      .post('/api/bookings/prepare-payment')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        venueId: 'venue_sidsar_arena',
        courtId: 'court_sidsar_cricket_1',
        date: futureDate,
        startTime: '06:30 PM',
        durationMinutes: 90,
        amountPaise: 100, // tampered client value should be ignored!
      });
    assert.equal(prep.status, 200);
    assert.equal(prep.body.originalAmountPaise, 120000);
    assert.equal(prep.body.amountPaise, 120000);

    // Release hold cleanly
    const rel = await request(app)
      .post(`/api/bookings/${prep.body.bookingId}/release-hold`)
      .set('Authorization', `Bearer ${user.token}`);
    assert.equal(rel.status, 200);
  });

  it('rejects holidays, blocked intervals, and past/in-progress slots', async () => {
    const holidayDate = getFutureDateStr(7);
    await getPool().execute(
      `INSERT INTO venue_holidays (id, venue_id, holiday_date, reason) VALUES ('hol_1', 'venue_sidsar_arena', ?, 'Annual Maintenance')`,
      [holidayDate]
    );

    const availHol = await request(app).get(
      `/api/bookings/availability?venueId=venue_sidsar_arena&courtId=court_sidsar_cricket_1&date=${holidayDate}`
    );
    assert.equal(availHol.status, 200);
    assert.equal(availHol.body.isHoliday, true);
    assert.ok(availHol.body.slots.every((s) => s.status === 'HOLIDAY'));

    const prepHol = await request(app)
      .post('/api/bookings/prepare-payment')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        venueId: 'venue_sidsar_arena',
        courtId: 'court_sidsar_cricket_1',
        date: holidayDate,
        startTime: '06:00 PM',
        durationMinutes: 60,
      });
    assert.equal(prepHol.status, 409);
    assert.equal(prepHol.body.code, 'VENUE_HOLIDAY');

    // Blocked interval
    const blockDate = getFutureDateStr(8);
    await getPool().execute(
      `INSERT INTO venue_blocked_intervals (id, venue_id, court_id, block_date, start_time, end_time, start_minute, end_minute, reason)
       VALUES ('blk_1', 'venue_sidsar_arena', 'court_sidsar_cricket_1', ?, '05:00 PM', '07:00 PM', 1020, 1140, 'Tournament')`,
      [blockDate]
    );

    const prepBlk = await request(app)
      .post('/api/bookings/prepare-payment')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        venueId: 'venue_sidsar_arena',
        courtId: 'court_sidsar_cricket_1',
        date: blockDate,
        startTime: '05:30 PM',
        durationMinutes: 60,
      });
    assert.equal(prepBlk.status, 409);
    assert.equal(prepBlk.body.code, 'SLOT_BLOCKED');

    // Past wall-clock slot
    const todayIst = utcMsToLocalDateMinutes(Date.now() - 24 * 60 * 60 * 1000, 330).dateStr;
    const prepPast = await request(app)
      .post('/api/bookings/prepare-payment')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        venueId: 'venue_sidsar_arena',
        courtId: 'court_sidsar_cricket_1',
        date: todayIst,
        startTime: '06:00 PM',
        durationMinutes: 60,
      });
    assert.equal(prepPast.status, 400);
    assert.equal(prepPast.body.code, 'PAST_SLOT');
  });
});
