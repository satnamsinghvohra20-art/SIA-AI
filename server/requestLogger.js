const { randomUUID } = require("node:crypto");

function createRequestLogger({ log = (line) => console.log(line), now = () => Date.now() } = {}) {
  return (req, res, next) => {
    const requestId = randomUUID();
    const startedAt = now();
    req.requestId = requestId;
    res.setHeader("X-SIA-Request-Id", requestId);
    res.once("finish", () => {
      const route = req.route?.path;
      // Unmatched requests can contain names, file paths and other private data.
      const path = route ? `${req.baseUrl || ""}${route}` : "[unmatched]";
      log(JSON.stringify({
        event: "http_request",
        requestId,
        method: req.method,
        path,
        status: res.statusCode,
        durationMs: Math.max(0, now() - startedAt),
      }));
    });
    next();
  };
}

module.exports = { createRequestLogger };
