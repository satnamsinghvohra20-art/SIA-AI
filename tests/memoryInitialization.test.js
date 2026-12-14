const test = require("node:test");
const assert = require("node:assert/strict");
const { createMemoryInitialization, requiresMemoryPersistence } = require("../server/memoryInitialization");

test("transient memory startup failures retry with backoff and share concurrent attempts", async () => {
  let currentTime = 1_000;
  let attempts = 0;
  const ensureInitialized = createMemoryInitialization({
    now: () => currentTime,
    retryDelayMs: 500,
    maxRetryDelayMs: 2_000,
    initialize: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("temporary database outage");
      return "connected";
    },
  });

  const failedAttempts = await Promise.allSettled([ensureInitialized(), ensureInitialized()]);
  assert.equal(attempts, 1, "concurrent requests should share one database initialization");
  assert.ok(failedAttempts.every((result) => result.status === "rejected"));
  await assert.rejects(ensureInitialized(), (error) => error.code === "MEMORY_RETRY_BACKOFF");
  assert.equal(attempts, 1, "the retry delay should prevent a request storm");

  currentTime += 500;
  assert.equal(await ensureInitialized(), "connected");
  assert.equal(await ensureInitialized(), "connected", "successful initialization should be reused");
  assert.equal(attempts, 2);
});

test("login and liveness routes do not depend on restored conversation memory", () => {
  for (const pathname of ["/api/login", "/api/login/", "/api/logout", "/api/auth-status", "/api/health"]) {
    assert.equal(requiresMemoryPersistence(pathname), false, pathname);
  }
  assert.equal(requiresMemoryPersistence("/api/history"), true);
  assert.equal(requiresMemoryPersistence("/api/chat?conversationId=latest"), true);
  assert.equal(requiresMemoryPersistence("/index.html"), false);
});
