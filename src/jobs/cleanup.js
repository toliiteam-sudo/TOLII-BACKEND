const { getPool } = require('../config/db');

async function runCleanupPass() {
  const pool = getPool();
  const nowMs = Date.now();

  try {
    // 1. Expire stale HELD / PENDING bookings
    await pool.execute(
      `UPDATE bookings
       SET booking_status = 'CANCELLED',
           payment_status = 'HOLD_EXPIRED',
           hold_expires_at_ms = NULL
       WHERE booking_status IN ('HELD', 'PENDING')
         AND hold_expires_at_ms IS NOT NULL
         AND hold_expires_at_ms <= ?`,
      [nowMs]
    );

    // 2. Delete expired OTP sessions
    await pool.execute('DELETE FROM otp_sessions WHERE expires_at <= CURRENT_TIMESTAMP(3)');
    await pool.execute('DELETE FROM phone_otp_sessions WHERE expires_at <= CURRENT_TIMESTAMP(3)');

    // 3. Complete past activities, free schedule locks, deactivate their chat rooms
    const [pastActs] = await pool.execute(
      `SELECT id FROM activities
       WHERE status IN ('scheduled', 'live') AND end_timestamp_ms <= ?
       LIMIT 200`,
      [nowMs]
    );
    if (pastActs.length > 0) {
      const ids = pastActs.map((a) => a.id);
      const placeholders = ids.map(() => '?').join(',');
      await pool.execute(
        `UPDATE activities SET status = 'completed' WHERE id IN (${placeholders})`,
        ids
      );
      await pool.execute(
        `DELETE FROM user_schedule_commitments WHERE activity_id IN (${placeholders})`,
        ids
      );
      await pool.execute(
        `UPDATE chat_rooms SET is_active = 0 WHERE activity_id IN (${placeholders})`,
        ids
      );
    }
  } catch (err) {
    console.warn('Cleanup job error:', err.message);
  }
}

function startCleanupScheduler(intervalMs = 60 * 1000) {
  const timer = setInterval(runCleanupPass, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

module.exports = {
  runCleanupPass,
  startCleanupScheduler,
};
