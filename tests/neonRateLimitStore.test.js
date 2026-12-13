const test = require("node:test");
const assert = require("node:assert/strict");
const { createNeonRateLimitStore } = require("../server/neonRateLimitStore");

test("Neon login rate-limit store persists counters without storing raw client keys", async () => {
  const records = new Map();
  const statements = [];
  const createClient = () => ({
    async query(query, params = []) {
      const normalized = query.replace(/\s+/g, " ").trim();
      statements.push({ query: normalized, params });
      if (normalized.startsWith("INSERT INTO sia_login_rate_limits")) {
        const [keyHash] = params;
        const previous = records.get(keyHash);
        const resetTime = previous?.resetTime > new Date() ? previous.resetTime : new Date(Date.now() + 15 * 60 * 1000);
        const hitCount = previous?.resetTime > new Date() ? previous.hitCount + 1 : 1;
        records.set(keyHash, { hitCount, resetTime });
        return [{ hit_count: hitCount, reset_at: resetTime.toISOString() }];
      }
      if (normalized.startsWith("SELECT hit_count")) {
        const record = records.get(params[0]);
        return record && record.resetTime > new Date()
          ? [{ hit_count: record.hitCount, reset_at: record.resetTime.toISOString() }]
          : [];
      }
      if (normalized.startsWith("UPDATE sia_login_rate_limits")) {
        const record = records.get(params[0]);
        if (record) record.hitCount = Math.max(0, record.hitCount - 1);
        return [];
      }
      if (normalized.startsWith("DELETE FROM sia_login_rate_limits WHERE key_hash")) {
        records.delete(params[0]);
        return [];
      }
      return [];
    },
  });
  const store = createNeonRateLimitStore({
    connectionString: "postgres://test",
    secret: "unit-test-secret",
    createClient,
  });
  store.init({ windowMs: 15 * 60 * 1000 });

  const first = await store.increment("198.51.100.19");
  const second = await store.increment("198.51.100.19");
  assert.equal(first.totalHits, 1);
  assert.equal(second.totalHits, 2);
  assert.equal((await store.get("198.51.100.19")).totalHits, 2);

  const insertedKey = statements.find(({ query }) => query.startsWith("INSERT INTO sia_login_rate_limits")).params[0];
  assert.match(insertedKey, /^[a-f0-9]{64}$/);
  assert.notEqual(insertedKey, "198.51.100.19");

  await store.decrement("198.51.100.19");
  assert.equal((await store.get("198.51.100.19")).totalHits, 1);
  await store.resetKey("198.51.100.19");
  assert.equal(await store.get("198.51.100.19"), undefined);
  assert.equal(statements.some(({ query }) => query.startsWith("CREATE TABLE IF NOT EXISTS sia_login_rate_limits")), true);
});

test("Neon login rate-limit store requires a configured connection and secret", async () => {
  const missingConnection = createNeonRateLimitStore({ connectionString: "", secret: "secret" });
  await assert.rejects(missingConnection.increment("client"), /database connection is required/i);

  const missingSecret = createNeonRateLimitStore({
    connectionString: "postgres://test",
    secret: "",
    createClient: () => ({ query: async () => [] }),
  });
  await assert.rejects(missingSecret.increment("client"), /secret is required/i);
});

test("Neon rate-limit namespaces share storage without sharing client counters", async () => {
  const records = new Map();
  const statements = [];
  const database = {
    async query(query, params = []) {
      const normalized = query.replace(/\s+/g, " ").trim();
      statements.push({ query: normalized, params });
      if (normalized.startsWith("INSERT INTO sia_request_rate_limits")) {
        const [keyHash] = params;
        const previous = records.get(keyHash);
        const resetTime = previous?.resetTime > new Date() ? previous.resetTime : new Date(Date.now() + 60000);
        const hitCount = previous?.resetTime > new Date() ? previous.hitCount + 1 : 1;
        records.set(keyHash, { hitCount, resetTime });
        return [{ hit_count: hitCount, reset_at: resetTime.toISOString() }];
      }
      if (normalized.startsWith("SELECT hit_count")) {
        const record = records.get(params[0]);
        return record ? [{ hit_count: record.hitCount, reset_at: record.resetTime.toISOString() }] : [];
      }
      return [];
    },
  };
  const createClient = () => database;
  const chat = createNeonRateLimitStore({ connectionString: "postgres://test", secret: "shared-secret", createClient, tableName: "sia_request_rate_limits", namespace: "chat" });
  const media = createNeonRateLimitStore({ connectionString: "postgres://test", secret: "shared-secret", createClient, tableName: "sia_request_rate_limits", namespace: "media" });
  chat.init({ windowMs: 60000 });
  media.init({ windowMs: 60000 });

  assert.equal((await chat.increment("198.51.100.20")).totalHits, 1);
  assert.equal((await chat.increment("198.51.100.20")).totalHits, 2);
  assert.equal((await media.increment("198.51.100.20")).totalHits, 1);
  const insertHashes = statements.filter(({ query }) => query.startsWith("INSERT INTO sia_request_rate_limits")).map(({ params }) => params[0]);
  assert.equal(insertHashes[0], insertHashes[1]);
  assert.notEqual(insertHashes[0], insertHashes[2]);
  assert.equal(JSON.stringify(statements).includes("198.51.100.20"), false);
  assert.equal(statements.some(({ query }) => query.startsWith("CREATE TABLE IF NOT EXISTS sia_request_rate_limits")), true);
});

test("Neon rate-limit table names are restricted to safe SQL identifiers", () => {
  assert.throws(() => createNeonRateLimitStore({ tableName: "limits; DROP TABLE users" }), /invalid.*table name/i);
});
