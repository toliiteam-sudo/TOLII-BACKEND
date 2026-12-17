const express = require('express');
const { getPool } = require('../../config/db');
const { asyncHandler } = require('../../middleware/errorHandler');
const { parseJsonField } = require('../../utils/json');

const router = express.Router();

router.get(
  '/config',
  asyncHandler(async (_req, res) => {
    const [rows] = await getPool().execute(
      'SELECT config_key, config_value FROM app_configs'
    );
    const configs = {};
    for (const r of rows) {
      configs[r.config_key] = parseJsonField(r.config_value, {});
    }
    res.json({
      success: true,
      config: configs.app_settings || {
        minSupportedVersion: '1.0.0',
        latestVersion: '1.0.0',
        forceUpdate: false,
        maintenanceMode: false,
        supportEmail: 'support@tolii.app',
        razorpayMode: 'test',
      },
      configs,
    });
  })
);

router.get(
  '/catalog/sports',
  asyncHandler(async (_req, res) => {
    const [rows] = await getPool().execute(
      `SELECT id, slug, name, icon_key, icon_url, bg_hex, is_explore_category, is_venue_sport, is_interest_option, sort_order
       FROM sports_categories
       WHERE is_active = 1
       ORDER BY sort_order ASC, name ASC`
    );

    const all = rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      iconKey: r.icon_key,
      iconUrl: r.icon_url,
      bgHex: r.bg_hex,
      isExploreCategory: Boolean(r.is_explore_category),
      isVenueSport: Boolean(r.is_venue_sport),
      isInterestOption: Boolean(r.is_interest_option),
      sortOrder: r.sort_order,
    }));

    res.json({
      success: true,
      exploreCategories: all.filter((s) => s.isExploreCategory),
      venueSports: all.filter((s) => s.isVenueSport),
      interestOptions: all.filter((s) => s.isInterestOption),
      sports: all,
    });
  })
);

router.get(
  '/catalog/banners',
  asyncHandler(async (_req, res) => {
    const [rows] = await getPool().execute(
      `SELECT id, badge, title, subtitle, gradient_start_hex, gradient_end_hex, image_key, image_url, cta_route, sort_order
       FROM banners
       WHERE is_active = 1
         AND (starts_at IS NULL OR starts_at <= CURRENT_TIMESTAMP(3))
         AND (ends_at IS NULL OR ends_at >= CURRENT_TIMESTAMP(3))
       ORDER BY sort_order ASC, created_at DESC`
    );

    res.json({
      success: true,
      banners: rows.map((b) => ({
        id: b.id,
        badge: b.badge,
        title: b.title,
        subtitle: b.subtitle,
        gradientStartHex: b.gradient_start_hex,
        gradientEndHex: b.gradient_end_hex,
        imageKey: b.image_key,
        imageUrl: b.image_url,
        ctaRoute: b.cta_route,
        sortOrder: b.sort_order,
      })),
    });
  })
);

module.exports = router;
