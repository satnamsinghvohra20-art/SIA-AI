const AI_UNAVAILABLE = "SIA can't answer this request right now. Its AI provider is unavailable or out of quota, and no local model is responding. Check the provider connection or quota, then retry.";
const AI_NOT_CONFIGURED = "SIA's AI provider is not configured. Add a provider key or connect a local model, then retry.";
const PAID_MODELS_DISABLED = "Paid OpenRouter models are disabled in SIA's free-only mode. Choose a free model or enable paid model routing in the server configuration.";
const INTERNAL_ERROR = "SIA couldn't complete this request because of an internal error. Please retry.";
const AI_RATE_LIMITED = "SIA's AI provider is temporarily rate-limiting requests. Wait a little, then retry.";
const AI_FREE_QUOTA_EXHAUSTED = "SIA's daily free AI request limit is exhausted, and the local Ollama fallback did not return a usable answer. Check that the paired PC companion is connected and Ollama responds on that PC, then retry. You can also retry after the free quota resets. Paid model requests remain disabled.";

function getChatError(error) {
  const message = String(error?.message || error || "");

  if (error?.code === "AI_RESPONSE_TRUNCATED") {
    return { status: 502, code: error.code, message: "The AI provider cut this reply short at its output limit. It is incomplete; please retry with a smaller request." };
  }
  if (error?.code === "AI_RESPONSE_FILTERED") {
    return { status: 422, code: error.code, message: "The AI provider filtered this response. SIA could not complete the request." };
  }

  if (error?.code === "AI_PROVIDER_TIMEOUT") {
    return { status: 503, code: error.code, message: "The AI provider took too long to respond. Check the chat or device before retrying a task." };
  }

  if (error?.code === "INCOMPLETE_STREAM") {
    return { status: 502, code: error.code, message: "The AI connection closed before SIA finished this reply. Please retry." };
  }

  if (/Missing OPENROUTER_API_KEY/i.test(message)) {
    return { status: 503, code: "AI_PROVIDER_NOT_CONFIGURED", message: AI_NOT_CONFIGURED };
  }

  if (error?.code === "FREE_DAILY_QUOTA_EXHAUSTED") {
    return { status: 503, code: "AI_FREE_QUOTA_EXHAUSTED", message: AI_FREE_QUOTA_EXHAUSTED };
  }

  if (/paid model is blocked because SIA is in free-only mode/i.test(message)) {
    return { status: 403, code: "AI_PAID_MODELS_DISABLED", message: PAID_MODELS_DISABLED };
  }

  if (/\breturned\s+429\b|\bHTTP\s+429\b/i.test(message)) {
    return { status: 503, code: "AI_PROVIDER_RATE_LIMITED", message: AI_RATE_LIMITED };
  }

  if (
    /Cloud AI models are unavailable and no local Ollama model is responding/i.test(message) ||
    /All candidate .*models failed/i.test(message) ||
    /Model .+ returned (?:401|402|403|404|408|429|5\d\d)/i.test(message) ||
    /returned (?:401|402|403|404|408|429|5\d\d):/i.test(message) ||
    /provider connection|quota exhausted/i.test(message)
  ) {
    return { status: 503, code: "AI_PROVIDER_UNAVAILABLE", message: AI_UNAVAILABLE };
  }

  return { status: 500, code: "INTERNAL_ERROR", message: INTERNAL_ERROR };
}

module.exports = { getChatError };
