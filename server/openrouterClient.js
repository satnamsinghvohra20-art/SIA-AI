const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_KEY_URL = "https://openrouter.ai/api/v1/auth/key";
const { createSpendBudget, parseDailyLimit } = require("./spendBudget");
const { isPlaybookMessage } = require("./memory/taskPlaybook");
const { readProviderStream, assertCompleteFinishReason } = require("./providerStream");
const { logStructuredEvent } = require("./structuredLogger");
let spendBudget = createSpendBudget();

// Free-tier model routes, with unavailable models quarantined and failover enabled.
// A listed free model can still rate-limit or reject an inference request.
const FREE_FALLBACK_MODELS = [
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "google/gemma-4-31b-it:free",
  "meta/muse-ember-1.1:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "liquid/lfm-3-1.7b:free",
  "openrouter/free",
  "nvidia/nemotron-3.5-lightning:free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
];

const FREE_FALLBACK_TOOL_MODELS = [
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3.5-lightning:free",
  "openrouter/free",
];

const FREE_FALLBACK_VISION_MODELS = [
  "nvidia/nemotron-3.5-super-vl:free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "google/gemma-4-31b-it:free",
  "openrouter/free",
];

// Live 2026 frontier paid models on OpenRouter (used when account has credits)
const PAID_FALLBACK_MODELS = [
  "openai/gpt-6-luna",
  "google/gemini-3.8-flash",
  "deepseek/deepseek-v4.1-flash",
  "anthropic/claude-haiku-5.5",
  "qwen/qwen3.7-flash",
  "anthropic/claude-sonnet-5.5",
  "meta-llama/llama-4-maverick",
  ...FREE_FALLBACK_MODELS,
];

const PAID_FALLBACK_TOOL_MODELS = [
  "openai/gpt-6-luna",
  "google/gemini-3.8-flash",
  "anthropic/claude-sonnet-5.5",
  "deepseek/deepseek-v4.1-flash",
  "anthropic/claude-haiku-5.5",
  ...FREE_FALLBACK_TOOL_MODELS,
];

const PAID_FALLBACK_VISION_MODELS = [
  "google/gemini-3.8-flash",
  "openai/gpt-6-luna",
  "anthropic/claude-sonnet-5.5",
  "deepseek/deepseek-v4.1-flash",
  ...FREE_FALLBACK_VISION_MODELS,
];

// Known permanent/harness-blocked models that should never be auto-selected
const BLOCKED_MODELS = new Set([
  "thinkingmachines/inkling-2-small:free",
]);

// Account tier detection cache
let accountTierState = {
  isFreeTier: true, // Safe optimistic default until verified, updated on startup / auth check / 402
  checkedAt: 0,
  creditsRemaining: null,
  freeDailyRemaining: null,
  neverPurchasedCredits: false,
  freeQuotaExhaustedUntil: 0,
};
let accountTierRefreshPromise = null;
const TIER_CACHE_TTL_MS = 2 * 60 * 1000;

// In-memory cache for quarantined / broken models: modelName -> { expiresAt, reason, status }
const deadModelCache = new Map();

// Live EWMA latency & health telemetry: modelName -> { calls, successes, failures, avgLatencyMs, lastLatencyMs, lastStatus, lastError, updatedAt }
const modelHealthStats = new Map();
const globalMetrics = {
  totalCalls: 0,
  totalSuccesses: 0,
  totalFailures: 0,
  retryCount: 0,
};
const usageMetrics = {
  providerResponses: 0,
  reportedResponses: 0,
  costReportedResponses: 0,
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  reportedCost: 0,
  updatedAt: null,
};

function reportedNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function recordUsage(usage) {
  usageMetrics.providerResponses += 1;
  if (!usage || typeof usage !== "object") return;
  const promptTokens = reportedNumber(usage.prompt_tokens);
  const completionTokens = reportedNumber(usage.completion_tokens);
  const reportedTotal = reportedNumber(usage.total_tokens);
  const reportedCost = reportedNumber(usage.cost);
  if ([promptTokens, completionTokens, reportedTotal, reportedCost].some((value) => value !== null && value < 0)) return;

  usageMetrics.reportedResponses += 1;
  if (promptTokens !== null) usageMetrics.promptTokens += promptTokens;
  if (completionTokens !== null) usageMetrics.completionTokens += completionTokens;
  if (reportedTotal !== null) usageMetrics.totalTokens += reportedTotal;
  else if (promptTokens !== null || completionTokens !== null) {
    usageMetrics.totalTokens += (promptTokens ?? 0) + (completionTokens ?? 0);
  }
  if (reportedCost !== null) {
    usageMetrics.costReportedResponses += 1;
    usageMetrics.reportedCost = Number((usageMetrics.reportedCost + reportedCost).toFixed(12));
  }
  usageMetrics.updatedAt = new Date().toISOString();
}

function isModelFree(modelId = "") {
  return modelId.endsWith(":free") || modelId === "openrouter/free";
}

function isFreeTierAccount() {
  return Boolean(accountTierState.isFreeTier || accountTierState.neverPurchasedCredits);
}

// Keep paid inference off unless the owner deliberately opts in. This is a
// routing guard, not a guarantee for other paid providers such as media/TTS.
function isFreeOnlyMode() {
  if (process.env.SIA_FREE_ONLY !== "false") return true;
  const remaining = reportedNumber(accountTierState.creditsRemaining);
  return isFreeTierAccount() && (remaining === null || remaining <= 0);
}

function assertModelAllowed(model, strictModel) {
  if (strictModel && model && isFreeOnlyMode() && !isModelFree(model)) {
    throw new Error("This paid model is blocked because SIA is in free-only mode. Choose a free model or set SIA_FREE_ONLY=false to allow paid model use.");
  }
}

async function refreshAccountTier(force = false, { waitForRefresh = false } = {}) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return accountTierState;

  const now = Date.now();
  const cacheAge = accountTierState.checkedAt > 0 ? now - accountTierState.checkedAt : Infinity;
  if (!force && cacheAge < TIER_CACHE_TTL_MS) {
    return accountTierState;
  }
  // In free-only mode, account metadata cannot enable paid inference. Let chat
  // proceed with the safe default snapshot while refreshing in the background,
  // including the first lookup after startup; explicit paid mode still waits
  // for a fresh safety check.
  const useStaleSnapshot = !force
    && !waitForRefresh
    && process.env.SIA_FREE_ONLY !== "false";
  // Concurrent chats should share one tier lookup instead of each waiting on
  // a separate provider request when the cache expires.
  if (accountTierRefreshPromise) return useStaleSnapshot ? accountTierState : accountTierRefreshPromise;

  const refreshPromise = (async () => {
    try {
      const res = await fetchWithTimeout(
        OPENROUTER_KEY_URL,
        { headers: { Authorization: `Bearer ${apiKey}` } },
        5000
      );
      if (res.ok) {
        const json = await res.json();
        const d = json?.data || {};
        const isFree = Boolean(d.is_free_tier) && (d.limit_remaining === null || Number(d.limit_remaining) <= 0);
        accountTierState = {
          isFreeTier: isFree,
          checkedAt: now,
          creditsRemaining: d.limit_remaining ?? null,
          freeDailyRemaining: d.free_model_daily_requests?.remaining ?? null,
          neverPurchasedCredits: Boolean(d.is_free_tier),
        };
        logStructuredEvent("openrouter.account_tier", { action: "refresh", status: accountTierState.isFreeTier ? "free" : "paid" });
      } else {
        res.discard();
        accountTierState.checkedAt = now - (TIER_CACHE_TTL_MS - 60 * 1000);
        logStructuredEvent("openrouter.account_tier", { action: "refresh", status: "failed", code: `HTTP_${res.status}` });
      }
    } catch (err) {
      accountTierState.checkedAt = now - (TIER_CACHE_TTL_MS - 60 * 1000); // Retry after 60s instead of every call
      logStructuredEvent("openrouter.account_tier", { action: "refresh", status: "failed", code: err?.code || "ACCOUNT_TIER_CHECK_FAILED" });
    }
    return accountTierState;
  })();
  accountTierRefreshPromise = refreshPromise;
  refreshPromise.finally(() => {
    if (accountTierRefreshPromise === refreshPromise) accountTierRefreshPromise = null;
  }).catch(() => {});

  return useStaleSnapshot ? accountTierState : refreshPromise;
}

function isModelQuarantined(model) {
  if (BLOCKED_MODELS.has(model)) return true;
  const entry = deadModelCache.get(model);
  if (!entry) return false;
  if (Date.now() > entry.expiresAt) {
    deadModelCache.delete(model);
    return false;
  }
  return true;
}

function quarantineModel(model, reason, status = 0) {
  let ttlMs = 2 * 60 * 1000; // Default 2m for transient errors
  if (status === 404 || status === 410 || status === 403) {
    ttlMs = 60 * 60 * 1000; // 60m for missing/harness-locked models
  } else if (status === 402) {
    ttlMs = 30 * 60 * 1000; // 30m for unfunded paid models
  } else if (status === 429) {
    ttlMs = 90 * 1000; // 90s for upstream rate-limits so they recover fast
  }
  logStructuredEvent("openrouter.model_health", { model, action: "quarantine", status: String(status || "error"), code: "MODEL_QUARANTINED" });
  // Provider response bodies can echo request context; only retain a status
  // summary for the signed-in model health view.
  deadModelCache.set(model, { expiresAt: Date.now() + ttlMs, reason: status ? `Upstream HTTP ${status}` : "Model temporarily unavailable", status });
}

function recordModelOutcome(model, { ok, latencyMs, status = 200, error = null }) {
  globalMetrics.totalCalls += 1;
  if (ok) globalMetrics.totalSuccesses += 1;
  else globalMetrics.totalFailures += 1;

  const prev = modelHealthStats.get(model) || {
    calls: 0,
    successes: 0,
    failures: 0,
    avgLatencyMs: null,
    lastLatencyMs: null,
    lastStatus: null,
    lastError: null,
    updatedAt: 0,
  };
  const calls = prev.calls + 1;
  const successes = prev.successes + (ok ? 1 : 0);
  const failures = prev.failures + (ok ? 0 : 1);
  const avgLatencyMs =
    ok && typeof latencyMs === "number"
      ? prev.avgLatencyMs === null
        ? Math.round(latencyMs)
        : Math.round(prev.avgLatencyMs * 0.65 + latencyMs * 0.35)
      : prev.avgLatencyMs;

  modelHealthStats.set(model, {
    calls,
    successes,
    failures,
    avgLatencyMs,
    lastLatencyMs: latencyMs ?? prev.lastLatencyMs,
    lastStatus: status,
    lastError: ok ? null : (error || prev.lastError),
    updatedAt: Date.now(),
  });
}

function getModelScore(model) {
  const stat = modelHealthStats.get(model);
  if (!stat) return 0; // Neutral prior for untested models
  const successRate = stat.calls > 0 ? stat.successes / stat.calls : 1;
  const speedBonus = stat.avgLatencyMs ? Math.max(0, 2000 - stat.avgLatencyMs) / 200 : 0;
  return successRate * 100 + speedBonus - stat.failures * 15;
}

function getModelHealthReport() {
  const stats = {};
  for (const [id, s] of modelHealthStats.entries()) {
    stats[id] = {
      ...s,
      quarantined: isModelQuarantined(id),
    };
  }
  const quarantined = [];
  for (const [id, q] of deadModelCache.entries()) {
    if (Date.now() <= q.expiresAt) {
      quarantined.push({ id, status: q.status, reason: q.reason, remainingSec: Math.round((q.expiresAt - Date.now()) / 1000) });
    }
  }
  const hasMeasuredCalls = globalMetrics.totalCalls > 0;
  const completionRate = hasMeasuredCalls
    ? Number(((globalMetrics.totalSuccesses / globalMetrics.totalCalls) * 100).toFixed(1))
    : null;

  return {
    tier: isFreeTierAccount() ? "free" : "paid",
    freeOnly: isFreeOnlyMode(),
    account: accountTierState,
    usage: { ...usageMetrics, period: "since_server_start" },
    summary: {
      ...globalMetrics,
      completionRatePct: completionRate,
      errorRatePct: hasMeasuredCalls ? Number((100 - completionRate).toFixed(1)) : null,
    },
    quarantined,
    models: stats,
  };
}

function localFallbackRequestFromMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const latestUserIndex = list.findLastIndex((message) => message?.role === "user");
  if (latestUserIndex < 0) throw new Error("Offline fallback needs a current text request.");
  const current = list[latestUserIndex]?.content;
  if (typeof current !== "string" || !current.trim()) {
    throw new Error("The offline fallback cannot process image, audio, or other non-text attachments. Reconnect an AI model and retry.");
  }
  const history = list.slice(0, latestUserIndex).filter((message) =>
    message && (["user", "assistant"].includes(message.role) || isPlaybookMessage(message)),
  );
  return { message: current, history };
}

async function generateLocalFallbackFromMessages(messages) {
  const { generateLocalFallback } = require("./localBrain");
  return generateLocalFallback(localFallbackRequestFromMessages(messages));
}

function normalizeLocalFallbackResult(result) {
  const raw = typeof result?.content === "string"
    ? result.content.trim()
    : typeof result?.answer === "string"
      ? result.answer.trim()
      : "";
  const content = extractThinkBlocks(raw).clean;
  if (!content) return null;
  const model = result?.model || result?.routing?.model || "ollama/local";
  return {
    content,
    model,
    modelLabel: result?.modelLabel || result?.routing?.modelLabel || model,
    usage: result?.usage || null,
  };
}

/**
 * Maps a paid model ID to its configured free-tier specialist model
 * when the account is free-tier (avoids wasting 500ms+ on guaranteed 402s).
 */
function mapPaidToFreeSpecialist(model = "") {
  const id = model.toLowerCase();
  if (id.includes("vl") || id.includes("vision") || id.includes("image") || id.includes("pixtral")) {
    return "nvidia/nemotron-3.5-super-vl:free";
  }
  if (id.includes("code") || id.includes("coder") || id.includes("devstral") || id.includes("sonnet")) {
    return "nvidia/nemotron-3-ultra-550b-a55b:free";
  }
  if (id.includes("opus") || id.includes("o3") || id.includes("o4") || id.includes("r1") || id.includes("sol") || id.includes("pro") || id.includes("ultra") || id.includes("math")) {
    return "nvidia/nemotron-3-ultra-550b-a55b:free";
  }
  if (id.includes("luna") || id.includes("mini") || id.includes("nano") || id.includes("haiku") || id.includes("lite")) {
    return "nvidia/nemotron-3-ultra-550b-a55b:free";
  }
  if (id.includes("qwen") || id.includes("ernie")) {
    return "google/gemma-4-31b-it:free";
  }
  if (id.includes("fable") || id.includes("grok") || id.includes("creative")) {
    return "google/gemma-4-31b-it:free";
  }
  return "nvidia/nemotron-3-ultra-550b-a55b:free";
}

function messagesContainImages(messages = []) {
  return messages.some(
    (m) => Array.isArray(m?.content) && m.content.some((part) => part?.type === "image_url")
  );
}

function isTextOnlyPayload(messages = [], tools = null) {
  if (!Array.isArray(messages)) return false;
  for (const message of messages) {
    if (typeof message?.content === "string") continue;
    if (!Array.isArray(message?.content) || message.content.some((part) => part?.type !== "text" || typeof part?.text !== "string")) return false;
  }
  return tools === null || Array.isArray(tools);
}

async function preparePaidRequest(model, messages, maxTokens, tools = null) {
  if (isModelFree(model)) return { reservation: null, provider: null };
  if (isFreeOnlyMode()) {
    const error = new Error("A paid OpenRouter model is blocked because SIA is in free-only mode.");
    error.paidBudgetBlocked = true;
    throw error;
  }
  if (!isTextOnlyPayload(messages, tools)) {
    const error = new Error("Paid multimodal requests are disabled by the daily spend guard; use a free model or text-only input.");
    error.paidBudgetBlocked = true;
    throw error;
  }
  let limitUsd;
  try { limitUsd = parseDailyLimit(); }
  catch (error) { error.paidBudgetBlocked = true; throw error; }
  const payloadBytes = Buffer.byteLength(JSON.stringify({ messages, tools }), "utf8");
  const promptTokensCeiling = Math.max(1, payloadBytes);
  const completionTokensCeiling = Math.max(1, Math.floor(Number(maxTokens) || 1));
  let reservation;
  try {
    reservation = await spendBudget.reserve(limitUsd);
  } catch (error) {
    error.paidBudgetBlocked = true;
    throw error;
  }
  const priceShareUsd = reservation.amountUsd * 0.49;
  return {
    reservation,
    provider: {
      max_price: {
        prompt: Number((priceShareUsd * 1_000_000 / promptTokensCeiling).toPrecision(10)),
        completion: Number((priceShareUsd * 1_000_000 / completionTokensCeiling).toPrecision(10)),
      },
    },
  };
}

async function settlePaidRequest(reservation, usage) {
  if (reservation) await spendBudget.settle(reservation, usage?.cost);
}

async function releaseRejectedPaidRequest(reservation, status) {
  // A final 4xx (except 408, whose outcome may be ambiguous) means the
  // provider rejected the request before returning a completion. Free that
  // reservation so a corrected request can use the remaining daily budget.
  // Keep reservations for timeouts, network failures, and 5xx responses:
  // those may have reached inference even when SIA received no usage record.
  if (!reservation || status < 400 || status >= 500 || status === 408) return false;
  try {
    const released = await spendBudget.release(reservation);
    if (released) {
      logStructuredEvent("openrouter.budget", {
        action: "release",
        status: "released",
        code: "PROVIDER_REJECTED_REQUEST",
      });
    }
    return released;
  } catch (error) {
    // Preserve the provider error for the user; an unsuccessful release keeps
    // the reservation in place, which fails closed against accidental spend.
    logStructuredEvent("openrouter.budget", {
      action: "release",
      status: "failed",
      code: error?.code || "SPEND_RESERVATION_RELEASE_FAILED",
    });
    return false;
  }
}

function singleCandidateWhenPaid(models) {
  // A request can only reserve one daily allowance. Do not make hidden retries
  // or model failovers that could spend that allowance more than once.
  return !isFreeOnlyMode() && models.length > 1 ? models.slice(0, 1) : models;
}

/**
 * Builds an ordered, health-aware candidate list for a request.
 */
function buildCandidateModels({ requestedModel, messages = [], requireTools = false, strictModel = false }) {
  const hasImages = messagesContainImages(messages);
  const freeOnly = isFreeOnlyMode();

  let fallbackPool;
  if (freeOnly) {
    fallbackPool = hasImages
      ? FREE_FALLBACK_VISION_MODELS
      : requireTools
        ? FREE_FALLBACK_TOOL_MODELS
        : FREE_FALLBACK_MODELS;
  } else {
    fallbackPool = hasImages
      ? PAID_FALLBACK_VISION_MODELS
      : requireTools
        ? PAID_FALLBACK_TOOL_MODELS
        : PAID_FALLBACK_MODELS;
  }

  let primary = requestedModel;
  if (freeOnly && primary && !isModelFree(primary) && !strictModel) {
    primary = mapPaidToFreeSpecialist(primary);
  }

  // A manual model choice is an explicit user override. Never silently send
  // that request to a different provider/model when the chosen model fails.
  if (strictModel) return primary ? [primary] : [];

  // Sort backups by live observed health & speed while preserving default order on ties
  const rankedBackups = [...fallbackPool].sort((a, b) => getModelScore(b) - getModelScore(a));
  const pool = primary ? [primary, ...rankedBackups.filter((m) => m !== primary)] : rankedBackups;

  const active = pool.filter((m) => !isModelQuarantined(m));
  return active.length > 0 ? active : pool.filter((m) => !BLOCKED_MODELS.has(m));
}

/**
 * Strips <think>...</think> blocks from complete text, returning { clean, reasoning }.
 */
function extractThinkBlocks(rawText = "") {
  let reasoning = "";
  const clean = String(rawText)
    .replace(/<think>([\s\S]*?)(?:<\/think>|$)/gi, (_, inner) => {
      reasoning += (reasoning ? "\n" : "") + inner.trim();
      return "";
    })
    .trim();
  return { clean, reasoning };
}

// fetch resolves at the headers. Keep the deadline through JSON and error
// bodies. Successful event streams have their own per-read idle timeout.
async function fetchWithTimeout(url, options, timeoutMs = 10000, { signal, stream } = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(Object.assign(
    new Error("AI provider request timed out"), { code: "AI_PROVIDER_TIMEOUT" }
  )), timeoutMs);
  timeoutId.unref?.();
  const requestSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  try {
    const res = await fetch(url, { ...options, signal: requestSignal });
    if (stream && res.ok) {
      clearTimeout(timeoutId);
      return res;
    }
    const read = async method => {
      try {
        return await res[method]();
      } catch (error) {
        requestSignal.throwIfAborted();
        throw error;
      } finally {
        clearTimeout(timeoutId);
      }
    };
    return {
      ok: res.ok, status: res.status,
      json: () => read("json"),
      text: () => read("text"),
      discard() {
        clearTimeout(timeoutId);
        if (res.body && !res.body.locked) void res.body.cancel().catch(() => {});
      },
    };
  } catch (err) {
    clearTimeout(timeoutId);
    requestSignal.throwIfAborted();
    throw err;
  }
}

/**
 * Retries transient 5xx / network errors up to maxRetries with exponential backoff.
 */
async function fetchWithTransientRetry(makeFetch, { maxRetries = 1, baseDelayMs = 250, signal = null } = {}) {
  let attempt = 0;
  while (true) {
    signal?.throwIfAborted();
    try {
      const res = await makeFetch();
      if ((res.status >= 500 || res.status === 408) && attempt < maxRetries && !signal?.aborted) {
        res.discard();
        attempt += 1;
        globalMetrics.retryCount += 1;
        await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, attempt - 1)));
        continue;
      }
      return res;
    } catch (err) {
      if (signal?.aborted || attempt >= maxRetries) throw err;
      attempt += 1;
      globalMetrics.retryCount += 1;
      await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, attempt - 1)));
    }
  }
}

function handleErrorStatus(currentModel, status, errText) {
  const lower = (errText || "").toLowerCase();
  if (status === 402 && (lower.includes("never purchased credits") || lower.includes("insufficient credits"))) {
    accountTierState.isFreeTier = true;
    accountTierState.neverPurchasedCredits = true;
    quarantineModel(currentModel, errText.slice(0, 120), 402);
  } else if (status === 429 && (lower.includes("free-models-per-day") || lower.includes("per-day"))) {
    accountTierState.freeDailyRemaining = 0;
    accountTierState.freeQuotaExhaustedUntil = Date.now() + 2 * 60 * 1000;
    quarantineModel(currentModel, "daily free quota exhausted", 429);
  } else if (status === 403 || status === 404 || status === 410 || status === 429 || status >= 500) {
    quarantineModel(currentModel, errText.slice(0, 120), status);
  }
}

function isFreeQuotaExhausted() {
  return (
    isFreeTierAccount() &&
    (accountTierState.freeDailyRemaining === 0 || Date.now() < (accountTierState.freeQuotaExhaustedUntil || 0))
  );
}

function freeQuotaExhaustedError() {
  const error = new Error("OpenRouter's daily free-model request quota is exhausted.");
  error.code = "FREE_DAILY_QUOTA_EXHAUSTED";
  return error;
}

/**
 * Streams chat completions from OpenRouter via Server-Sent Events (SSE).
 * Calls onChunk({ type, content, text, model, done }) as tokens arrive.
 * Automatically routes <think>...</think> and reasoning_content to the reasoning channel.
 */
async function streamOpenRouterCompletion({
  model,
  messages,
  max_tokens = 1500,
  temperature = 0.7,
  onChunk,
  strictModel = false,
  deepReasoning = false,
  signal = null,
  localFallback = null,
}) {
  const requestStartedAt = Date.now();
  let lastLocalError;
  const completeLocally = async () => {
    if (strictModel) return null;
    const fallbackProviders = [];
    if (typeof localFallback === "function") {
      fallbackProviders.push(() => localFallback({ messages, max_tokens, temperature }));
    }
    fallbackProviders.push(() => generateLocalFallbackFromMessages(messages));

    for (const runFallback of fallbackProviders) {
      let localResult;
      try {
        localResult = normalizeLocalFallbackResult(await runFallback());
      } catch (localError) {
        lastLocalError = localError;
        logStructuredEvent("openrouter.local_model", { action: "fallback", status: "failed", code: localError?.code || "LOCAL_MODEL_UNAVAILABLE" });
        continue;
      }
      if (!localResult) continue;
      if (onChunk) {
        onChunk({ type: "token", content: localResult.content, model: localResult.model });
        onChunk({ type: "done", content: localResult.content, reasoning: "", model: localResult.model, done: true });
      }
      return {
        answer: localResult.content,
        reasoning: "",
        model: localResult.model,
        modelLabel: localResult.modelLabel,
        latencyMs: Date.now() - requestStartedAt,
        usage: localResult.usage,
      };
    }
    return null;
  };

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    const localResult = await completeLocally();
    if (localResult) return localResult;
    throw new Error("Missing OPENROUTER_API_KEY. Add it to your .env file.");
  }

  // Ensure tier detection ran at least once
  if (accountTierState.checkedAt === 0) {
    await refreshAccountTier();
  }

  assertModelAllowed(model, strictModel);

  const modelsToTry = singleCandidateWhenPaid(buildCandidateModels({ requestedModel: model, messages, strictModel }));
  let lastError = null;
  let paidRequestWasAttempted = false;

  for (const currentModel of modelsToTry) {
    if (signal?.aborted) throw new Error("Stream aborted by client.");
    if (isFreeQuotaExhausted() && isModelFree(currentModel)) {
      logStructuredEvent("openrouter.quota", { action: "stream", status: "exhausted", code: "FREE_DAILY_QUOTA_EXHAUSTED" });
      lastError = freeQuotaExhaustedError();
      break;
    }
    let effectiveMaxTokens = max_tokens;
    let paidRequest = null;
    const tStart = Date.now();
    let emittedOutput = false;
    try {
      paidRequest = await preparePaidRequest(currentModel, messages, effectiveMaxTokens);
      paidRequestWasAttempted = Boolean(paidRequest.reservation);
      const makeRequest = (tokensLimit) =>
        fetchWithTimeout(
          OPENROUTER_URL,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
              "HTTP-Referer": process.env.APP_URL || "http://localhost:3000",
              "X-Title": "Sia AI Autonomous Orchestrator",
            },
            body: JSON.stringify({
              model: currentModel,
              messages,
              max_tokens: tokensLimit,
              temperature,
              stream: true,
              usage: { include: true },
              ...(paidRequest.provider ? { provider: paidRequest.provider } : {}),
              ...(deepReasoning ? {} : { reasoning: { effort: "low" } }),
            }),
          },
          30000,
          { signal, stream: true }
        );

      let response = paidRequest.reservation
        ? await makeRequest(effectiveMaxTokens)
        : await fetchWithTransientRetry(() => makeRequest(effectiveMaxTokens), { signal });

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        const affordMatch = errText.match(/can only afford (\d+)/i);
        if (!paidRequest.reservation && affordMatch && Number(affordMatch[1]) > 50) {
          effectiveMaxTokens = Math.max(50, Number(affordMatch[1]) - 20);
          response = await makeRequest(effectiveMaxTokens);
        }
        if (!response.ok) {
          const finalErr = await response.text().catch(() => errText);
          handleErrorStatus(currentModel, response.status, finalErr || errText);
          await releaseRejectedPaidRequest(paidRequest.reservation, response.status);
          recordModelOutcome(currentModel, {
            ok: false,
            latencyMs: Date.now() - tStart,
            status: response.status,
            error: `Upstream HTTP ${response.status}`,
          });
          throw new Error(`Model ${currentModel} stream returned ${response.status}: ${(finalErr || errText).slice(0, 200)}`);
        }
      }

      if (!response.body) {
        throw new Error(`Model ${currentModel} returned empty streaming body.`);
      }

      let fullContent = "";
      let fullReasoning = "";
      let inThinkTag = false;
      let pendingTagBuf = "";
      let responseUsage = null;

      const emitContent = (chunk) => {
        if (!chunk) return;
        emittedOutput = true;
        fullContent += chunk;
        if (onChunk) onChunk({ type: "token", content: chunk, model: currentModel });
      };
      const emitReasoning = (chunk) => {
        if (!chunk) return;
        fullReasoning += chunk;
        if (onChunk) onChunk({ type: "reasoning", text: chunk, model: currentModel });
      };

      // Incremental <think>...</think> parser so reasoning never leaks into final answer
      const processContentDelta = (text) => {
        pendingTagBuf += text;
        while (pendingTagBuf.length > 0) {
          if (!inThinkTag) {
            const openIdx = pendingTagBuf.search(/<think>/i);
            if (openIdx === -1) {
              // Keep last 6 chars in case "<think" is split across chunks
              const safeLen = Math.max(0, pendingTagBuf.length - 6);
              if (safeLen > 0) {
                emitContent(pendingTagBuf.slice(0, safeLen));
                pendingTagBuf = pendingTagBuf.slice(safeLen);
              }
              break;
            }
            if (openIdx > 0) emitContent(pendingTagBuf.slice(0, openIdx));
            pendingTagBuf = pendingTagBuf.slice(openIdx + 7);
            inThinkTag = true;
          } else {
            const closeIdx = pendingTagBuf.search(/<\/think>/i);
            if (closeIdx === -1) {
              const safeLen = Math.max(0, pendingTagBuf.length - 7);
              if (safeLen > 0) {
                emitReasoning(pendingTagBuf.slice(0, safeLen));
                pendingTagBuf = pendingTagBuf.slice(safeLen);
              }
              break;
            }
            if (closeIdx > 0) emitReasoning(pendingTagBuf.slice(0, closeIdx));
            pendingTagBuf = pendingTagBuf.slice(closeIdx + 8);
            inThinkTag = false;
          }
        }
      };

      for await (const parsed of readProviderStream(response.body, { signal })) {
        if (parsed.usage && typeof parsed.usage === "object") {
          responseUsage = parsed.usage;
          recordUsage(responseUsage);
        }
        const delta = parsed.choices?.[0]?.delta;
        if (!delta) continue;
        const reasoning = delta.reasoning_content || delta.reasoning;
        if (reasoning) emitReasoning(reasoning);
        if (delta.content) processContentDelta(delta.content);
      }

      // Flush remaining tag buffer
      if (pendingTagBuf) {
        if (inThinkTag) emitReasoning(pendingTagBuf);
        else emitContent(pendingTagBuf);
      }

      const trimmedAnswer = fullContent.trim();
      if (!trimmedAnswer) {
        quarantineModel(currentModel, "streamed empty content (reasoning exhausted tokens)", 429);
        recordModelOutcome(currentModel, { ok: false, latencyMs: Date.now() - tStart, status: 200, error: "empty content" });
        throw new Error(`Model ${currentModel} streamed empty content.`);
      }

      await settlePaidRequest(paidRequest.reservation, responseUsage);

      recordModelOutcome(currentModel, { ok: true, latencyMs: Date.now() - tStart, status: 200 });

      if (onChunk) {
        onChunk({
          type: "done",
          content: trimmedAnswer,
          reasoning: fullReasoning.trim(),
          model: currentModel,
          done: true,
        });
      }

      return {
        answer: trimmedAnswer,
        reasoning: fullReasoning.trim(),
        model: currentModel,
        usage: responseUsage,
      };
    } catch (err) {
      if (signal?.aborted || emittedOutput || err.code === "AI_RESPONSE_FILTERED") throw err;
      logStructuredEvent("openrouter.completion", { model: currentModel, action: "stream", status: "failed", code: err?.code || "MODEL_REQUEST_FAILED" });
      lastError = err;
    }
  }

  if (strictModel) {
    throw lastError || new Error(`The selected model ${model} could not complete this request.`);
  }
  if (lastError?.paidBudgetBlocked || paidRequestWasAttempted) throw lastError;

  if (typeof localFallback === "function") {
    const localResult = await completeLocally();
    if (localResult) return localResult;
    if (lastError?.code === "FREE_DAILY_QUOTA_EXHAUSTED" || /\breturned\s+429\b/i.test(lastError?.message || "")) throw lastError;
    // Both the PC and server fallback already ran. Don't repeat inference.
    throw lastLocalError || lastError || new Error("No local model could answer this request.");
  }

  // Offline fallback is available only for automatic routing, never a manual model override.
  logStructuredEvent("openrouter.fallback", { action: "stream", status: "local" });
  const { generateLocalFallback } = require("./localBrain");
  let localResult;
  try {
    localResult = await generateLocalFallback(localFallbackRequestFromMessages(messages));
  } catch (fallbackError) {
    if (lastError?.code === "FREE_DAILY_QUOTA_EXHAUSTED" || /\breturned\s+429\b/i.test(lastError?.message || "")) throw lastError;
    throw fallbackError;
  }

  if (onChunk) {
    onChunk({ type: "token", content: localResult.answer, model: localResult.routing.modelLabel });
    onChunk({
      type: "done",
      content: localResult.answer,
      reasoning: "",
      model: localResult.routing.modelLabel,
      done: true,
    });
  }

  return {
    answer: localResult.answer,
    reasoning: "",
    model: localResult.routing.modelLabel,
    modelLabel: localResult.routing.modelLabel,
    latencyMs: Date.now() - requestStartedAt,
  };
}

/**
 * Standard non-streaming chat completion with health-ranked failover & clean output.
 */
async function callOpenRouter({
  model,
  messages,
  max_tokens = 1400,
  temperature = 0.7,
  strictModel = false,
  returnMetadata = false,
  deepReasoning = false,
}) {
  const requestStartedAt = Date.now();
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    if (strictModel) throw new Error("Missing OPENROUTER_API_KEY. Add it to your .env file.");
    let localResult;
    try {
      localResult = await generateLocalFallbackFromMessages(messages);
    } catch (fallbackError) {
      if (/Cloud AI models are unavailable and no local Ollama model is responding/i.test(fallbackError?.message || "")) {
        throw new Error("Missing OPENROUTER_API_KEY and no local Ollama model is responding.");
      }
      throw fallbackError;
    }
    const normalized = normalizeLocalFallbackResult(localResult);
    if (!normalized) throw new Error("The local model returned an empty response.");
    if (returnMetadata) {
      return {
        ...normalized,
        reasoning: "",
        latencyMs: Date.now() - requestStartedAt,
      };
    }
    return normalized.content;
  }

  if (accountTierState.checkedAt === 0) {
    await refreshAccountTier();
  }

  assertModelAllowed(model, strictModel);

  const modelsToTry = singleCandidateWhenPaid(buildCandidateModels({ requestedModel: model, messages, strictModel }));
  let lastError = null;
  let paidRequestWasAttempted = false;

  for (const currentModel of modelsToTry) {
    if (isFreeQuotaExhausted() && isModelFree(currentModel)) {
      logStructuredEvent("openrouter.quota", { action: "complete", status: "exhausted", code: "FREE_DAILY_QUOTA_EXHAUSTED" });
      lastError = freeQuotaExhaustedError();
      break;
    }
    let effectiveMaxTokens = max_tokens;
    let paidRequest = null;
    const tStart = Date.now();
    try {
      paidRequest = await preparePaidRequest(currentModel, messages, effectiveMaxTokens);
      paidRequestWasAttempted = Boolean(paidRequest.reservation);
      const makeRequest = (tokensLimit) =>
        fetchWithTimeout(
          OPENROUTER_URL,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
              "HTTP-Referer": process.env.APP_URL || "http://localhost:3000",
              "X-Title": "Sia AI Autonomous Orchestrator",
            },
            body: JSON.stringify({
              model: currentModel,
              messages,
              max_tokens: tokensLimit,
              temperature,
              usage: { include: true },
              ...(paidRequest.provider ? { provider: paidRequest.provider } : {}),
              ...(deepReasoning ? {} : { reasoning: { effort: "low" } }),
            }),
          },
          15000
        );

      let response = paidRequest.reservation
        ? await makeRequest(effectiveMaxTokens)
        : await fetchWithTransientRetry(() => makeRequest(effectiveMaxTokens));

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        const affordMatch = errText.match(/can only afford (\d+)/i);
        if (!paidRequest.reservation && affordMatch && Number(affordMatch[1]) > 50) {
          effectiveMaxTokens = Math.max(50, Number(affordMatch[1]) - 20);
          response = await makeRequest(effectiveMaxTokens);
        }
        if (!response.ok) {
          const finalErr = await response.text().catch(() => errText);
          handleErrorStatus(currentModel, response.status, finalErr || errText);
          await releaseRejectedPaidRequest(paidRequest.reservation, response.status);
          recordModelOutcome(currentModel, {
            ok: false,
            latencyMs: Date.now() - tStart,
            status: response.status,
          error: `Upstream HTTP ${response.status}`,
          });
          throw new Error(`Model ${currentModel} returned ${response.status}: ${(finalErr || errText).slice(0, 200)}`);
        }
      }

      const data = await response.json();
      recordUsage(data?.usage);
      await settlePaidRequest(paidRequest.reservation, data?.usage);
      assertCompleteFinishReason(data?.choices?.[0]?.finish_reason);
      const rawContent = data?.choices?.[0]?.message?.content;
      const rawReasoning = data?.choices?.[0]?.message?.reasoning_content || data?.choices?.[0]?.message?.reasoning || "";

      const { clean, reasoning } = extractThinkBlocks(typeof rawContent === "string" ? rawContent : "");
      if (!clean) {
        quarantineModel(currentModel, "empty content (reasoning exhausted tokens)", 429);
        recordModelOutcome(currentModel, { ok: false, latencyMs: Date.now() - tStart, status: 200, error: "empty content" });
        throw new Error(`Model ${currentModel} returned empty content`);
      }

      const latencyMs = Date.now() - tStart;
      recordModelOutcome(currentModel, { ok: true, latencyMs, status: 200 });

      if (returnMetadata) {
        return {
          content: clean,
          reasoning: (rawReasoning + "\n" + reasoning).trim(),
          model: currentModel,
          latencyMs,
          usage: data?.usage || null,
        };
      }
      return clean;
    } catch (err) {
      logStructuredEvent("openrouter.completion", { model: currentModel, action: "complete", status: "failed", code: err?.code || "MODEL_REQUEST_FAILED" });
      if (err.code === "AI_RESPONSE_FILTERED") throw err;
      lastError = err;
    }
  }

  if (strictModel) {
    throw lastError || new Error(`The selected model ${model} could not complete this request.`);
  }
  if (lastError?.paidBudgetBlocked || paidRequestWasAttempted) throw lastError;

  // Offline fallback is available only for automatic routing, never a manual model override.
  logStructuredEvent("openrouter.fallback", { action: "complete", status: "local" });
  let localResult;
  try {
    localResult = await generateLocalFallbackFromMessages(messages);
  } catch (fallbackError) {
    if (lastError?.code === "FREE_DAILY_QUOTA_EXHAUSTED" || /\breturned\s+429\b/i.test(lastError?.message || "")) throw lastError;
    throw fallbackError;
  }
  if (returnMetadata) {
    return {
      content: localResult.answer,
      reasoning: "",
      model: localResult.routing.model,
      modelLabel: localResult.routing.modelLabel,
      latencyMs: Date.now() - requestStartedAt,
    };
  }
  return localResult.answer;
}

/**
 * Tool-calling flow for device control with smart health caching & rapid failover.
 */
async function callOpenRouterWithTools({ model, messages, tools, max_tokens = 2048, temperature = 0.2 }) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("Missing OPENROUTER_API_KEY. Add it to your .env file.");
  }

  if (accountTierState.checkedAt === 0) {
    await refreshAccountTier();
  }

  const modelsToTry = singleCandidateWhenPaid(buildCandidateModels({ requestedModel: model, messages, requireTools: true }));
  let lastError = null;

  for (const currentModel of modelsToTry) {
    if (isFreeQuotaExhausted() && isModelFree(currentModel)) {
      logStructuredEvent("openrouter.quota", { action: "tools", status: "exhausted", code: "FREE_DAILY_QUOTA_EXHAUSTED" });
      lastError = freeQuotaExhaustedError();
      break;
    }
    const tStart = Date.now();
    let paidRequest = null;
    try {
      paidRequest = await preparePaidRequest(currentModel, messages, max_tokens, tools);
      const response = await fetchWithTimeout(
        OPENROUTER_URL,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": process.env.APP_URL || "http://localhost:3000",
            "X-Title": "Sia AI Autonomous Orchestrator",
          },
          body: JSON.stringify({
            model: currentModel,
            messages,
            tools,
            max_tokens,
            temperature,
            reasoning: { effort: "low" },
            usage: { include: true },
            ...(paidRequest.provider ? { provider: paidRequest.provider } : {}),
          }),
        },
        12000
      );

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        handleErrorStatus(currentModel, response.status, errText);
        await releaseRejectedPaidRequest(paidRequest.reservation, response.status);
        if (response.status === 400) {
          quarantineModel(currentModel, errText.slice(0, 120), 400);
        }
        recordModelOutcome(currentModel, {
          ok: false,
          latencyMs: Date.now() - tStart,
          status: response.status,
          error: `Upstream HTTP ${response.status}`,
        });
        throw new Error(`Tool Model ${currentModel} returned ${response.status}: ${errText.slice(0, 200)}`);
      }

      const data = await response.json();
      await settlePaidRequest(paidRequest.reservation, data?.usage);
      recordUsage(data?.usage);
      assertCompleteFinishReason(data?.choices?.[0]?.finish_reason);
      const message = data?.choices?.[0]?.message;
      if (!message) {
        throw new Error(`Tool Model ${currentModel} returned empty message`);
      }

      // Clean any inline <think> tags from final plain-text replies
      if (message.content) {
        message.content = extractThinkBlocks(message.content).clean;
      }
      if (!message.content && !message.tool_calls?.length) {
        throw new Error("Tool model returned no answer or action.");
      }

      const latencyMs = Date.now() - tStart;
      recordModelOutcome(currentModel, { ok: true, latencyMs, status: 200 });
      return { ...message, model: currentModel, latencyMs, usage: data?.usage || null };
    } catch (err) {
      logStructuredEvent("openrouter.completion", { model: currentModel, action: "tools", status: "failed", code: err?.code || "MODEL_REQUEST_FAILED" });
      if (err.paidBudgetBlocked || err.code === "AI_RESPONSE_FILTERED") throw err;
      lastError = err;
    }
  }

  const error = new Error(lastError
    ? `All candidate tool models failed. Last error: ${lastError.message}`
    : "All candidate tool models failed without a provider response.");
  if (lastError?.code) error.code = lastError.code;
  throw error;
}

async function getSpendBudgetStatus() {
  return spendBudget.getStatus(parseDailyLimit());
}

function setSpendBudgetForTesting(budget = null) {
  spendBudget = budget || createSpendBudget();
}

module.exports = {
  callOpenRouter,
  callOpenRouterWithTools,
  streamOpenRouterCompletion,
  refreshAccountTier,
  isFreeTierAccount,
  isFreeQuotaExhausted,
  isModelQuarantined,
  getModelHealthReport,
  getModelScore,
  mapPaidToFreeSpecialist,
  isFreeOnlyMode,
  FREE_FALLBACK_MODELS,
  FREE_FALLBACK_TOOL_MODELS,
  FREE_FALLBACK_VISION_MODELS,
  PAID_FALLBACK_MODELS,
  getSpendBudgetStatus,
  setSpendBudgetForTesting,
};
