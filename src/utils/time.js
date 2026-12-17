/**
 * Venue-local time and slot arithmetic helpers.
 * Dates are 'YYYY-MM-DD', minutes are 0..1440 from midnight in venue local time.
 */

function formatMinutes12h(totalMinutes) {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440;
  const h24 = Math.floor(normalized / 60);
  const m = normalized % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
}

function formatMinutes24h(totalMinutes) {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function parseTimeToMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const trimmed = timeStr.trim().toUpperCase();
  const ampmMatch = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);
  if (ampmMatch) {
    let h = parseInt(ampmMatch[1], 10);
    const m = parseInt(ampmMatch[2], 10);
    const period = ampmMatch[3];
    if (h < 1 || h > 12 || m < 0 || m > 59) return null;
    if (period === 'AM' && h === 12) h = 0;
    if (period === 'PM' && h !== 12) h += 12;
    return h * 60 + m;
  }
  const h24Match = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (h24Match) {
    const h = parseInt(h24Match[1], 10);
    const m = parseInt(h24Match[2], 10);
    if (h === 24 && m === 0) return 1440;
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
  }
  return null;
}

/**
 * Converts a venue-local date ('YYYY-MM-DD') + minute offset + utcOffsetMinutes (e.g. 330 for IST)
 * into UTC epoch milliseconds.
 */
function localDateMinutesToUtcMs(dateStr, minuteOfDay, utcOffsetMinutes = 330) {
  const [year, month, day] = dateStr.split('-').map((v) => parseInt(v, 10));
  const midnightUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  return midnightUtcMs + (minuteOfDay - utcOffsetMinutes) * 60 * 1000;
}

/**
 * Returns venue-local { dateStr: 'YYYY-MM-DD', minuteOfDay: number } for a UTC timestamp.
 */
function utcMsToLocalDateMinutes(utcMs, utcOffsetMinutes = 330) {
  const shifted = new Date(utcMs + utcOffsetMinutes * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  const minuteOfDay = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  return {
    dateStr: `${year}-${month}-${day}`,
    minuteOfDay,
  };
}

function formatTimeAgo(dateOrMs) {
  const ts = dateOrMs instanceof Date ? dateOrMs.getTime() : Number(dateOrMs);
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  const diffMonths = Math.floor(diffDays / 30);
  return `${diffMonths}mo ago`;
}

module.exports = {
  formatMinutes12h,
  formatMinutes24h,
  parseTimeToMinutes,
  localDateMinutesToUtcMs,
  utcMsToLocalDateMinutes,
  formatTimeAgo,
};
