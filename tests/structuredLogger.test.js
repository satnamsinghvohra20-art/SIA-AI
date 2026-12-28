const test = require("node:test");
const assert = require("node:assert/strict");
const { logStructuredEvent } = require("../server/structuredLogger");

test("structured logs keep operational fields and discard user text and unlisted data", () => {
  const lines = [];
  const event = logStructuredEvent("device_agent.tool", {
    requestId: "req-123",
    action: "send_whatsapp_message",
    status: "failed",
    durationMs: 25,
    message: "private message text",
    args: { password: "private password" },
    code: "provider error included private token abc123",
    port: 3000,
  }, { log: (line) => lines.push(line) });

  assert.deepEqual(event, {
    event: "device_agent.tool",
    requestId: "req-123",
    action: "send_whatsapp_message",
    status: "failed",
    durationMs: 25,
    code: "ERROR",
    port: 3000,
  });
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines[0], /private message text|private password|private token|"args"/);
});
