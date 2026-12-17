function captureRawBody(req, _res, buf) {
  if (buf && buf.length > 0) {
    req.rawBody = Buffer.from(buf);
  }
}

module.exports = { captureRawBody };
