const crypto = require('crypto');
const { z } = require('zod');
const { parseJsonField, toIsoOrNull } = require('../../utils/json');

const CAFE_MENU_CATEGORIES = [
  'coffee',
  'tea',
  'cold_drinks',
  'snacks',
  'pizza_burgers',
  'desserts',
  'meals',
  'special_items',
];

const CAFE_OFFER_TYPES = [
  'percent_off',
  'flat_off',
  'bogo',
  'freebie',
  'paid_voucher',
];

const CAFE_COUPON_STATUSES = [
  'PENDING_PAYMENT',
  'ACTIVE',
  'REDEEMED',
  'EXPIRED',
  'CANCELLED',
  'REFUNDED',
];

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

function slugifyCafeName(name) {
  return String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

function generateRedemptionCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    out += chars[bytes[i] % chars.length];
  }
  return `TOLI-${out.slice(0, 4)}-${out.slice(4)}`;
}

function buildQrPayload(couponId, redemptionCode) {
  return `tolii://cafe-coupon/${couponId}/${redemptionCode}`;
}

function computeOfferBadge(offer) {
  if (offer.offerBadge && String(offer.offerBadge).trim()) {
    return String(offer.offerBadge).trim();
  }
  switch (offer.offerType) {
    case 'percent_off':
      return offer.discountPercent ? `${offer.discountPercent}% OFF` : 'OFFER';
    case 'flat_off':
      return offer.discountFlatPaise
        ? `₹${Math.round(offer.discountFlatPaise / 100)} OFF`
        : 'FLAT OFF';
    case 'bogo':
      return 'BOGO';
    case 'freebie':
      return 'FREEBIE';
    case 'paid_voucher':
      return offer.pricePaise
        ? `₹${Math.round(offer.pricePaise / 100)} VOUCHER`
        : 'VOUCHER';
    default:
      return 'OFFER';
  }
}

function serializeCafe(c, extra = {}) {
  const galleryUrls = parseJsonField(c.gallery_urls, []);
  const facilities = parseJsonField(c.facilities, []);
  const tags = parseJsonField(c.tags, []);
  const distanceKm =
    c.distance_km !== undefined && c.distance_km !== null
      ? Number(Number(c.distance_km).toFixed(2))
      : null;

  return {
    id: c.id,
    slug: c.slug,
    name: c.name,
    category: c.category,
    shortDescription: c.short_description || '',
    about: c.about || '',
    city: c.city,
    area: c.area || '',
    address: c.address,
    latitude: Number(c.latitude),
    longitude: Number(c.longitude),
    distanceKm,
    openingHours: c.opening_hours || '',
    isOpenNow: Boolean(c.is_open_now),
    phone: c.phone || null,
    email: c.email || null,
    instagramHandle: c.instagram_handle || null,
    website: c.website || null,
    averageCostForTwoRupees: Number(c.average_cost_for_two_rupees || 0),
    facilities: Array.isArray(facilities) ? facilities : [],
    tags: Array.isArray(tags) ? tags : [],
    coverImageUrl: c.cover_image_url || null,
    galleryUrls: Array.isArray(galleryUrls) ? galleryUrls : [],
    rating: Number(c.rating || 0),
    reviewCount: Number(c.review_count || 0),
    activeOfferCount:
      extra.activeOfferCount !== undefined
        ? Number(extra.activeOfferCount)
        : Number(c.active_offer_count || 0),
    topOfferBadge:
      extra.topOfferBadge !== undefined
        ? extra.topOfferBadge
        : c.top_offer_badge || null,
    isVerified: Boolean(c.is_verified),
    isFeatured: Boolean(c.is_featured),
    isActive: Boolean(c.is_active),
    createdAt: toIsoOrNull(c.created_at),
    updatedAt: toIsoOrNull(c.updated_at),
  };
}

function serializeMenuItem(m) {
  return {
    id: m.id,
    cafeId: m.cafe_id,
    name: m.name,
    description: m.description || '',
    category: m.category,
    pricePaise: Number(m.price_paise || 0),
    discountedPricePaise:
      m.discounted_price_paise !== null && m.discounted_price_paise !== undefined
        ? Number(m.discounted_price_paise)
        : null,
    offerLabel: m.offer_label || null,
    imageUrl: m.image_url || null,
    isVeg: Boolean(m.is_veg),
    isAvailable: Boolean(m.is_available),
    isBestseller: Boolean(m.is_bestseller),
    displayOrder: Number(m.display_order || 0),
    createdAt: toIsoOrNull(m.created_at),
    updatedAt: toIsoOrNull(m.updated_at),
  };
}

function serializeOffer(o) {
  return {
    id: o.id,
    cafeId: o.cafe_id,
    title: o.title,
    description: o.description || '',
    offerType: o.offer_type,
    offerBadge: o.offer_badge || '',
    discountPercent:
      o.discount_percent !== null && o.discount_percent !== undefined
        ? Number(o.discount_percent)
        : null,
    discountFlatPaise:
      o.discount_flat_paise !== null && o.discount_flat_paise !== undefined
        ? Number(o.discount_flat_paise)
        : null,
    pricePaise: Number(o.price_paise || 0),
    minSpendPaise: Number(o.min_spend_paise || 0),
    maxDiscountPaise: Number(o.max_discount_paise || 0),
    isFreeClaim: Boolean(o.is_free_claim),
    totalLimit:
      o.total_limit !== null && o.total_limit !== undefined
        ? Number(o.total_limit)
        : null,
    claimedCount: Number(o.claimed_count || 0),
    perUserLimit: Number(o.per_user_limit || 1),
    startsAt: toIsoOrNull(o.starts_at),
    expiresAt: toIsoOrNull(o.expires_at),
    termsAndConditions: o.terms_and_conditions || '',
    isActive: Boolean(o.is_active),
    createdAt: toIsoOrNull(o.created_at),
    updatedAt: toIsoOrNull(o.updated_at),
  };
}

function serializeCoupon(c) {
  const out = {
    id: c.id,
    cafeId: c.cafe_id,
    offerId: c.offer_id,
    userId: c.user_id,
    redemptionCode: c.redemption_code,
    qrPayload: c.qr_payload,
    status: c.status,
    amountPaidPaise: Number(c.amount_paid_paise || 0),
    currency: c.currency || 'INR',
    razorpayOrderId: c.razorpay_order_id || null,
    razorpayPaymentId: c.razorpay_payment_id || null,
    cafeName: c.cafe_name_snapshot || c.cafe_name || '',
    offerTitle: c.offer_title_snapshot || c.offer_title || '',
    offerBadge: c.offer_badge_snapshot || c.offer_badge || '',
    termsAndConditions: c.terms_snapshot || c.terms_and_conditions || '',
    claimedAt: toIsoOrNull(c.claimed_at),
    expiresAt: toIsoOrNull(c.expires_at),
    redeemedAt: toIsoOrNull(c.redeemed_at),
    redeemedByUserId: c.redeemed_by_user_id || null,
    createdAt: toIsoOrNull(c.created_at),
    updatedAt: toIsoOrNull(c.updated_at),
  };
  if (c.user_email !== undefined) out.userEmail = c.user_email;
  if (c.user_first_name !== undefined || c.user_last_name !== undefined) {
    out.userName =
      `${c.user_first_name || ''} ${c.user_last_name || ''}`.trim() ||
      c.user_email ||
      c.user_id;
  }
  return out;
}

function serializeReview(r) {
  return {
    id: r.id,
    cafeId: r.cafe_id,
    userId: r.user_id,
    userName:
      `${r.user_first_name || ''} ${r.user_last_name || ''}`.trim() ||
      r.user_username ||
      'Tolii User',
    userPhotoUrl: r.user_photo_url || null,
    rating: Number(r.rating),
    comment: r.comment || '',
    createdAt: toIsoOrNull(r.created_at),
    updatedAt: toIsoOrNull(r.updated_at),
  };
}

function serializeStaff(s) {
  return {
    id: s.id,
    cafeId: s.cafe_id,
    userId: s.user_id,
    role: s.role,
    isActive: Boolean(s.is_active),
    userEmail: s.user_email || null,
    userName:
      `${s.user_first_name || ''} ${s.user_last_name || ''}`.trim() ||
      s.user_email ||
      s.user_id,
    createdAt: toIsoOrNull(s.created_at),
  };
}

async function recomputeCafeRatingTx(conn, cafeId) {
  const [[agg]] = await conn.execute(
    'SELECT COUNT(*) AS cnt, COALESCE(AVG(rating), 0) AS avg_rating FROM cafe_reviews WHERE cafe_id = ?',
    [cafeId]
  );
  const rating = Number(Number(agg.avg_rating || 0).toFixed(2));
  const reviewCount = Number(agg.cnt || 0);
  await conn.execute(
    'UPDATE cafes SET rating = ?, review_count = ? WHERE id = ?',
    [rating, reviewCount, cafeId]
  );
  return { rating, reviewCount };
}

async function activateCafeCouponTx(conn, coupon, razorpayPaymentId) {
  if (coupon.status === 'ACTIVE' || coupon.status === 'REDEEMED') {
    return { coupon, alreadyActive: true };
  }
  await conn.execute(
    `UPDATE cafe_coupons
     SET status = 'ACTIVE',
         razorpay_payment_id = COALESCE(razorpay_payment_id, ?)
     WHERE id = ?`,
    [razorpayPaymentId || null, coupon.id]
  );
  await conn.execute(
    'UPDATE cafe_offers SET claimed_count = claimed_count + 1 WHERE id = ?',
    [coupon.offer_id]
  );
  const [updated] = await conn.execute('SELECT * FROM cafe_coupons WHERE id = ?', [coupon.id]);
  return { coupon: updated[0], alreadyActive: false };
}

async function reconcileCafeWebhookTx(conn, { orderId, paymentId, eventType, eventId }) {
  const [rows] = await conn.execute(
    'SELECT * FROM cafe_coupons WHERE razorpay_order_id = ? LIMIT 1 FOR UPDATE',
    [orderId]
  );
  if (rows.length === 0) {
    return null;
  }
  const coupon = rows[0];
  await conn.execute('UPDATE processed_webhooks SET booking_id = ? WHERE event_id = ?', [
    coupon.id,
    String(eventId).slice(0, 120),
  ]);

  if (eventType === 'payment.captured' || eventType === 'order.paid') {
    const res = await activateCafeCouponTx(conn, coupon, paymentId);
    return { duplicate: false, eventType, confirmed: !res.alreadyActive, cafeCoupon: res.coupon };
  }

  if (eventType === 'payment.failed') {
    if (coupon.status === 'PENDING_PAYMENT') {
      await conn.execute(
        `UPDATE cafe_coupons
         SET status = 'CANCELLED',
             razorpay_payment_id = COALESCE(razorpay_payment_id, ?)
         WHERE id = ?`,
        [paymentId || null, coupon.id]
      );
    }
    return { duplicate: false, eventType, cafeCoupon: coupon };
  }

  return { duplicate: false, eventType, cafeCoupon: coupon };
}

const menuItemBodySchema = z
  .object({
    name: z.string().min(1).max(140),
    description: z.string().max(500).optional().default(''),
    category: z.enum(CAFE_MENU_CATEGORIES).default('coffee'),
    pricePaise: z.number().int().min(0),
    discountedPricePaise: z.number().int().min(0).nullable().optional(),
    offerLabel: z.string().max(80).nullable().optional(),
    imageUrl: safeHttpUrl.nullable().optional(),
    isVeg: z.boolean().default(true),
    isAvailable: z.boolean().default(true),
    isBestseller: z.boolean().default(false),
    displayOrder: z.number().int().default(0),
  })
  .refine(
    (v) =>
      v.discountedPricePaise === null ||
      v.discountedPricePaise === undefined ||
      v.discountedPricePaise <= v.pricePaise,
    { message: 'discountedPricePaise cannot exceed pricePaise', path: ['discountedPricePaise'] }
  );

const offerBodySchema = z.object({
  title: z.string().min(2).max(160),
  description: z.string().max(500).optional().default(''),
  offerType: z.enum(CAFE_OFFER_TYPES).default('percent_off'),
  offerBadge: z.string().max(64).optional().default(''),
  discountPercent: z.number().int().min(1).max(100).nullable().optional(),
  discountFlatPaise: z.number().int().min(0).nullable().optional(),
  pricePaise: z.number().int().min(0).default(0),
  minSpendPaise: z.number().int().min(0).default(0),
  maxDiscountPaise: z.number().int().min(0).default(0),
  isFreeClaim: z.boolean().optional(),
  totalLimit: z.number().int().min(1).nullable().optional(),
  perUserLimit: z.number().int().min(1).default(1),
  startsAt: z.string().datetime().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  termsAndConditions: z.string().max(4000).optional().default(''),
  isActive: z.boolean().default(true),
});

module.exports = {
  CAFE_MENU_CATEGORIES,
  CAFE_OFFER_TYPES,
  CAFE_COUPON_STATUSES,
  safeHttpUrl,
  slugifyCafeName,
  generateRedemptionCode,
  buildQrPayload,
  computeOfferBadge,
  serializeCafe,
  serializeMenuItem,
  serializeOffer,
  serializeCoupon,
  serializeReview,
  serializeStaff,
  recomputeCafeRatingTx,
  activateCafeCouponTx,
  reconcileCafeWebhookTx,
  menuItemBodySchema,
  offerBodySchema,
};
