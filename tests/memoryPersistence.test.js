const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { resolveDataDirectory } = require("../server/dataDirectory");
const { memoryKeyForPath } = require("../server/memoryPersistence");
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
