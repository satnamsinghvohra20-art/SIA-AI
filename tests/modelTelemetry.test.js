const test = require("node:test");
const assert = require("node:assert/strict");
const { buildModelCompletionEvent, logModelCompletion } = require("../server/modelTelemetry");

test("model telemetry includes only request, routing, duration, and reported usage fields", () => {
  const event = buildModelCompletionEvent({
    requestId: "request-123",
    category: "reasoning",
    model: "provider/model",
    durationMs: 125,
    usage: { cost: "0.0004", prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
  });

  assert.deepEqual(event, {
    event: "model_completion",
    requestId: "request-123",
    category: "reasoning",
    model: "provider/model",
    outcome: "success",
    durationMs: 125,
    costUsd: 0.0004,
    promptTokens: 20,
    completionTokens: 8,
  });
  assert.doesNotMatch(JSON.stringify(event), /"message"|private user text|raw prompt body/i);
});

test("missing cost stays unknown and failures omit raw provider errors", () => {
  const event = buildModelCompletionEvent({
    requestId: "request-456",
    category: "device_control",
    model: "provider/model",
    durationMs: 50,
    usage: { prompt_tokens: 10 },
    outcome: "error",
    errorCode: "AI_UNAVAILABLE",
  });
  assert.equal(event.costUsd, null);
  assert.equal(event.outcome, "error");
  assert.equal(event.errorCode, "AI_UNAVAILABLE");
  assert.doesNotMatch(JSON.stringify(event), /raw|secret|key|prompt_tokens/);
});

test("model telemetry sanitizes untrusted error codes", () => {
  const event = buildModelCompletionEvent({
    requestId: "request-789",
    category: "general",
    model: "provider/model",
    outcome: "error",
    errorCode: "private provider response with token abc123",
  });
  assert.equal(event.errorCode, "ERROR");
  assert.doesNotMatch(JSON.stringify(event), /private provider response|abc123/);
});

test("model completion logger skips calls without a request id", () => {
  const lines = [];
  const event = logModelCompletion({ category: "general", model: "model" }, { log: (line) => lines.push(line) });
  assert.equal(event, null);
  assert.deepEqual(lines, []);
});
