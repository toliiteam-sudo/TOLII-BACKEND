const { z } = require('zod');
const { parseJsonField, toIsoOrNull } = require('../../utils/json');

const OUTING_KINDS = ['place', 'activity'];

const safeHttpUrl = z
  .string()
  .max(512)
  .refine(
    (val) => {
      try {
        const u = new URL(val);
        return u.protocol === 'https:' || u.protocol === 'http:';
      } catch {
        return false;
      }
    },
    { message: 'URL must use http:// or https://' }
  );

const optionalCoverUrl = z.union([safeHttpUrl, z.literal('')]);

function slugifyOutingName(name) {
  return String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

function serializeOuting(row, extra = {}) {
  return {
    id: row.id,
    slug: row.slug || null,
    name: row.name,
    category: row.category,
    kind: row.kind || 'place',
    shortDescription: row.short_description || '',
    description: row.description || '',
    city: row.city,
    area: row.area || '',
    address: row.address,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    coverImageUrl: row.cover_image_url || '',
    galleryUrls: parseJsonField(row.gallery_urls, []),
    thingsToDo: parseJsonField(row.things_to_do, []),
    facilities: parseJsonField(row.facilities, []),
    bestTimeToVisit: row.best_time_to_visit || '',
    rating: Number(row.rating || 0),
    reviewCount: Number(row.review_count || 0),
    distanceKm:
      row.distance_km !== undefined && row.distance_km !== null
        ? Number(Number(row.distance_km).toFixed(2))
        : null,
    upcomingActivityCount: Number(
      extra.upcomingActivityCount ?? row.upcoming_activity_count ?? 0
    ),
    isFeatured: Boolean(row.is_featured),
    isActive: Boolean(row.is_active),
    createdAt: toIsoOrNull(row.created_at),
    updatedAt: toIsoOrNull(row.updated_at),
  };
}

function serializeOutingReview(row) {
  const fullName = `${row.user_first_name || ''} ${row.user_last_name || ''}`.trim();
  return {
    id: row.id,
    outingId: row.outing_id,
    userId: row.user_id || null,
    userName: fullName || row.user_username || row.user_name || 'TOLII Explorer',
    userPhotoUrl: row.user_photo_url || null,
    rating: Number(row.rating),
    comment: row.comment,
    createdAt: toIsoOrNull(row.created_at),
  };
}

async function countUpcomingActivitiesByOuting(connOrPool, outingRows) {
  const counts = new Map();
  if (!outingRows || outingRows.length === 0) return counts;

  const nowMs = Date.now();
  const [actRows] = await connOrPool.execute(
    `SELECT id, venue_id, venue_name, venue_location, subtitle, title
     FROM activities
     WHERE status IN ('scheduled', 'live')
       AND end_timestamp_ms > ?
       AND is_private = 0`,
    [nowMs]
  );

  for (const outing of outingRows) {
    const outingId = outing.id;
    const outingName = String(outing.name || '').trim().toLowerCase();
    const outingArea = String(outing.area || '').trim().toLowerCase();
    let count = 0;

    for (const act of actRows) {
      if (act.venue_id && act.venue_id === outingId) {
        count += 1;
        continue;
      }
      const loc = String(act.venue_name || act.venue_location || act.subtitle || '').toLowerCase();
      const title = String(act.title || '').toLowerCase();
      if (
        (outingName && (loc.includes(outingName) || title.includes(outingName))) ||
        (outingArea && loc.includes(outingArea))
      ) {
        count += 1;
      }
    }
    counts.set(outingId, count);
  }

  return counts;
}

async function recomputeOutingRatingTx(conn, outingId) {
  const [[agg]] = await conn.execute(
    `SELECT COUNT(*) AS cnt, COALESCE(AVG(rating), 0) AS avg_rating
     FROM outing_reviews
     WHERE outing_id = ?`,
    [outingId]
  );
  const count = Number(agg.cnt || 0);
  const avg = count > 0 ? Number(Number(agg.avg_rating).toFixed(2)) : 0;
  await conn.execute(
    'UPDATE outing_places SET rating = ?, review_count = ? WHERE id = ?',
    [avg, count, outingId]
  );
  return { rating: avg, reviewCount: count };
}

module.exports = {
  OUTING_KINDS,
  safeHttpUrl,
  optionalCoverUrl,
  slugifyOutingName,
  serializeOuting,
  serializeOutingReview,
  countUpcomingActivitiesByOuting,
  recomputeOutingRatingTx,
};
