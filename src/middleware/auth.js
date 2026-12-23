const jwt = require('jsonwebtoken');
const { env } = require('../config/env');
const { getPool } = require('../config/db');
const { AppError } = require('./errorHandler');

function extractBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  return authHeader.slice(7).trim();
}

async function loadActiveUser(userId) {
  const [rows] = await getPool().execute(
    'SELECT id, email, role, is_active, is_profile_complete, username, first_name, last_name, photo_url, selected_city FROM users WHERE id = ? LIMIT 1',
    [userId]
  );
  if (rows.length === 0 || !rows[0].is_active) {
    return null;
  }
  return rows[0];
}

async function verifyJwt(req, _res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Missing Authorization Bearer token'));
    }

    let decoded;
    try {
      decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
    } catch (err) {
      const code = err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN';
      return next(new AppError(401, code, 'Invalid or expired access token'));
    }

    const user = await loadActiveUser(decoded.sub);
    if (!user) {
      return next(new AppError(401, 'UNAUTHORIZED', 'User account is inactive or does not exist'));
    }

    req.user = {
      id: user.id,
      email: user.email,
      role: user.role,
      username: user.username,
      firstName: user.first_name,
      lastName: user.last_name,
      photoUrl: user.photo_url,
      selectedCity: user.selected_city,
      isProfileComplete: Boolean(user.is_profile_complete),
    };
    return next();
  } catch (err) {
    return next(err);
  }
}

async function optionalJwt(req, _res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      req.user = null;
      return next();
    }
    try {
      const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET);
      const user = await loadActiveUser(decoded.sub);
      if (user) {
        req.user = {
          id: user.id,
          email: user.email,
          role: user.role,
          username: user.username,
          firstName: user.first_name,
          lastName: user.last_name,
          photoUrl: user.photo_url,
          selectedCity: user.selected_city,
          isProfileComplete: Boolean(user.is_profile_complete),
        };
      } else {
        req.user = null;
      }
    } catch (_) {
      req.user = null;
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  verifyJwt,
  optionalJwt,
  extractBearerToken,
};
