function actionResultSucceeded(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object") return true;
  if (seen.has(value)) return true;
  seen.add(value);

  if (value.ok === false || value.success === false) return false;
  if (typeof value.error === "string" && value.error.length > 0) return false;

  // Compound results may contain multiple action outcomes without a single
  // top-level `result` field (for example open-and-type has `open` and `type`).
  for (const key of ["result", "open", "type", "steps"]) {
    if (key in value && !actionResultSucceeded(value[key], seen)) return false;
  }
  if (Array.isArray(value)) {
    return value.every((item) => actionResultSucceeded(item, seen));
  }
  return true;
}

module.exports = { actionResultSucceeded };
