const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../../config/db');
const { env } = require('../../config/env');
const {
  createOrder,
  createRefund,
  verifyPaymentSignature,
  verifyWebhookSignature,
} = require('../../config/razorpay');
const { AppError } = require('../../middleware/errorHandler');
const { parseJsonField } = require('../../utils/json');
const {
  formatMinutes12h,
  parseTimeToMinutes,
  localDateMinutesToUtcMs,
} = require('../../utils/time');
const { evaluateCouponByCode } = require('../coupons/couponService');
const { sendNotification } = require('../notifications/notificationService');
const { reconcileCafeWebhookTx } = require('../cafes/cafeService');

const HOLD_DURATION_MS = 10 * 60 * 1000;

function serializeBooking(row) {
  return {
    id: row.id,
    userId: row.user_id,
    venueId: row.venue_id,
    courtId: row.court_id,
    slotId: row.slot_id,
    sportId: row.sport_id,
    sportName: row.sport_name,
    venueName: row.venue_name,
    venueAddress: row.venue_address,
    venueImageUrl: row.venue_image_url,
    venueLatitude: row.venue_latitude !== null ? Number(row.venue_latitude) : null,
    venueLongitude: row.venue_longitude !== null ? Number(row.venue_longitude) : null,
    courtName: row.court_name,
    bookingDate:
      row.booking_date instanceof Date
        ? row.booking_date.toISOString().slice(0, 10)
        : String(row.booking_date).slice(0, 10),
    startTime: row.start_time,
    endTime: row.end_time,
    startTimestampMs: Number(row.start_timestamp_ms),
    endTimestampMs: Number(row.end_timestamp_ms),
    durationMinutes: row.duration_minutes,
    amountPaise: row.amount_paise,
    discountPaise: row.discount_paise,
    feePaise: row.fee_paise,
    finalAmountPaise: row.final_amount_paise,
    currency: row.currency,
    bookingStatus: row.booking_status,
    paymentStatus: row.payment_status,
    razorpayOrderId: row.razorpay_order_id,
    razorpayPaymentId: row.razorpay_payment_id,
    appliedCouponCode: row.applied_coupon_code,
    holdExpiresAtMs: row.hold_expires_at_ms !== null ? Number(row.hold_expires_at_ms) : null,
    cancellationPolicySnapshot: row.cancellation_policy_snapshot,
    refundAmountPaise: row.refund_amount_paise,
    refundStatus: row.refund_status,
    createdGameId: row.created_game_id,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

function getSlotHalfHourPricePaise(court, minuteOfDay) {
  const periods = parseJsonField(court.pricing_periods_json, null);
  if (Array.isArray(periods)) {
    for (const p of periods) {
      if (minuteOfDay >= p.startMinute && minuteOfDay < p.endMinute && p.halfHourRatePaise) {
        return Number(p.halfHourRatePaise);
      }
    }
  }
  return Math.round(court.hourly_rate_paise / 2);
}

function calculateServerAmountPaise(court, startMinute, durationMinutes) {
  const periods = parseJsonField(court.pricing_periods_json, null);
  if (Array.isArray(periods) && periods.length > 0) {
    let sum = 0;
    for (let m = startMinute; m < startMinute + durationMinutes; m += 30) {
      sum += getSlotHalfHourPricePaise(court, m);
    }
    return sum;
  }
  return Math.round((court.hourly_rate_paise * durationMinutes) / 60);
}

async function getCourtAvailability({ venueId, courtId, date, nowMs = Date.now() }) {
  const pool = getPool();
  const [venues] = await pool.execute('SELECT * FROM venues WHERE id = ? AND is_active = 1 LIMIT 1', [
    venueId,
  ]);
  if (venues.length === 0) {
    throw new AppError(404, 'VENUE_NOT_FOUND', 'Venue not found');
  }
  const venue = venues[0];

  const [courts] = await pool.execute(
    'SELECT * FROM venue_courts WHERE id = ? AND venue_id = ? AND is_active = 1 LIMIT 1',
    [courtId, venueId]
  );
  if (courts.length === 0) {
    throw new AppError(404, 'COURT_NOT_FOUND', 'Court not found for this venue');
  }
  const court = courts[0];

  const [holidays] = await pool.execute(
    'SELECT reason FROM venue_holidays WHERE venue_id = ? AND holiday_date = ? LIMIT 1',
    [venueId, date]
  );
  const isHoliday = holidays.length > 0;
  const holidayReason = isHoliday ? holidays[0].reason : null;

  const [blocks] = await pool.execute(
    `SELECT start_minute, end_minute, reason
     FROM venue_blocked_intervals
     WHERE venue_id = ? AND block_date = ? AND (court_id IS NULL OR court_id = ?)`,
    [venueId, date, courtId]
  );

  const [activeBookings] = await pool.execute(
    `SELECT booking_status, start_timestamp_ms, end_timestamp_ms, hold_expires_at_ms
     FROM bookings
     WHERE court_id = ? AND booking_date = ?
       AND (booking_status IN ('CONFIRMED', 'COMPLETED')
            OR (booking_status IN ('HELD', 'PENDING') AND hold_expires_at_ms > ?))`,
    [courtId, date, nowMs]
  );

  const slots = [];
  for (let m = venue.open_minute; m + 30 <= venue.close_minute; m += 30) {
    const startMs = localDateMinutesToUtcMs(date, m, venue.utc_offset_minutes);
    const endMs = localDateMinutesToUtcMs(date, m + 30, venue.utc_offset_minutes);
    const pricePaise = getSlotHalfHourPricePaise(court, m);

    let status = 'AVAILABLE';
    let reason = null;

    if (startMs <= nowMs) {
      status = 'PAST';
    } else if (isHoliday) {
      status = 'HOLIDAY';
      reason = holidayReason;
    } else {
      const blocked = blocks.find((b) => m < b.end_minute && b.start_minute < m + 30);
      if (blocked) {
        status = 'BLOCKED';
        reason = blocked.reason || 'Blocked by venue';
      } else {
        const overlapping = activeBookings.filter(
          (b) => startMs < Number(b.end_timestamp_ms) && Number(b.start_timestamp_ms) < endMs
        );
        if (overlapping.some((b) => b.booking_status === 'CONFIRMED' || b.booking_status === 'COMPLETED')) {
          status = 'BOOKED';
        } else if (overlapping.length > 0) {
          status = 'HELD';
        }
      }
    }

    slots.push({
      slotId: `${courtId}_${date}_${m}_${m + 30}`,
      startMinute: m,
      endMinute: m + 30,
      startTime: formatMinutes12h(m),
      endTime: formatMinutes12h(m + 30),
      startTimestampMs: startMs,
      endTimestampMs: endMs,
      pricePaise,
      status,
      isAvailable: status === 'AVAILABLE',
      reason,
    });
  }

  return {
    success: true,
    venueId: venue.id,
    courtId: court.id,
    date,
    timezone: venue.timezone,
    utcOffsetMinutes: venue.utc_offset_minutes,
    isHoliday,
    holidayReason,
    hourlyRatePaise: court.hourly_rate_paise,
    minBookingMinutes: court.min_booking_minutes,
    openMinute: venue.open_minute,
    closeMinute: venue.close_minute,
    slots,
  };
}

async function preparePayment(userId, input, nowMs = Date.now()) {
  const { venueId, courtId, date, startTime, durationMinutes, couponCode, sportId } = input;
  const startMinute = parseTimeToMinutes(startTime);
  if (startMinute === null || startMinute % 30 !== 0) {
    throw new AppError(400, 'INVALID_START_TIME', 'Start time must align to a 30-minute boundary');
  }
  if (durationMinutes % 30 !== 0 || durationMinutes <= 0 || durationMinutes > 480) {
    throw new AppError(400, 'INVALID_DURATION', 'Duration must be a positive multiple of 30 minutes');
  }

  const txResult = await withTransaction(async (conn) => {
    const [venues] = await conn.execute('SELECT * FROM venues WHERE id = ? AND is_active = 1 LIMIT 1', [
      venueId,
    ]);
    if (venues.length === 0) {
      throw new AppError(404, 'VENUE_NOT_FOUND', 'Venue not found');
    }
    const venue = venues[0];

    const [courts] = await conn.execute(
      'SELECT * FROM venue_courts WHERE id = ? AND venue_id = ? AND is_active = 1 LIMIT 1 FOR UPDATE',
      [courtId, venueId]
    );
    if (courts.length === 0) {
      throw new AppError(404, 'COURT_NOT_FOUND', 'Court not found for this venue');
    }
    const court = courts[0];

    if (durationMinutes < court.min_booking_minutes) {
      throw new AppError(
        400,
        'MIN_DURATION_REQUIRED',
        `Minimum booking duration for this court is ${court.min_booking_minutes} minutes`
      );
    }

    const endMinute = startMinute + durationMinutes;
    if (startMinute < venue.open_minute || endMinute > venue.close_minute) {
      throw new AppError(
        400,
        'OUTSIDE_OPERATING_HOURS',
        `Selected slot exceeds venue operating hours (${venue.operating_hours})`
      );
    }

    const startTimestampMs = localDateMinutesToUtcMs(date, startMinute, venue.utc_offset_minutes);
    const endTimestampMs = localDateMinutesToUtcMs(date, endMinute, venue.utc_offset_minutes);

    if (startTimestampMs <= nowMs) {
      throw new AppError(400, 'PAST_SLOT', 'Cannot book past or already in-progress time slots');
    }

    const [holidays] = await conn.execute(
      'SELECT reason FROM venue_holidays WHERE venue_id = ? AND holiday_date = ? LIMIT 1',
      [venueId, date]
    );
    if (holidays.length > 0) {
      throw new AppError(409, 'VENUE_HOLIDAY', holidays[0].reason || 'Venue is closed on this date');
    }

    const [blocks] = await conn.execute(
      `SELECT reason FROM venue_blocked_intervals
       WHERE venue_id = ? AND block_date = ? AND (court_id IS NULL OR court_id = ?)
         AND ? < end_minute AND start_minute < ?
       LIMIT 1`,
      [venueId, date, courtId, startMinute, endMinute]
    );
    if (blocks.length > 0) {
      throw new AppError(409, 'SLOT_BLOCKED', blocks[0].reason || 'Selected interval is blocked by the venue');
    }

    const [conflicts] = await conn.execute(
      `SELECT id, booking_status, start_timestamp_ms, end_timestamp_ms
       FROM bookings
       WHERE court_id = ? AND booking_date = ?
         AND (booking_status IN ('CONFIRMED', 'COMPLETED')
              OR (booking_status IN ('HELD', 'PENDING') AND hold_expires_at_ms > ?))
         AND ? < end_timestamp_ms AND start_timestamp_ms < ?
       FOR UPDATE`,
      [courtId, date, nowMs, startTimestampMs, endTimestampMs]
    );
    if (conflicts.length > 0) {
      throw new AppError(409, 'SLOT_UNAVAILABLE', 'Selected time slot is already booked or held');
    }

    const amountPaise = calculateServerAmountPaise(court, startMinute, durationMinutes);
    let discountPaise = 0;
    let appliedCouponCode = null;

    if (couponCode && String(couponCode).trim()) {
      const couponEval = await evaluateCouponByCode(
        conn,
        couponCode,
        {
          userId,
          venueId,
          sportName: court.sport_name,
          amountPaise,
        },
        true
      );
      if (!couponEval) {
        throw new AppError(404, 'COUPON_NOT_FOUND', 'Coupon code not found');
      }
      if (!couponEval.isEligible) {
        throw new AppError(400, 'INVALID_COUPON', couponEval.ineligibilityReason || 'Coupon is not eligible');
      }
      discountPaise = couponEval.discountPaise;
      appliedCouponCode = couponEval.code;
    }

    const feePaise = 0;
    const finalAmountPaise = Math.max(0, amountPaise - discountPaise + feePaise);
    const holdExpiresAtMs = nowMs + HOLD_DURATION_MS;
    const bookingId = `bk_${uuidv4().replace(/-/g, '').slice(0, 20)}`;
    const slotId = `${courtId}_${date}_${startMinute}_${endMinute}`;
    const imageUrls = parseJsonField(venue.image_urls, []);
    const venueImageUrl = Array.isArray(imageUrls) && imageUrls.length > 0 ? imageUrls[0] : null;

    const order = await createOrder({
      amountPaise: finalAmountPaise,
      currency: 'INR',
      receipt: bookingId,
      notes: {
        bookingId,
        venueId,
        courtId,
        userId,
      },
    });

    const isZeroPayable = finalAmountPaise === 0;
    const initialBookingStatus = isZeroPayable ? 'CONFIRMED' : 'HELD';
    const initialPaymentStatus = isZeroPayable ? 'CAPTURED' : 'CREATED';

    await conn.execute(
      `INSERT INTO bookings (
         id, user_id, venue_id, court_id, slot_id, sport_id, sport_name,
         venue_name, venue_address, venue_image_url, venue_latitude, venue_longitude,
         court_name, booking_date, start_time, end_time, start_timestamp_ms, end_timestamp_ms,
         duration_minutes, amount_paise, discount_paise, fee_paise, final_amount_paise,
         currency, booking_status, payment_status, razorpay_order_id, applied_coupon_code,
         hold_expires_at_ms, cancellation_policy_snapshot
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?)`,
      [
        bookingId,
        userId,
        venue.id,
        court.id,
        slotId,
        sportId || court.sport_name,
        court.sport_name,
        venue.name,
        venue.address,
        venueImageUrl,
        venue.latitude,
        venue.longitude,
        court.name,
        date,
        formatMinutes12h(startMinute),
        formatMinutes12h(endMinute),
        startTimestampMs,
        endTimestampMs,
        durationMinutes,
        amountPaise,
        discountPaise,
        feePaise,
        finalAmountPaise,
        initialBookingStatus,
        initialPaymentStatus,
        order.id,
        appliedCouponCode,
        isZeroPayable ? null : holdExpiresAtMs,
        venue.cancellation_policy,
      ]
    );

    if (isZeroPayable && appliedCouponCode) {
      await conn.execute(
        `INSERT IGNORE INTO coupon_redemptions (id, coupon_code, user_id, booking_id, discount_paise)
         VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), appliedCouponCode, userId, bookingId, discountPaise]
      );
      await conn.execute(
        'UPDATE coupons SET current_total_uses = current_total_uses + 1 WHERE code = ?',
        [appliedCouponCode]
      );
    }

    const [saved] = await conn.execute('SELECT * FROM bookings WHERE id = ?', [bookingId]);
    return {
      booking: serializeBooking(saved[0]),
      razorpayOrderId: order.id,
      amountPaise: finalAmountPaise,
      originalAmountPaise: amountPaise,
      discountPaise,
      holdExpiresAtMs: isZeroPayable ? null : holdExpiresAtMs,
    };
  });

  if (txResult.booking.bookingStatus === 'CONFIRMED') {
    await sendNotification({
      recipientId: userId,
      type: 'booking_confirmed',
      title: `Booking Confirmed: ${txResult.booking.venueName}`,
      body: `${txResult.booking.courtName} on ${txResult.booking.bookingDate} (${txResult.booking.startTime} - ${txResult.booking.endTime})`,
      eventKey: `booking_confirmed_${txResult.booking.id}`,
    });
  }

  return {
    success: true,
    bookingId: txResult.booking.id,
    razorpayOrderId: txResult.razorpayOrderId,
    amountPaise: txResult.amountPaise,
    originalAmountPaise: txResult.originalAmountPaise,
    discountPaise: txResult.discountPaise,
    currency: 'INR',
    keyId: env.RAZORPAY_KEY_ID || '',
    holdExpiresAt: txResult.holdExpiresAtMs,
    holdExpiresAtMs: txResult.holdExpiresAtMs,
    booking: txResult.booking,
  };
}

async function confirmBookingTx(conn, booking, razorpayPaymentId) {
  if (booking.booking_status === 'CONFIRMED' || booking.booking_status === 'COMPLETED') {
    return { booking, alreadyConfirmed: true, conflict: false };
  }

  const [conflicts] = await conn.execute(
    `SELECT id FROM bookings
     WHERE court_id = ? AND booking_date = ? AND id <> ?
       AND booking_status IN ('CONFIRMED', 'COMPLETED')
       AND ? < end_timestamp_ms AND start_timestamp_ms < ?
     FOR UPDATE`,
    [
      booking.court_id,
      booking.booking_date,
      booking.id,
      booking.start_timestamp_ms,
      booking.end_timestamp_ms,
    ]
  );

  if (conflicts.length > 0) {
    await conn.execute(
      `UPDATE bookings
       SET booking_status = 'CONFLICT_REFUND_PENDING',
           payment_status = 'CAPTURED',
           razorpay_payment_id = COALESCE(razorpay_payment_id, ?),
           hold_expires_at_ms = NULL,
           refund_status = 'PENDING'
       WHERE id = ?`,
      [razorpayPaymentId, booking.id]
    );
    const [updated] = await conn.execute('SELECT * FROM bookings WHERE id = ?', [booking.id]);
    return { booking: updated[0], alreadyConfirmed: false, conflict: true };
  }

  await conn.execute(
    `UPDATE bookings
     SET booking_status = 'CONFIRMED',
         payment_status = 'CAPTURED',
         razorpay_payment_id = COALESCE(razorpay_payment_id, ?),
         hold_expires_at_ms = NULL
     WHERE id = ?`,
    [razorpayPaymentId, booking.id]
  );

  if (booking.applied_coupon_code) {
    const [ins] = await conn.execute(
      `INSERT IGNORE INTO coupon_redemptions (id, coupon_code, user_id, booking_id, discount_paise)
       VALUES (?, ?, ?, ?, ?)`,
      [uuidv4(), booking.applied_coupon_code, booking.user_id, booking.id, booking.discount_paise]
    );
    if (ins.affectedRows > 0) {
      await conn.execute(
        'UPDATE coupons SET current_total_uses = current_total_uses + 1 WHERE code = ?',
        [booking.applied_coupon_code]
      );
    }
  }

  const [updated] = await conn.execute('SELECT * FROM bookings WHERE id = ?', [booking.id]);
  return { booking: updated[0], alreadyConfirmed: false, conflict: false };
}

async function verifyPayment(userId, { bookingId, razorpayOrderId, razorpayPaymentId, razorpaySignature }) {
  const valid = verifyPaymentSignature({
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
  });
  if (!valid) {
    throw new AppError(400, 'INVALID_PAYMENT_SIGNATURE', 'Payment signature verification failed');
  }

  const outcome = await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      'SELECT * FROM bookings WHERE id = ? AND user_id = ? LIMIT 1 FOR UPDATE',
      [bookingId, userId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
    }
    const booking = rows[0];
    if (booking.razorpay_order_id !== razorpayOrderId) {
      throw new AppError(400, 'ORDER_MISMATCH', 'Razorpay order ID does not match this booking');
    }

    return confirmBookingTx(conn, booking, razorpayPaymentId);
  });

  if (outcome.conflict) {
    throw new AppError(
      409,
      'BOOKING_CONFLICT_REFUND_PENDING',
      'Your hold expired and the slot was booked by another player. A full refund has been initiated.'
    );
  }

  if (!outcome.alreadyConfirmed) {
    await sendNotification({
      recipientId: outcome.booking.user_id,
      type: 'booking_confirmed',
      title: `Booking Confirmed: ${outcome.booking.venue_name}`,
      body: `${outcome.booking.court_name} (${outcome.booking.start_time} - ${outcome.booking.end_time})`,
      eventKey: `booking_confirmed_${outcome.booking.id}`,
    });
  }

  return {
    success: true,
    booking: serializeBooking(outcome.booking),
  };
}

async function releaseHold(userId, bookingId) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      'SELECT * FROM bookings WHERE id = ? AND user_id = ? LIMIT 1 FOR UPDATE',
      [bookingId, userId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
    }
    const booking = rows[0];
    if (booking.booking_status === 'HELD' || booking.booking_status === 'PENDING') {
      await conn.execute(
        `UPDATE bookings
         SET booking_status = 'CANCELLED', payment_status = 'HOLD_RELEASED', hold_expires_at_ms = NULL
         WHERE id = ?`,
        [bookingId]
      );
    }
    const [updated] = await conn.execute('SELECT * FROM bookings WHERE id = ?', [bookingId]);
    return { success: true, booking: serializeBooking(updated[0]) };
  });
}

function computeCancellationRefund(booking, nowMs = Date.now()) {
  const hoursRemaining = (Number(booking.start_timestamp_ms) - nowMs) / (60 * 60 * 1000);
  const paid = Number(booking.final_amount_paise);
  if (hoursRemaining >= 24) {
    return { tier: 'FULL_REFUND', percentage: 100, refundAmountPaise: paid };
  }
  if (hoursRemaining >= 12) {
    return { tier: 'HALF_REFUND', percentage: 50, refundAmountPaise: Math.floor(paid * 0.5) };
  }
  return { tier: 'NO_REFUND', percentage: 0, refundAmountPaise: 0 };
}

async function cancelBooking(userId, bookingId, nowMs = Date.now()) {
  const txRes = await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      'SELECT * FROM bookings WHERE id = ? AND user_id = ? LIMIT 1 FOR UPDATE',
      [bookingId, userId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
    }
    const booking = rows[0];

    if (booking.booking_status === 'CANCELLED' || booking.booking_status === 'REFUNDED') {
      return { booking, refundTier: booking.refund_status || 'ALREADY_CANCELLED', alreadyCancelled: true };
    }
    if (booking.booking_status !== 'CONFIRMED') {
      throw new AppError(400, 'CANNOT_CANCEL', `Booking in status ${booking.booking_status} cannot be cancelled`);
    }
    if (Number(booking.start_timestamp_ms) <= nowMs) {
      throw new AppError(400, 'BOOKING_ALREADY_STARTED', 'Cannot cancel a booking that has already started');
    }

    const refundCalc = computeCancellationRefund(booking, nowMs);
    let refundStatus = refundCalc.refundAmountPaise > 0 ? 'REFUND_PENDING' : 'NO_REFUND';

    if (refundCalc.refundAmountPaise > 0 && booking.razorpay_payment_id) {
      try {
        const rfnd = await createRefund({
          paymentId: booking.razorpay_payment_id,
          amountPaise: refundCalc.refundAmountPaise,
          notes: { bookingId: booking.id, tier: refundCalc.tier },
        });
        refundStatus = rfnd && rfnd.status === 'processed' ? 'REFUNDED' : 'REFUND_PENDING';
      } catch (err) {
        console.warn('Razorpay refund error, marking REFUND_PENDING:', err.message);
        refundStatus = 'REFUND_PENDING';
      }
    } else if (refundCalc.refundAmountPaise > 0) {
      refundStatus = 'REFUNDED';
    }

    await conn.execute(
      `UPDATE bookings
       SET booking_status = 'CANCELLED',
           refund_amount_paise = ?,
           refund_status = ?,
           hold_expires_at_ms = NULL
       WHERE id = ?`,
      [refundCalc.refundAmountPaise, refundStatus, booking.id]
    );

    const [updated] = await conn.execute('SELECT * FROM bookings WHERE id = ?', [booking.id]);
    return {
      booking: updated[0],
      refundTier: refundCalc.tier,
      refundPercentage: refundCalc.percentage,
      refundAmountPaise: refundCalc.refundAmountPaise,
      alreadyCancelled: false,
    };
  });

  if (!txRes.alreadyCancelled) {
    await sendNotification({
      recipientId: userId,
      type: 'booking_cancelled',
      title: `Booking Cancelled: ${txRes.booking.venue_name}`,
      body:
        txRes.refundAmountPaise > 0
          ? `Refund of ₹${(txRes.refundAmountPaise / 100).toFixed(0)} initiated (${txRes.refundStatus || txRes.booking.refund_status}).`
          : 'Cancelled under <12h no-refund policy.',
      eventKey: `booking_cancelled_${txRes.booking.id}`,
    });
  }

  return {
    success: true,
    booking: serializeBooking(txRes.booking),
    refundTier: txRes.refundTier,
    refundPercentage: txRes.refundPercentage,
    refundAmountPaise: txRes.refundAmountPaise,
  };
}

async function processRazorpayWebhook({ rawBody, signature, headers, body }) {
  if (!verifyWebhookSignature(rawBody, signature)) {
    throw new AppError(400, 'INVALID_WEBHOOK_SIGNATURE', 'Invalid Razorpay webhook signature');
  }

  const eventType = body.event || 'unknown';
  const paymentEntity = body?.payload?.payment?.entity || null;
  const orderId = paymentEntity?.order_id || body?.payload?.order?.entity?.id || null;
  const paymentId = paymentEntity?.id || null;
  const eventId =
    headers['x-razorpay-event-id'] ||
    body.event_id ||
    `${eventType}:${orderId || paymentId || Date.now()}`;

  const txResult = await withTransaction(async (conn) => {
    try {
      await conn.execute(
        `INSERT INTO processed_webhooks (event_id, event_type, payload_summary)
         VALUES (?, ?, ?)`,
        [String(eventId).slice(0, 120), String(eventType).slice(0, 80), JSON.stringify({ orderId, paymentId })]
      );
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        return { duplicate: true };
      }
      throw err;
    }

    if (!orderId) {
      return { duplicate: false, ignored: true };
    }

    const [rows] = await conn.execute(
      'SELECT * FROM bookings WHERE razorpay_order_id = ? LIMIT 1 FOR UPDATE',
      [orderId]
    );
    if (rows.length === 0) {
      const cafeRes = await reconcileCafeWebhookTx(conn, {
        orderId,
        paymentId,
        eventType,
        eventId,
      });
      if (cafeRes) {
        return cafeRes;
      }
      return { duplicate: false, ignored: true };
    }

    const booking = rows[0];
    await conn.execute('UPDATE processed_webhooks SET booking_id = ? WHERE event_id = ?', [
      booking.id,
      String(eventId).slice(0, 120),
    ]);

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const res = await confirmBookingTx(conn, booking, paymentId);
      return { duplicate: false, eventType, confirmed: !res.conflict && !res.alreadyConfirmed, booking: res.booking };
    }

    if (eventType === 'payment.failed') {
      if (booking.booking_status === 'HELD' || booking.booking_status === 'PENDING') {
        await conn.execute(
          `UPDATE bookings
           SET booking_status = 'PAYMENT_FAILED',
               payment_status = 'FAILED',
               razorpay_payment_id = COALESCE(razorpay_payment_id, ?),
               hold_expires_at_ms = NULL
           WHERE id = ?`,
          [paymentId, booking.id]
        );
      }
      return { duplicate: false, eventType, booking };
    }

    return { duplicate: false, eventType, booking };
  });

  if (txResult.confirmed && txResult.booking) {
    await sendNotification({
      recipientId: txResult.booking.user_id,
      type: 'booking_confirmed',
      title: `Booking Confirmed: ${txResult.booking.venue_name}`,
      body: `${txResult.booking.court_name} (${txResult.booking.start_time} - ${txResult.booking.end_time})`,
      eventKey: `booking_confirmed_${txResult.booking.id}`,
    });
  }

  return { success: true, duplicate: Boolean(txResult.duplicate) };
}

module.exports = {
  serializeBooking,
  getCourtAvailability,
  preparePayment,
  verifyPayment,
  releaseHold,
  cancelBooking,
  computeCancellationRefund,
  processRazorpayWebhook,
};
