const test = require("node:test");
const assert = require("node:assert/strict");
const { getChatError } = require("../server/chatErrors");

test("chat error responses explain missing provider configuration without exposing secrets", () => {
  const result = getChatError(new Error("Missing OPENROUTER_API_KEY. Add it to your .env file."));
  assert.equal(result.status, 503);
  assert.equal(result.code, "AI_PROVIDER_NOT_CONFIGURED");
  assert.match(result.message, /provider is not configured/);
  assert.doesNotMatch(result.message, /OPENROUTER_API_KEY|\.env/);
});

test("chat error responses explain when a paid model is blocked by free-only mode", () => {
  const result = getChatError(new Error("This paid model is blocked because SIA is in free-only mode."));
  assert.equal(result.status, 403);
  assert.equal(result.code, "AI_PAID_MODELS_DISABLED");
  assert.match(result.message, /choose a free model or enable paid model routing/i);
});

test("chat error responses explain unavailable quota or local fallback", () => {
  const result = getChatError(new Error("Cloud AI models are unavailable and no local Ollama model is responding."));
  assert.equal(result.status, 503);
  assert.equal(result.code, "AI_PROVIDER_UNAVAILABLE");
  assert.match(result.message, /unavailable or out of quota/);
});

test("free quota exhaustion gives accurate local fallback guidance without enabling paid requests", () => {
  const result = getChatError(Object.assign(new Error("OpenRouter free daily request quota exhausted"), {
    code: "FREE_DAILY_QUOTA_EXHAUSTED",
  }));
  assert.equal(result.status, 503);
  assert.equal(result.code, "AI_FREE_QUOTA_EXHAUSTED");
  assert.match(result.message, /daily free AI request limit is exhausted/i);
  assert.match(result.message, /local Ollama fallback did not return a usable answer/i);
  assert.match(result.message, /paired PC companion is connected/i);
  assert.match(result.message, /Ollama responds on that PC/i);
  assert.match(result.message, /Paid model requests remain disabled/);
});

test("provider HTTP errors are sanitized and unexpected errors stay internal", () => {
  const provider = getChatError(new Error("Model provider/model returned 503: secret provider body"));
  assert.equal(provider.status, 503);
  assert.equal(provider.code, "AI_PROVIDER_UNAVAILABLE");
  assert.doesNotMatch(provider.message, /secret provider body|provider\/model/);

  const internal = getChatError(new Error("database path C:\\private\\session.json"));
  assert.equal(internal.status, 500);
  assert.equal(internal.code, "INTERNAL_ERROR");
  assert.doesNotMatch(internal.message, /private|session\.json/);
});

test("rate-limit errors tell the user to wait without exposing provider details", () => {
  const provider = getChatError(new Error("Model provider/model returned 429: secret provider body"));
  assert.equal(provider.status, 503);
  assert.equal(provider.code, "AI_PROVIDER_RATE_LIMITED");
  assert.match(provider.message, /temporarily rate-limiting.*retry/i);
  assert.doesNotMatch(provider.message, /secret provider body|provider\/model/);
});
