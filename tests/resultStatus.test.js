const test = require("node:test");
const assert = require("node:assert/strict");
const { actionResultSucceeded } = require("../server/deviceControl/resultStatus");

test("nested and compound device-action failures are reported as failures", () => {
  assert.equal(actionResultSucceeded({ ok: true, result: { success: false, error: "typing failed" } }), false);
  assert.equal(actionResultSucceeded({ open: { ok: true }, type: { ok: false, error: "focus lost" } }), false);
  assert.equal(actionResultSucceeded({ steps: [{ ok: true }, { error: "action failed" }] }), false);
});

test("successful nested device-action results remain successful", () => {
  assert.equal(actionResultSucceeded({ ok: true, result: { success: true, value: "done" } }), true);
  assert.equal(actionResultSucceeded({ open: { ok: true }, type: { ok: true } }), true);
  assert.equal(actionResultSucceeded({ screenshot: "captured" }), true);
});
