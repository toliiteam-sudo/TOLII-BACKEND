const crypto = require('crypto');
const express = require('express');
const { z } = require('zod');
const { v4: uuidv4 } = require('uuid');
const { env } = require('../../config/env');
const { getPool, withTransaction } = require('../../config/db');
const { optionalJwt } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { asyncHandler } = require('../../middleware/errorHandler');

const router = express.Router();

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getAvailabilityState(activity, nowMs = Date.now()) {
  if (!activity) return 'NOT_FOUND';
  if (activity.is_private) return 'PRIVATE_RESTRICTED';
  if (activity.status === 'cancelled') return 'CANCELLED';
  if (activity.status === 'completed') return 'COMPLETED';
  if (activity.status === 'expired' || Number(activity.end_timestamp_ms) <= nowMs) return 'EXPIRED';
  if (activity.joined_players >= activity.total_players) return 'FULL';
  if (activity.is_invite_only) return 'INVITE_ONLY';
  return 'OPEN';
}

router.get('/.well-known/assetlinks.json', (_req, res) => {
  const fingerprints = String(env.ANDROID_CERT_SHA256_LIST || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  res.type('application/json').json([
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: 'com.tolli.app',
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ]);
});

function aasaHandler(_req, res) {
  const appId = env.APPLE_TEAM_ID ? `${env.APPLE_TEAM_ID}.com.tolli.app` : 'TEAM_ID.com.tolli.app';
  res.type('application/json').json({
    applinks: {
      apps: [],
      details: [
        {
          appID: appId,
          paths: ['/activity/*'],
        },
      ],
    },
  });
}

router.get('/.well-known/apple-app-site-association', aasaHandler);
router.get('/apple-app-site-association', aasaHandler);

router.get(
  '/api/activities/:activityId/public',
  asyncHandler(async (req, res) => {
    const pool = getPool();
    const [rows] = await pool.execute('SELECT * FROM activities WHERE id = ? LIMIT 1', [
      req.params.activityId,
    ]);

    if (rows.length === 0) {
      return res.status(404).json({
        success: false,
        availabilityState: 'NOT_FOUND',
        message: 'Activity not found',
      });
    }

    const a = rows[0];
    const availabilityState = getAvailabilityState(a);

    if (availabilityState === 'PRIVATE_RESTRICTED') {
      return res.json({
        success: true,
        availabilityState: 'PRIVATE_RESTRICTED',
        activity: {
          id: a.id,
          isPrivate: true,
        },
      });
    }

    const [hostRows] = await pool.execute(
      'SELECT first_name, last_name, username FROM users WHERE id = ? LIMIT 1',
      [a.host_id]
    );
    const hostDisplayName =
      hostRows.length > 0
        ? `${hostRows[0].first_name || ''} ${hostRows[0].last_name || ''}`.trim() ||
          hostRows[0].username ||
          'Host'
        : 'Host';

    return res.json({
      success: true,
      availabilityState,
      activity: {
        id: a.id,
        title: a.title,
        subtitle: a.subtitle,
        sportCategory: a.sport_category,
        skillLevel: a.skill_level,
        joinedPlayers: a.joined_players,
        totalPlayers: a.total_players,
        pricePerPerson: a.price_per_person,
        venueName: a.venue_name,
        venueLocation: a.venue_location,
        city: a.city,
        startTimestampMs: Number(a.start_timestamp_ms),
        endTimestampMs: Number(a.end_timestamp_ms),
        durationMinutes: a.duration_minutes,
        status: a.status,
        isInviteOnly: Boolean(a.is_invite_only),
        hostDisplayName,
      },
    });
  })
);

router.post(
  '/api/activities/:activityId/share-events',
  optionalJwt,
  validate({
    body: z.object({
      eventType: z.enum(['link_opened', 'login_completed', 'join_initiated', 'join_succeeded']),
      visitorId: z.string().max(120).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const activityId = req.params.activityId;
    const { eventType, visitorId } = req.body;
    const rawVisitor = visitorId || req.user?.id || `${req.ip}:${req.headers['user-agent'] || ''}`;
    const visitorHash = crypto.createHash('sha256').update(String(rawVisitor)).digest('hex').slice(0, 24);

    const recorded = await withTransaction(async (conn) => {
      const [act] = await conn.execute('SELECT id FROM activities WHERE id = ? LIMIT 1', [activityId]);
      if (act.length === 0) return false;

      const [ins] = await conn.execute(
        `INSERT IGNORE INTO activity_share_events (id, activity_id, event_type, user_id, visitor_hash)
         VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), activityId, eventType, req.user?.id || null, visitorHash]
      );
      if (ins.affectedRows === 0) return false;

      const col =
        eventType === 'link_opened'
          ? 'link_opened_count'
          : eventType === 'join_initiated'
          ? 'join_initiated_count'
          : eventType === 'join_succeeded'
          ? 'join_succeeded_count'
          : null;

      if (col) {
        await conn.execute(
          `INSERT INTO activity_share_metrics (activity_id, ${col})
           VALUES (?, 1)
           ON DUPLICATE KEY UPDATE ${col} = ${col} + 1`,
          [activityId]
        );
      }
      return true;
    });

    res.json({ success: true, recorded });
  })
);

router.get(
  '/activity/:activityId',
  asyncHandler(async (req, res) => {
    const activityId = req.params.activityId;
    const [rows] = await getPool().execute('SELECT * FROM activities WHERE id = ? LIMIT 1', [activityId]);
    const a = rows[0] || null;
    const state = getAvailabilityState(a);

    const origin = env.PUBLIC_WEB_ORIGIN.replace(/\/+$/, '');
    const host = origin.replace(/^https?:\/\//i, '');
    const universalUrl = `${origin}/activity/${encodeURIComponent(activityId)}`;
    const customSchemeUrl = `tolii://activity/${encodeURIComponent(activityId)}`;
    const androidIntentUrl = `intent://${host}/activity/${encodeURIComponent(activityId)}#Intent;scheme=https;package=com.tolli.app;end`;

    const ogTitle =
      state === 'NOT_FOUND'
        ? 'Activity Not Found | TOLII'
        : state === 'PRIVATE_RESTRICTED'
        ? 'Private Activity | TOLII'
        : `${a.title} | TOLII`;
    const ogDescription =
      a && state !== 'PRIVATE_RESTRICTED'
        ? `${a.sport_category} in ${a.city} · ${a.joined_players}/${a.total_players} players joined`
        : 'Join games, book venues, and connect with local players on TOLII.';

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(ogTitle)}</title>
  <meta property="og:title" content="${escapeHtml(ogTitle)}" />
  <meta property="og:description" content="${escapeHtml(ogDescription)}" />
  <meta property="og:type" content="website" />
  <meta property="og:url" content="${escapeHtml(universalUrl)}" />
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 24px; display: flex; justify-content: center; align-items: center; min-height: 100vh; }
    .card { background: #fff; border-radius: 16px; padding: 28px; max-width: 440px; width: 100%; box-shadow: 0 10px 30px rgba(15,23,42,0.08); }
    .badge { display: inline-block; background: #eff6ff; color: #063e9e; font-size: 12px; font-weight: 700; padding: 4px 10px; border-radius: 999px; margin-bottom: 12px; }
    h1 { margin: 0 0 8px; font-size: 22px; }
    p { margin: 0 0 20px; color: #475569; line-height: 1.5; }
    .btn { display: block; text-align: center; background: #063e9e; color: #fff; text-decoration: none; font-weight: 600; padding: 14px 18px; border-radius: 12px; margin-bottom: 10px; }
    .btn-sec { display: block; text-align: center; background: #f1f5f9; color: #0f172a; text-decoration: none; font-weight: 600; padding: 12px 18px; border-radius: 12px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">TOLII · ${escapeHtml(state)}</div>
    <h1>${escapeHtml(ogTitle)}</h1>
    <p>${escapeHtml(ogDescription)}</p>
    <a class="btn" href="${escapeHtml(customSchemeUrl)}">Open in TOLII App</a>
    <a class="btn-sec" href="${escapeHtml(androidIntentUrl)}">Open on Android</a>
  </div>
</body>
</html>`;

    res.status(state === 'NOT_FOUND' ? 404 : 200).type('html').send(html);
  })
);

module.exports = router;
