const { AppError } = require('./errorHandler');

function validate(schemas = {}) {
  return (req, _res, next) => {
    try {
      if (schemas.params) {
        const res = schemas.params.safeParse(req.params);
        if (!res.success) {
          return next(new AppError(400, 'VALIDATION_ERROR', 'Invalid route parameters', res.error.flatten().fieldErrors));
        }
        req.params = res.data;
      }
      if (schemas.query) {
        const res = schemas.query.safeParse(req.query);
        if (!res.success) {
          return next(new AppError(400, 'VALIDATION_ERROR', 'Invalid query parameters', res.error.flatten().fieldErrors));
        }
        req.query = res.data;
      }
      if (schemas.body) {
        const res = schemas.body.safeParse(req.body);
        if (!res.success) {
          return next(new AppError(400, 'VALIDATION_ERROR', 'Invalid request body', res.error.flatten().fieldErrors));
        }
        req.body = res.data;
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = { validate };
