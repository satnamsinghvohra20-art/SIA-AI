const MEMORY_INDEPENDENT_API_PATHS = new Set([
  "/api/login",
  "/api/logout",
  "/api/auth-status",
  "/api/health",
]);

function createMemoryInitialization({
  initialize,
  now = () => Date.now(),
  retryDelayMs = 1_000,
  maxRetryDelayMs = 30_000,
} = {}) {
  if (typeof initialize !== "function") throw new TypeError("initialize must be a function");

  let currentAttempt = null;
  let retryAfter = 0;
  let nextRetryDelay = retryDelayMs;

  return function ensureInitialized() {
    if (currentAttempt) return currentAttempt;
    if (now() < retryAfter) {
      const error = new Error("SIA memory storage is waiting before its next retry.");
      error.code = "MEMORY_RETRY_BACKOFF";
      return Promise.reject(error);
    }

    currentAttempt = Promise.resolve().then(initialize).then((result) => {
      retryAfter = 0;
      nextRetryDelay = retryDelayMs;
      return result;
    }, (error) => {
      currentAttempt = null;
      retryAfter = now() + nextRetryDelay;
      nextRetryDelay = Math.min(nextRetryDelay * 2, maxRetryDelayMs);
      throw error;
    });
    return currentAttempt;
  };
}

function requiresMemoryPersistence(requestPath) {
  const pathname = String(requestPath || "").split("?", 1)[0];
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (!normalizedPath.startsWith("/api/")) return false;
  return !MEMORY_INDEPENDENT_API_PATHS.has(normalizedPath);
}

module.exports = { createMemoryInitialization, requiresMemoryPersistence };
