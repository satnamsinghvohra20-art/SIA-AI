const assert = require("node:assert/strict");
const test = require("node:test");
const { isHostedRuntime } = require("../server/deviceControl/runtimeEnvironment");

test("deployed Railway revision metadata identifies the hosted runtime", () => {
  assert.equal(isHostedRuntime({ RAILWAY_GIT_COMMIT_SHA: "abc123" }), true);
  assert.equal(isHostedRuntime({ RAILWAY_GIT_COMMIT_SHA: "  " }), false);
  assert.equal(isHostedRuntime({}), false);
});
