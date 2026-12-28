function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function buildModelCompletionEvent({
  requestId,
  category,
  model,
  durationMs,
  usage = null,
  outcome = "success",
  errorCode = null,
}) {
  return {
    event: "model_completion",
    requestId: typeof requestId === "string" ? requestId : null,
    category: typeof category === "string" ? category : "unknown",
    model: typeof model === "string" ? model : "unknown",
    outcome: outcome === "error" ? "error" : "success",
    durationMs: finiteNumber(durationMs),
    costUsd: finiteNumber(usage?.cost),
    promptTokens: finiteNumber(usage?.prompt_tokens),
    completionTokens: finiteNumber(usage?.completion_tokens),
    ...(typeof errorCode === "string" ? { errorCode: /^[A-Z0-9_.-]{1,64}$/.test(errorCode) ? errorCode : "ERROR" } : {}),
  };
}

function logModelCompletion(fields, { log = (line) => console.log(line) } = {}) {
  if (!fields?.requestId) return null;
  const event = buildModelCompletionEvent(fields);
  log(JSON.stringify(event));
  return event;
}

module.exports = { buildModelCompletionEvent, logModelCompletion };
