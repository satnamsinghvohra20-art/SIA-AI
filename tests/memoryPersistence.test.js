const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { resolveDataDirectory } = require("../server/dataDirectory");
const { memoryKeyForPath, localFilesMissingFromRemote, synchronizeMemoryFiles } = require("../server/memoryPersistence");
const { toMemoryRecords } = require("../server/memoryImport");

const dataDirectory = resolveDataDirectory();

test("Neon persistence allowlist includes only SIA conversation and memory files", () => {
  assert.equal(memoryKeyForPath(path.join(dataDirectory, "knowledge.json")), "knowledge.json");
  assert.equal(memoryKeyForPath(path.join(dataDirectory, "sessions", "owner_session", "brain-state.json")), "sessions/owner_session/brain-state.json");
  assert.equal(memoryKeyForPath(path.join(dataDirectory, "sessions", "owner_session", "chat-history.jsonl")), "sessions/owner_session/chat-history.jsonl");
  assert.equal(memoryKeyForPath(path.join(dataDirectory, "sessions", "owner_session", "conversations.json")), "sessions/owner_session/conversations.json");
  assert.equal(memoryKeyForPath(path.join(dataDirectory, "sessions", "owner_session", "knowledge.json")), "sessions/owner_session/knowledge.json");
  assert.equal(memoryKeyForPath(path.join(dataDirectory, "sessions", `owner_session_${"a".repeat(32)}`, "chat-history.jsonl")), `sessions/owner_session_${"a".repeat(32)}/chat-history.jsonl`);
});

test("Neon persistence excludes device data, generated files, and traversal paths", () => {
  assert.equal(memoryKeyForPath(path.join(dataDirectory, "sessions", "owner_session", "brain.md")), null);
  assert.equal(memoryKeyForPath(path.join(dataDirectory, "sessions", "owner_session", "uploads.json")), null);
  assert.equal(memoryKeyForPath(path.join(dataDirectory, "device", "paired", "trusted.json")), null);
  assert.equal(memoryKeyForPath(path.resolve(dataDirectory, "sessions", "..", "..", "outside.json")), null);
  assert.equal(memoryKeyForPath(path.join(dataDirectory, "sessions", "owner_session", "nested", "knowledge.json")), null);
});

test("partial Neon databases preserve local-only chat files during startup", () => {
  const existingKey = "sessions/owner_session/chat-history.jsonl";
  const localOnlyKey = "sessions/owner_session_12345678123442348234123456789abc/brain-state.json";
  const localFiles = [
    { key: existingKey, content: "local older transcript" },
    { key: localOnlyKey, content: "new local conversation state" },
    { key: "device/paired/trusted.json", content: "outside the memory allowlist" },
  ];
  const missing = localFilesMissingFromRemote([
    { file_key: existingKey, content: "remote transcript" },
    { file_key: "../../outside.json", content: "invalid remote key" },
  ], localFiles);

  assert.deepEqual(missing, [localFiles[1]]);
  assert.deepEqual(localFilesMissingFromRemote([], localFiles), [localFiles[0], localFiles[1]]);
});

test("Neon startup restores valid rows and seeds allowlisted files missing from a partial database", async () => {
  const restored = [];
  const inserted = [];
  const events = [];
  const existingKey = "sessions/owner_session/chat-history.jsonl";
  const localOnlyKey = "sessions/owner_session_12345678123442348234123456789abc/brain-state.json";
  const result = await synchronizeMemoryFiles([
    { file_key: existingKey, content: "remote is authoritative for this key", updated_at: "2026-12-15T10:00:00.000Z" },
    { file_key: "../../outside.json", content: "reject this row" },
  ], [
    { key: existingKey, content: "old local copy", updatedAt: Date.parse("2026-12-15T09:00:00.000Z") },
    { key: localOnlyKey, content: "new local conversation" },
    { key: "device/paired/trusted.json", content: "not memory" },
  ], {
    writeLocal: async (key, content) => restored.push({ key, content }),
    insertRemote: async (file) => inserted.push(file),
    logEvent: (...event) => events.push(event),
  });

  assert.deepEqual(result, { restored: 1, seeded: 1, localWins: 0 });
  assert.deepEqual(restored, [{ key: existingKey, content: "remote is authoritative for this key" }]);
  assert.deepEqual(inserted, [{ key: localOnlyKey, content: "new local conversation" }]);
  assert.equal(events.length, 1);
  assert.equal(events[0][1].code, "INVALID_MEMORY_ROW");
});

test("Neon startup preserves and re-uploads a newer local conversation after a failed save", async () => {
  const key = "sessions/owner_session/chat-history.jsonl";
  const localTime = Date.parse("2026-12-15T11:00:00.000Z");
  const remoteTime = "2026-12-15T10:00:00.000Z";
  const restored = [];
  const uploaded = [];
  const result = await synchronizeMemoryFiles([
    { file_key: key, content: "stale cloud transcript", updated_at: remoteTime },
  ], [
    { key, content: "latest local transcript", updatedAt: localTime },
  ], {
    writeLocal: async (...args) => restored.push(args),
    updateRemote: async (file) => uploaded.push(file),
    insertRemote: async () => assert.fail("A conflicting row must be updated, not inserted."),
    logEvent: () => {},
  });

  assert.deepEqual(result, { restored: 0, seeded: 0, localWins: 1 });
  assert.deepEqual(restored, [], "startup must not overwrite the newer local transcript");
  assert.deepEqual(uploaded, [{ key, content: "latest local transcript", updatedAt: localTime }]);
});

test("startup prefers a readable chat list over a damaged copy, regardless of modification times", async () => {
  const key = "sessions/example/conversations.json";
  const valid = JSON.stringify({ conversations: [{ id: "default", title: "Saved" }] });
  const damaged = '{"conversations":[';
  for (const remoteValid of [true, false]) {
    const restored = [];
    const rejected = [];
    await synchronizeMemoryFiles([{
      file_key: key, content: remoteValid ? valid : damaged, updated_at: remoteValid ? 1 : 2,
    }], [{
      key, content: remoteValid ? damaged : valid, updatedAt: remoteValid ? 2 : 1,
    }], {
      writeLocal: async (_, text) => restored.push(text),
      insertRemote: assert.fail,
      updateRemote: assert.fail,
      logEvent: (_, detail) => rejected.push(detail.code),
    });
    assert.deepEqual(rejected, ["INVALID_CONVERSATION_INDEX"]);
    assert.deepEqual(restored, remoteValid ? [valid] : []);
  }
});

test("private SIA backup migration rebuilds only allowlisted chat and memory records", () => {
  const backup = {
    schemaVersion: 1,
    sessionId: "owner_session",
    knowledge: { user: { name: "Sir" }, facts: [] },
    conversations: [
      {
        conversation: { id: "default", title: "Earlier chat" },
        state: { chat_summary: "saved summary" },
        messages: [{ id: "m1", role: "user", content: "hello" }],
      },
      {
        conversation: { id: "12345678-1234-4234-8234-123456789abc", title: "New chat" },
        state: { chat_summary: "another summary" },
        messages: [{ id: "m2", role: "assistant", content: "hi" }],
      },
    ],
  };
  const records = toMemoryRecords(backup);
  assert.deepEqual(records.map((record) => record.key), [
    "sessions/owner_session/knowledge.json",
    "sessions/owner_session/brain-state.json",
    "sessions/owner_session/chat-history.jsonl",
    `sessions/owner_session_${"12345678123442348234123456789abc"}/brain-state.json`,
    `sessions/owner_session_${"12345678123442348234123456789abc"}/chat-history.jsonl`,
    "sessions/owner_session/conversations.json",
  ]);
  assert.match(records[2].content, /"content":"hello"/);
  assert.deepEqual(JSON.parse(records[5].content).conversations.map((item) => item.title), ["Earlier chat", "New chat"]);
  assert.throws(() => toMemoryRecords({ ...backup, sessionId: "../../outside" }), /valid SIA session id/);
  assert.throws(() => toMemoryRecords({ ...backup, conversations: [{ conversation: { id: "bad-id" } }] }), /invalid id/);
});
