const assert = require("node:assert/strict");
const test = require("node:test");
const { ACTIONS } = require("../server/deviceControl/actionRegistry");
const { executeAction } = require("../server/deviceControl/executor");

test("every registered device action has a usable tool definition and handler", () => {
  assert.ok(Object.keys(ACTIONS).length > 0, "the device registry should not be empty");
  for (const [name, action] of Object.entries(ACTIONS)) {
    assert.equal(typeof action.description, "string", `${name} needs a description`);
    assert.ok(action.description.trim(), `${name} needs a non-empty description`);
    assert.ok(["safe", "risky"].includes(action.risk), `${name} needs an explicit safe or risky classification`);
    assert.equal(typeof action.handler, "function", `${name} needs an executable handler`);
    assert.equal(action.params?.type, "object", `${name} needs an object parameter schema`);
    assert.ok(action.params.properties && typeof action.params.properties === "object", `${name} needs parameter properties`);
    assert.ok(action.params.required === undefined || Array.isArray(action.params.required), `${name} needs a valid required-parameter list`);
    for (const parameter of action.params.required || []) {
      assert.ok(parameter in action.params.properties, `${name} requires undeclared parameter ${parameter}`);
    }
  }
});

test("every risky registered action is blocked until owner confirmation", async () => {
  const hostVariables = ["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RENDER"];
  const originalEnv = Object.fromEntries(hostVariables.map((name) => [name, process.env[name]]));
  const riskyActions = Object.entries(ACTIONS).filter(([, action]) => action.risk === "risky");
  const originals = new Map(riskyActions.map(([name, action]) => [name, action.handler]));
  const calls = new Map(riskyActions.map(([name]) => [name, 0]));

  for (const name of hostVariables) delete process.env[name];
  for (const [name, action] of riskyActions) {
    action.handler = async () => {
      calls.set(name, calls.get(name) + 1);
      return { success: true };
    };
  }

  try {
    for (const [name] of riskyActions) {
      const blocked = await executeAction(name, {});
      assert.equal(blocked.needsConfirmation, true, `${name} should pause for approval`);
      assert.equal(blocked.ok, false, `${name} should not report completion before approval`);
      assert.equal(calls.get(name), 0, `${name} handler must not run before approval`);

      const approved = await executeAction(name, {}, { confirmed: true });
      assert.equal(approved.ok, true, `${name} should run after confirmation`);
      assert.equal(calls.get(name), 1, `${name} should run once after confirmation`);
    }
  } finally {
    for (const [name, handler] of originals) ACTIONS[name].handler = handler;
    for (const name of hostVariables) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});
