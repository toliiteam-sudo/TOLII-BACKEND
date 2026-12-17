const { parseJsonField } = require('../../utils/json');

async function evaluateCouponRow(connOrPool, coupon, { userId, venueId, sportName, amountPaise }) {
  const now = Date.now();
  let isEligible = true;
  let ineligibilityReason = null;

  if (!coupon.is_active) {
    isEligible = false;
    ineligibilityReason = 'Coupon is inactive';
  } else if (coupon.starts_at && new Date(coupon.starts_at).getTime() > now) {
    isEligible = false;
    ineligibilityReason = 'Coupon is not active yet';
  } else if (coupon.expires_at && new Date(coupon.expires_at).getTime() < now) {
    isEligible = false;
    ineligibilityReason = 'Coupon has expired';
  } else if (coupon.max_total_uses !== null && coupon.current_total_uses >= coupon.max_total_uses) {
    isEligible = false;
    ineligibilityReason = 'Coupon usage limit has been reached';
  }

  if (isEligible) {
    const allowedVenues = parseJsonField(coupon.applicable_venue_ids, null);
    if (Array.isArray(allowedVenues) && allowedVenues.length > 0 && venueId) {
      if (!allowedVenues.includes(venueId)) {
        isEligible = false;
        ineligibilityReason = 'Coupon is not valid for this venue';
      }
    }
  }

  if (isEligible) {
    const allowedSports = parseJsonField(coupon.applicable_sports, null);
    if (Array.isArray(allowedSports) && allowedSports.length > 0 && sportName) {
      const normalizedSport = String(sportName).trim().toLowerCase();
      const matches = allowedSports.some((s) => String(s).trim().toLowerCase() === normalizedSport);
      if (!matches) {
        isEligible = false;
        ineligibilityReason = `Coupon is only valid for ${allowedSports.join(', ')}`;
      }
    }
  }

  if (isEligible && userId) {
    const [[usage]] = await connOrPool.execute(
      'SELECT COUNT(*) AS cnt FROM coupon_redemptions WHERE user_id = ? AND coupon_code = ?',
      [userId, coupon.code]
    );
    if (Number(usage.cnt || 0) >= coupon.max_uses_per_user) {
      isEligible = false;
      ineligibilityReason = 'You have already reached the maximum usage limit for this coupon';
    }
  }

  const numericAmount = Number(amountPaise || 0);
  if (isEligible && numericAmount < coupon.min_booking_paise) {
    isEligible = false;
    ineligibilityReason = `Minimum booking amount of ₹${Math.round(coupon.min_booking_paise / 100)} required`;
  }

  let discountPaise = 0;
  if (isEligible && numericAmount > 0) {
    if (coupon.discount_type === 'FIXED_PAISE') {
      discountPaise = coupon.discount_value;
    } else if (coupon.discount_type === 'PERCENTAGE') {
      discountPaise = Math.floor((numericAmount * coupon.discount_value) / 100);
    }
    if (coupon.max_discount_paise > 0) {
      discountPaise = Math.min(discountPaise, coupon.max_discount_paise);
    }
    discountPaise = Math.min(discountPaise, numericAmount);
  }

  const finalPayablePaise = Math.max(0, numericAmount - discountPaise);

  return {
    code: coupon.code,
    title: coupon.title,
    description: coupon.description,
    discountType: coupon.discount_type,
    discountValue: coupon.discount_value,
    minBookingPaise: coupon.min_booking_paise,
    maxDiscountPaise: coupon.max_discount_paise,
    isEligible,
    discountPaise,
    discountRupees: Number((discountPaise / 100).toFixed(2)),
    finalPayablePaise,
    ineligibilityReason,
  };
}

async function evaluateCouponByCode(connOrPool, code, context, lockForUpdate = false) {
  const normalized = String(code || '').trim().toUpperCase();
  const sql = `SELECT * FROM coupons WHERE code = ? LIMIT 1${lockForUpdate ? ' FOR UPDATE' : ''}`;
  const [rows] = await connOrPool.execute(sql, [normalized]);
  if (rows.length === 0) {
    return null;
  }
  return evaluateCouponRow(connOrPool, rows[0], context);
}

module.exports = {
  evaluateCouponRow,
  evaluateCouponByCode,
};
