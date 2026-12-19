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
    return args[2].action === "ui_read_screen" ? { visibleElements: [], url: "https://shop.example/item", cartReviewToken: "fresh" } : { clicked: true };
  };
  desktopBridge.isConnected = () => false;
  t.after(() => {
    restoreEnv(env);
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalBrowserSend;
    desktopBridge.isConnected = originalDesktopConnected;
  });

  assert.ok(BROWSER_COMPANION_ACTIONS.has("ui_read_screen"));
  const context = { sessionId: "browser-session", browserReview: {} };
  const read = await executeAction("ui_read_screen", {}, context);
  assert.deepEqual(read, { ok: true, result: { visibleElements: [], url: "https://shop.example/item" } });
  const add = await executeAction("add_to_cart", {
    store: "Amazon India", item: "iPhone 15 Pro Max 256GB", buttonText: "Add to Cart", x: 20, y: 30,
    _cartReview: "forged",
  }, context);
  assert.equal(add.ok, true);
  assert.equal(calls[1][2].params._cartReview, "fresh");
  assert.equal((await executeAction("add_to_cart", {}, context)).ok, false);
  assert.deepEqual(calls.map((call) => call[2].action), ["ui_read_screen", "add_to_cart"]);
  assert.ok(calls.every((call) => call[0] === "browser-session" && call[1] === "SIA_DEVICE_ACTION"));
});

test("hosted UI actions can target the PC even when the browser companion is also connected", async (t) => {
  const env = preserveEnv(["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RENDER"]);
  const calls = [];
  process.env.RAILWAY_SERVICE_ID = "test-service";
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
  delete process.env.RENDER;
  t.mock.method(browserBridge, "isConnected", () => true);
  const browserSend = t.mock.method(browserBridge, "sendCommand", async (...args) => { calls.push(["browser", ...args]); return { clicked: true }; });
  t.mock.method(desktopBridge, "isConnected", () => true);
  t.mock.method(desktopBridge, "sendCommand", async (...args) => { calls.push(["desktop", ...args]); return { clicked: true }; });
  t.after(() => restoreEnv(env));

  const result = await executeAction("ui_click", {
    x: 120, y: 240, buttonText: "Save", target: "desktop",
  }, { sessionId: "both-connected" });

  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "desktop");
  assert.equal(calls[0][2], "ui_click");
  assert.deepEqual(calls[0][3], { x: 120, y: 240, buttonText: "Save" });
  assert.equal(browserSend.mock.callCount(), 0);
});

test("an explicitly browser-targeted UI action uses the browser and strips routing metadata", async (t) => {
  const env = preserveEnv(["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RENDER"]);
  const calls = [];
  process.env.RAILWAY_SERVICE_ID = "test-service";
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
  delete process.env.RENDER;
  t.mock.method(browserBridge, "isConnected", () => true);
  const browserSend = t.mock.method(browserBridge, "sendCommand", async (...args) => { calls.push(args); return { clicked: true }; });
  t.mock.method(desktopBridge, "isConnected", () => true);
  const desktopSend = t.mock.method(desktopBridge, "sendCommand", async () => ({ clicked: true }));
  t.after(() => restoreEnv(env));

  const result = await executeAction("ui_click", {
    x: 120, y: 240, buttonText: "Open tab", target: "browser",
  }, { sessionId: "both-connected" });

  assert.equal(result.ok, true);
  assert.equal(browserSend.mock.callCount(), 1);
  assert.equal(calls[0][2].action, "ui_click");
  assert.deepEqual(calls[0][2].params, { x: 120, y: 240, buttonText: "Open tab" });
  assert.equal(desktopSend.mock.callCount(), 0);
});

test("the browser companion can target a page while SIA itself runs locally", async (t) => {
  const env = preserveEnv(["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RENDER"]);
  const calls = [];
  delete process.env.RAILWAY_SERVICE_ID;
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
  delete process.env.RENDER;
  t.mock.method(browserBridge, "isConnected", () => true);
  const browserSend = t.mock.method(browserBridge, "sendCommand", async (...args) => { calls.push(args); return { text: "Page content" }; });
  t.after(() => restoreEnv(env));

  const result = await executeAction("ui_read_screen", { target: "browser" }, { sessionId: "local-browser" });

  assert.equal(result.ok, true);
  assert.equal(browserSend.mock.callCount(), 1);
  assert.equal(calls[0][1], "SIA_DEVICE_ACTION");
  assert.equal(calls[0][2].action, "ui_read_screen");
});

test("an explicitly browser-targeted UI action never falls back to the PC", async (t) => {
  const env = preserveEnv(["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RENDER"]);
  process.env.RAILWAY_SERVICE_ID = "test-service";
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
  delete process.env.RENDER;
  t.mock.method(browserBridge, "isConnected", () => false);
  t.mock.method(desktopBridge, "isConnected", () => true);
  const desktopSend = t.mock.method(desktopBridge, "sendCommand", async () => ({ clicked: true }));
  t.after(() => restoreEnv(env));

  const result = await executeAction("ui_click", {
    x: 120, y: 240, buttonText: "Save", target: "browser",
  }, { sessionId: "desktop-only" });

  assert.equal(result.ok, false);
  assert.match(result.error, /browser companion is not connected/i);
  assert.equal(desktopSend.mock.callCount(), 0);
});

test("legacy companions recheck the inspected offer and cannot fall through to desktop clicks", async (t) => {
  const env = preserveEnv(["RAILWAY_SERVICE_ID"]);
  process.env.RAILWAY_SERVICE_ID = "test-service";
  t.after(() => restoreEnv(env));
  let connected = true;
  let title = "Nova headphones INR 2499";
  let clicks = 0;
  t.mock.method(browserBridge, "isConnected", () => connected);
  t.mock.method(browserBridge, "sendCommand", async (_, type, command) => {
    if (command.action === "ui_read_screen") return { url: "https://shop.example/item", visibleElements: [{ name: title }] };
    clicks++;
    return { clicked: true };
  });
  t.mock.method(desktopBridge, "isConnected", () => true);
  const desktop = t.mock.method(desktopBridge, "sendCommand", async () => ({}));
  const context = { sessionId: "legacy", browserReview: {} };
  const inspect = () => executeAction("ui_read_screen", {}, context);
  const add = () => executeAction("add_to_cart", { buttonText: "Add to Cart" }, context);
  await inspect();
  title = "Nova headphones INR 2999";
  assert.equal((await add()).ok, false);
  assert.equal(clicks, 0);
  await inspect();
  assert.equal((await add()).ok, true);
  assert.equal(clicks, 1);
  await inspect();
  connected = false;
  assert.equal((await add()).ok, false);
  assert.equal((await add()).ok, false);
  assert.equal(desktop.mock.callCount(), 0);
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

test("browser submission keys, external clicks, and purchases require approval before forwarding", async (t) => {
  const env = preserveEnv(["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RENDER"]);
  const originalBrowserConnected = browserBridge.isConnected;
  const originalBrowserSend = browserBridge.sendCommand;
  const calls = [];
  process.env.RAILWAY_SERVICE_ID = "test-service";
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
  delete process.env.RENDER;
  browserBridge.isConnected = () => true;
  browserBridge.sendCommand = async (...args) => { calls.push(args); return { pressed: "Enter" }; };
  t.after(() => {
    restoreEnv(env);
    browserBridge.isConnected = originalBrowserConnected;
    browserBridge.sendCommand = originalBrowserSend;
  });

  const enter = await executeAction("ui_press_key", { key: "Enter" }, { sessionId: "browser-session" });
  assert.equal(enter.needsConfirmation, true);
  const sendButton = await executeAction("ui_click", {
    x: 10, y: 20, buttonText: "Send",
  }, { sessionId: "browser-session" });
  assert.equal(sendButton.needsConfirmation, true);
  assert.equal(calls.length, 0, "nothing should reach the browser before approval");

  const approved = await executeAction("ui_press_key", { key: "Enter" }, {
    sessionId: "browser-session", confirmed: true,
  });
  assert.equal(approved.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2].action, "ui_press_key");
  const approvedSend = await executeAction("ui_click", { x: 10, y: 20, buttonText: "Send" }, {
    sessionId: "browser-session", confirmed: true,
  });
  assert.equal(approvedSend.ok, true);
  assert.equal(calls[1][2].params._ownerApproved, true);

  const order = {
    store: "Example Store", item: "Headphones", quantity: 1, total: "INR 2,499 including delivery",
    deliverySummary: "Home address ending 1234", paymentSummary: "Visa ending 1234",
    buttonText: "Place order", x: 10, y: 20,
  };
  const pendingOrder = await executeAction("submit_order", order, { sessionId: "browser-session" });
  assert.equal(pendingOrder.needsConfirmation, true);
  assert.equal(calls.length, 2);
  const approvedOrder = await executeAction("submit_order", order, {
    sessionId: "browser-session", confirmed: true,
  });
  assert.equal(approvedOrder.ok, true);
  assert.equal(calls[2][2].action, "submit_order");
  assert.equal(calls[2][2].params._ownerApproved, true);
});
