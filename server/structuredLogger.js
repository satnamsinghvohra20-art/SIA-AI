const SAFE_FIELDS = new Set(["requestId", "category", "model", "action", "status", "durationMs", "code", "port"]);

function logStructuredEvent(event, fields = {}, { log = (line) => console.log(line) } = {}) {
  const record = { event: String(event || "application_event").replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80) };
  for (const [key, value] of Object.entries(fields || {})) {
    if (!SAFE_FIELDS.has(key) || value == null) continue;
    if (key === "durationMs") {
      const number = Number(value);
      if (Number.isFinite(number) && number >= 0) record[key] = number;
    } else if (key === "port") {
      const number = Number(value);
      if (Number.isInteger(number) && number >= 0 && number <= 65535) record.port = number;
    } else if (key === "code") {
      record.code = /^[A-Z0-9_.-]{1,64}$/.test(String(value)) ? String(value) : "ERROR";
    } else if (typeof value === "string" && value.length <= 160) {
      record[key] = value;
    }
  }
  log(JSON.stringify(record));
  return record;
}

module.exports = { logStructuredEvent };
