function parseJsonField(val, fallback = null) {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(val);
  } catch (_) {
    return fallback;
  }
}

function toIsoOrNull(dt) {
  if (!dt) return null;
  if (dt instanceof Date) return dt.toISOString();
  const parsed = new Date(dt);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function toMsOrNull(dt) {
  if (!dt) return null;
  if (dt instanceof Date) return dt.getTime();
  const parsed = new Date(dt);
  return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
}

module.exports = {
  parseJsonField,
  toIsoOrNull,
  toMsOrNull,
};
