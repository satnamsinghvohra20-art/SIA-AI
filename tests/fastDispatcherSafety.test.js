const assert = require("node:assert/strict");
const test = require("node:test");
const { ACTIONS } = require("../server/deviceControl/actionRegistry");
const { needsApprovalBeforeFastDispatch, tryFastDispatch } = require("../server/fastDispatcher");

test("Enter and Return are deferred to approval instead of failing in fast dispatch", async () => {
  const envNames = ["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RENDER"];
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  const originalHandler = ACTIONS.ui_press_key.handler;
  const pressedKeys = [];
  for (const name of envNames) delete process.env[name];
  ACTIONS.ui_press_key.handler = async ({ key }) => {
    pressedKeys.push(key);
    return { success: true, key };
  };

  try {
    for (const command of ["press enter", "press the return key"]) {
      assert.equal(needsApprovalBeforeFastDispatch(command), true);
      const result = await tryFastDispatch(command);
      assert.equal(result.matched, false);
      assert.equal(result.deferredForApproval, true);
    }
    assert.deepEqual(pressedKeys, [], "no submit key should be sent before owner approval");

    const harmlessKey = await tryFastDispatch("press escape");
    assert.equal(harmlessKey.matched, true);
    assert.deepEqual(pressedKeys, ["escape"]);
  } finally {
    ACTIONS.ui_press_key.handler = originalHandler;
    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});
