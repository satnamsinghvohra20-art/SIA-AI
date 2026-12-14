const assert = require("node:assert/strict");
const test = require("node:test");
const { ACTIONS } = require("../server/deviceControl/actionRegistry");
const { tryFastDispatch } = require("../server/fastDispatcher");

test("relative volume phrases preserve the requested amount in device actions", async () => {
  const envNames = ["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RENDER"];
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  const originalHandler = ACTIONS.adjust_volume.handler;
  const originalSetHandler = ACTIONS.set_volume.handler;
  const received = [];
  const setLevels = [];
  envNames.forEach((name) => delete process.env[name]);
  ACTIONS.adjust_volume.handler = async ({ delta }) => {
    received.push(delta);
    return { volume: 50 + delta, adjustedBy: delta, verified: true };
  };
  ACTIONS.set_volume.handler = async ({ level }) => {
    setLevels.push(level);
    return { volume: level, approximate: false };
  };

  try {
    const up = await tryFastDispatch("Sia, please increase the volume by 12%");
    const down = await tryFastDispatch("lower volume by 5");
    const defaultUp = await tryFastDispatch("volume up");
    const turnDown = await tryFastDispatch("turn the volume down by 7%");
    const exact = await tryFastDispatch("Sia, set the volume to 42%.");

    assert.deepEqual(received, [12, -5, 10, -7]);
    assert.deepEqual(setLevels, [42]);
    assert.equal(up.steps[0].action, "adjust_volume");
    assert.match(up.answer, /Raised volume by 12 points to 62%/);
    assert.match(down.answer, /Lowered volume by 5 points to 45%/);
    assert.deepEqual(defaultUp.steps[0].params, { delta: 10 });
    assert.deepEqual(turnDown.steps[0].params, { delta: -7 });
    assert.deepEqual(exact.steps[0].params, { level: 42 });
  } finally {
    ACTIONS.adjust_volume.handler = originalHandler;
    ACTIONS.set_volume.handler = originalSetHandler;
    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});

test("model tool schemas support exact volume, mute, and relative adjustment separately", () => {
  assert.deepEqual(ACTIONS.set_volume.params.required, []);
  assert.equal(ACTIONS.set_volume.params.properties.level.type, "number");
  assert.equal(ACTIONS.set_volume.params.properties.mute.type, "boolean");
  assert.deepEqual(ACTIONS.adjust_volume.params.required, ["delta"]);
  assert.equal(ACTIONS.adjust_volume.params.properties.delta.type, "number");
});
