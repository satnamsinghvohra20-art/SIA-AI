const test = require("node:test");
const assert = require("node:assert/strict");
const {quickReply} = require("../server/accounts/quickReply");

test("private chat handles complete everyday questions without a model or device", () => {
  assert.match(quickReply("Hello, Sia!"), /Sia/);
  assert.equal(quickReply("What is 23 times 19?"), "437");
  assert.equal(quickReply("999999999999 × 999999999999"), "999999999998000000000001");
  assert.equal(quickReply("-9 - 2"), "-11");
  assert.equal(quickReply("44 divided by 4"), "11");
  assert.match(quickReply("0/0"), /undefined/);
  const now = new Date("2026-01-01T22:45:00Z");
  assert.equal(quickReply("time","Asia/Kolkata",now),"04:15 (Asia/Kolkata)");
  assert.equal(quickReply("time","unrecognized",now),"22:45 (UTC)");
  for (const question of ["Hello, who wrote that?", "Explain 23 times 19", "time in Paris", "2 + 2 * 2", "Open my computer"]) {
    assert.equal(quickReply(question), null);
  }
});
