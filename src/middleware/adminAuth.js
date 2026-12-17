const { AppError } = require('./errorHandler');

function requireAdmin(req, _res, next) {
  if (!req.user) {
    return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
  }
  if (req.user.role !== 'admin') {
    return next(new AppError(403, 'FORBIDDEN', 'Admin privileges required'));
  }
  return next();
}

module.exports = { requireAdmin };
