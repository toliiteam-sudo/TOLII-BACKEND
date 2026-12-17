const express = require('express');
const { getPool } = require('../../config/db');
const { AppError, asyncHandler } = require('../../middleware/errorHandler');
const { parseJsonField } = require('../../utils/json');

const router = express.Router();

function mapCourt(c) {
  return {
    id: c.id,
    venueId: c.venue_id,
    name: c.name,
    sportName: c.sport_name,
    capacity: c.capacity,
    surfaceType: c.surface_type,
    hourlyRatePaise: c.hourly_rate_paise,
    minBookingMinutes: c.min_booking_minutes,
    pricingPeriods: parseJsonField(c.pricing_periods_json, null),
    isActive: Boolean(c.is_active),
  };
}

function mapVenue(v, courts = []) {
  return {
    id: v.id,
    name: v.name,
    address: v.address,
    city: v.city,
    latitude: Number(v.latitude),
    longitude: Number(v.longitude),
    distanceKm: v.distance_km !== undefined && v.distance_km !== null ? Number(Number(v.distance_km).toFixed(2)) : null,
    rating: Number(v.rating),
    reviewsCount: v.reviews_count,
    supportedSports: parseJsonField(v.supported_sports, []),
    imageUrls: parseJsonField(v.image_urls, []),
    facilities: parseJsonField(v.facilities, []),
    operatingHours: v.operating_hours,
    openMinute: v.open_minute,
    closeMinute: v.close_minute,
    rules: parseJsonField(v.rules, []),
    cancellationPolicy: v.cancellation_policy,
    startingPricePaise: v.starting_price_paise,
    timezone: v.timezone,
    utcOffsetMinutes: v.utc_offset_minutes,
    isPopular: Boolean(v.is_popular),
    courts,
  };
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { city, sport, search, lat, lng, filter, sort, limit } = req.query;
    const hasCoords = lat !== undefined && lng !== undefined && !Number.isNaN(Number(lat)) && !Number.isNaN(Number(lng));
    const userLat = hasCoords ? Number(lat) : null;
    const userLng = hasCoords ? Number(lng) : null;

    const params = [];
    let distanceExpr = 'NULL AS distance_km';
    if (hasCoords) {
      distanceExpr = `(6371 * ACOS(LEAST(1.0, GREATEST(-1.0, COS(RADIANS(?)) * COS(RADIANS(v.latitude)) * COS(RADIANS(v.longitude) - RADIANS(?)) + SIN(RADIANS(?)) * SIN(RADIANS(v.latitude)))))) AS distance_km`;
      params.push(userLat, userLng, userLat);
    }

    const where = ['v.is_active = 1'];
    if (city && String(city).trim() && String(city).trim().toLowerCase() !== 'all') {
      where.push('LOWER(v.city) = LOWER(?)');
      params.push(String(city).trim());
    }
    if (sport && String(sport).trim() && String(sport).trim().toLowerCase() !== 'all') {
      where.push('JSON_SEARCH(LOWER(CAST(v.supported_sports AS CHAR)), "one", LOWER(?)) IS NOT NULL');
      params.push(String(sport).trim());
    }
    if (search && String(search).trim()) {
      const q = `%${String(search).trim().toLowerCase()}%`;
      where.push('(LOWER(v.name) LIKE ? OR LOWER(v.address) LIKE ? OR LOWER(v.city) LIKE ?)');
      params.push(q, q, q);
    }
    if (filter && String(filter).toLowerCase() === 'popular') {
      where.push('v.is_popular = 1');
    }

    let orderBy = 'v.is_popular DESC, v.rating DESC, v.name ASC';
    const filterNorm = String(filter || '').toLowerCase();
    const sortNorm = String(sort || '').toLowerCase();
    if ((sortNorm === 'nearby' || filterNorm === 'nearby') && hasCoords) {
      orderBy = 'distance_km ASC, v.rating DESC';
    } else if (sortNorm === 'top_rated' || filterNorm === 'top rated') {
      orderBy = 'v.rating DESC, v.reviews_count DESC';
    } else if (sortNorm === 'popular' || filterNorm === 'popular') {
      orderBy = 'v.is_popular DESC, v.reviews_count DESC, v.rating DESC';
    } else if (hasCoords) {
      orderBy = 'distance_km ASC, v.is_popular DESC, v.rating DESC';
    }

    const maxRows = Math.min(100, Math.max(1, parseInt(limit || '50', 10) || 50));
    const sql = `
      SELECT v.*, ${distanceExpr}
      FROM venues v
      WHERE ${where.join(' AND ')}
      ORDER BY ${orderBy}
      LIMIT ${maxRows}
    `;

    const pool = getPool();
    const [venueRows] = await pool.execute(sql, params);

    if (venueRows.length === 0) {
      return res.json({ success: true, venues: [] });
    }

    const venueIds = venueRows.map((v) => v.id);
    const placeholders = venueIds.map(() => '?').join(',');
    const [courtRows] = await pool.execute(
      `SELECT * FROM venue_courts WHERE venue_id IN (${placeholders}) AND is_active = 1 ORDER BY hourly_rate_paise ASC`,
      venueIds
    );

    const courtsByVenue = new Map();
    for (const c of courtRows) {
      if (!courtsByVenue.has(c.venue_id)) courtsByVenue.set(c.venue_id, []);
      courtsByVenue.get(c.venue_id).push(mapCourt(c));
    }

    const venues = venueRows
      .filter((v) => filterNorm !== 'bookable' || (courtsByVenue.get(v.id) || []).length > 0)
      .map((v) => mapVenue(v, courtsByVenue.get(v.id) || []));

    res.json({ success: true, venues });
  })
);

router.get(
  '/:venueId',
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const [rows] = await pool.execute('SELECT * FROM venues WHERE id = ? AND is_active = 1 LIMIT 1', [
      req.params.venueId,
    ]);
    if (rows.length === 0) {
      throw new AppError(404, 'VENUE_NOT_FOUND', 'Venue not found');
    }
    const [courts] = await pool.execute(
      'SELECT * FROM venue_courts WHERE venue_id = ? AND is_active = 1 ORDER BY hourly_rate_paise ASC',
      [req.params.venueId]
    );
    res.json({
      success: true,
      venue: mapVenue(rows[0], courts.map(mapCourt)),
    });
  })
);

module.exports = router;
