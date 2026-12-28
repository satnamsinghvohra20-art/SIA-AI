const test = require("node:test");
const assert = require("node:assert/strict");
const { MAX_CHAT_MESSAGE_CHARS, validateChatMessage } = require("../server/chatValidation");

test("chat validation accepts normal messages and optional file-only turns", () => {
  assert.equal(validateChatMessage("hello"), null);
  assert.equal(validateChatMessage(undefined, { required: false }), null);
  assert.equal(validateChatMessage("x".repeat(MAX_CHAT_MESSAGE_CHARS)), null);
});

test("chat validation rejects missing, non-string, and oversized messages", () => {
  assert.equal(validateChatMessage("").status, 400);
  assert.equal(validateChatMessage({ text: "hello" }).status, 400);
  assert.equal(validateChatMessage("x".repeat(MAX_CHAT_MESSAGE_CHARS + 1)).status, 413);
  assert.equal(validateChatMessage("").status, 400);
});
