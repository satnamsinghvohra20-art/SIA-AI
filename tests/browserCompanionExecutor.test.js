const test = require("node:test");
const assert = require("node:assert/strict");
const browserBridge = require("../server/deviceControl/browserBridge");
const desktopBridge = require("../server/deviceControl/desktopBridge");
const { executeAction, BROWSER_COMPANION_ACTIONS } = require("../server/deviceControl/executor");

function preserveEnv(names) {
  return Object.fromEntries(names.map((name) => [name, process.env[name]]));
}

function restoreEnv(env) {
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

test("hosted browser reads and cart additions use the connected browser companion", async (t) => {
  const env = preserveEnv(["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RENDER"]);
  const originalBrowserConnected = browserBridge.isConnected;
  const originalBrowserSend = browserBridge.sendCommand;
  const originalDesktopConnected = desktopBridge.isConnected;
  const calls = [];
  process.env.RAILWAY_SERVICE_ID = "test-service";
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
  delete process.env.RENDER;
  browserBridge.isConnected = (sessionId) => sessionId === "browser-session";
  browserBridge.sendCommand = async (...args) => {
    calls.push(args);
    return args[1] === "SIA_DEVICE_ACTION" ? { visibleElements: [] } : {};
  };
  desktopBridge.isConnected = () => false;
  t.after(() => {
    restoreEnv(env);
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalBrowserSend;
    desktopBridge.isConnected = originalDesktopConnected;
  });

  assert.ok(BROWSER_COMPANION_ACTIONS.has("ui_read_screen"));
  const read = await executeAction("ui_read_screen", {}, { sessionId: "browser-session" });
  assert.deepEqual(read, { ok: true, result: { visibleElements: [] } });
  const add = await executeAction("add_to_cart", {
    store: "Amazon India", item: "iPhone 15 Pro Max 256GB", buttonText: "Add to Cart", x: 20, y: 30,
  }, { sessionId: "browser-session" });
  assert.equal(add.ok, true);
  assert.deepEqual(calls.map((call) => call[2].action), ["ui_read_screen", "add_to_cart"]);
  assert.ok(calls.every((call) => call[0] === "browser-session" && call[1] === "SIA_DEVICE_ACTION"));
});

test("hosted browser actions report the browser companion requirement when disconnected", async (t) => {
  const env = preserveEnv(["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RENDER"]);
  const originalBrowserConnected = browserBridge.isConnected;
  const originalDesktopConnected = desktopBridge.isConnected;
  process.env.RAILWAY_SERVICE_ID = "test-service";
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
  delete process.env.RENDER;
  browserBridge.isConnected = () => false;
  desktopBridge.isConnected = () => false;
  t.after(() => {
    restoreEnv(env);
    browserBridge.isConnected = originalBrowserConnected;
    desktopBridge.isConnected = originalDesktopConnected;
  });

  const result = await executeAction("ui_read_screen", {}, { sessionId: "offline-session" });
  assert.equal(result.ok, false);
  assert.match(result.error, /browser companion is not connected/i);
});
