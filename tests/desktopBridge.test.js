const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const test = require("node:test");
const WebSocket = require("ws");
const desktopBridge = require("../server/deviceControl/desktopBridge");

test("desktop companion allowlist contains every action routed by hosted SIA", () => {
  const { HOSTED_DEVICE_ACTIONS } = require("../server/deviceControl/executor");
  const allowed = require("../desktop-companion/actionPolicy");
  const { ACTIONS } = require("../server/deviceControl/actionRegistry");
  for (const action of HOSTED_DEVICE_ACTIONS) {
    assert.equal(ACTIONS[action] !== undefined, true, `${action} must be a registered device action`);
    assert.equal(allowed.has(action), true, `${action} must be allowed by the paired desktop companion`);
  }
});

test("hosted routing recognizes supported apps from a different desktop OS without accepting arbitrary executables", () => {
  const system = require("../server/deviceControl/handlers/system");
  const saved = process.env.RAILWAY_SERVICE_ID;
  process.env.RAILWAY_SERVICE_ID = "cross-platform-test";
  try {
    assert.ok(system.resolveApp("paint"));
    assert.ok(system.resolveApp("finder"));
    assert.equal(system.resolveApp("arbitrary-executable"), null);
    assert.equal(system.resolveApp("constructor"), null);
  } finally {
    if (saved === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = saved;
  }
});

test("desktop audio commands get enough time for the Windows audio helper to start", () => {
  assert.equal(desktopBridge.commandTimeoutMs("set_volume"), 60_000);
  assert.equal(desktopBridge.commandTimeoutMs("adjust_volume"), 60_000);
  assert.equal(desktopBridge.commandTimeoutMs("transcribe_pcm"), 35_000);
  assert.equal(desktopBridge.commandTimeoutMs("take_screenshot"), 20_000);
  assert.equal(desktopBridge.commandTimeoutMs("capture_screen_for_analysis"), 45_000);
});

test("hosted window and workstation lock actions allow slow Windows startup", () => {
  assert.equal(desktopBridge.commandTimeoutMs("window_control"), 45_000);
  assert.equal(desktopBridge.commandTimeoutMs("lock_workstation"), 45_000);
});

test("hosted minimize and lock requests reach the paired PC with their result", async () => {
  const { executeAction } = require("../server/deviceControl/executor");
  const originalServiceId = process.env.RAILWAY_SERVICE_ID;
  const originalIsConnected = desktopBridge.isConnected;
  const originalSendCommand = desktopBridge.sendCommand;
  const sent = [];
  process.env.RAILWAY_SERVICE_ID = "test-window-service";
  desktopBridge.isConnected = (sessionId, ownerId) => sessionId === "window-session" && ownerId === "window-owner";
  desktopBridge.sendCommand = async (sessionId, action, params, ownerId) => {
    sent.push({ sessionId, action, params, ownerId });
    return action === "window_control"
      ? { success: true, action: "minimize", verified: true }
      : { success: true, requestAccepted: true, verified: false };
  };

  try {
    const minimized = await executeAction("window_control", { action: "minimize" }, {
      sessionId: "window-session",
      ownerId: "window-owner",
    });
    const locked = await executeAction("lock_workstation", {}, {
      sessionId: "window-session",
      ownerId: "window-owner",
    });
    assert.deepEqual(minimized, { ok: true, result: { success: true, action: "minimize", verified: true } });
    assert.deepEqual(locked, { ok: true, result: { success: true, requestAccepted: true, verified: false } });
    assert.deepEqual(sent, [
      { sessionId: "window-session", action: "window_control", params: { action: "minimize" }, ownerId: "window-owner" },
      { sessionId: "window-session", action: "lock_workstation", params: {}, ownerId: "window-owner" },
    ]);
  } finally {
    desktopBridge.isConnected = originalIsConnected;
    desktopBridge.sendCommand = originalSendCommand;
    if (originalServiceId === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = originalServiceId;
  }
});

test("hosted relative volume changes are routed to the paired desktop owner", async () => {
  const { executeAction } = require("../server/deviceControl/executor");
  const originalServiceId = process.env.RAILWAY_SERVICE_ID;
  const originalIsConnected = desktopBridge.isConnected;
  const originalSendCommand = desktopBridge.sendCommand;
  const sent = [];
  process.env.RAILWAY_SERVICE_ID = "test-volume-service";
  desktopBridge.isConnected = (sessionId, ownerId) => sessionId === "volume-session" && ownerId === "volume-owner";
  desktopBridge.sendCommand = async (...args) => { sent.push(args); return { volume: 42, adjustedBy: -8, verified: true }; };

  try {
    const result = await executeAction("adjust_volume", { delta: -8 }, {
      sessionId: "volume-session",
      ownerId: "volume-owner",
    });
    assert.deepEqual(result, { ok: true, result: { volume: 42, adjustedBy: -8, verified: true } });
    assert.deepEqual(sent, [["volume-session", "adjust_volume", { delta: -8 }, "volume-owner"]]);
  } finally {
    desktopBridge.isConnected = originalIsConnected;
    desktopBridge.sendCommand = originalSendCommand;
    if (originalServiceId === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = originalServiceId;
  }
});

test("hosted visual grounding and verification are dispatched to the paired PC", async () => {
  const { executeAction } = require("../server/deviceControl/executor");
  const originalServiceId = process.env.RAILWAY_SERVICE_ID;
  const originalIsConnected = desktopBridge.isConnected;
  const originalSendCommand = desktopBridge.sendCommand;
  const sent = [];
  process.env.RAILWAY_SERVICE_ID = "test-hosted-service";
  desktopBridge.isConnected = (sessionId, ownerId) => sessionId === "visual-session" && ownerId === "visual-owner";
  desktopBridge.sendCommand = async (sessionId, action, params, ownerId) => {
    sent.push({ sessionId, action, params, ownerId });
    return { ok: true, action };
  };

  try {
    const grounding = await executeAction("ground_ui_element", { targetDescription: "Search button" }, {
      sessionId: "visual-session",
      ownerId: "visual-owner",
    });
    const verification = await executeAction("verify_action_result", { expectedOutcome: "The page is open" }, {
      sessionId: "visual-session",
      ownerId: "visual-owner",
    });

    assert.deepEqual(grounding, { ok: true, result: { ok: true, action: "ground_ui_element" } });
    assert.deepEqual(verification, { ok: true, result: { ok: true, action: "verify_action_result" } });
    assert.deepEqual(sent, [
      { sessionId: "visual-session", action: "ground_ui_element", params: { targetDescription: "Search button" }, ownerId: "visual-owner" },
      { sessionId: "visual-session", action: "verify_action_result", params: { expectedOutcome: "The page is open" }, ownerId: "visual-owner" },
    ]);
  } finally {
    if (originalServiceId === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = originalServiceId;
    desktopBridge.isConnected = originalIsConnected;
    desktopBridge.sendCommand = originalSendCommand;
  }
});

function waitForCredential(ws) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out waiting for companion credential")), 3000);
    ws.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === "desktop_companion_credential") {
        clearTimeout(timeout);
        resolve(message.credential);
      } else if (message.id) {
        ws.send(JSON.stringify({ id: message.id, ok: true, result: { action: message.action } }));
      }
    });
  });
}

function connect(url, options) {
  const ws = new WebSocket(url, options);
  const credential = waitForCredential(ws);
  return { ws, credential };
}

test("desktop companion reconnects with its saved session credential", async (t) => {
  const server = http.createServer();
  desktopBridge.attach(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());

  const sessionId = `test_${Date.now()}`;
  const address = `ws://127.0.0.1:${server.address().port}/ws/desktop`;
  const ticket = desktopBridge.createPairing(sessionId);
  const initialUrl = new URL(address);
  initialUrl.searchParams.set("sessionId", sessionId);
  initialUrl.searchParams.set("pairToken", ticket);

  const first = connect(initialUrl);
  await once(first.ws, "open");
  const credential = await first.credential;
  assert.equal(typeof credential, "string");
  assert.equal(desktopBridge.isConnected(sessionId), true);
  first.ws.close();
  await once(first.ws, "close");

  const reconnectUrl = new URL(address);
  reconnectUrl.searchParams.set("sessionId", sessionId);
  const reconnected = connect(reconnectUrl, { headers: { Authorization: `Bearer ${credential}` } });
  await once(reconnected.ws, "open");
  assert.equal(await reconnected.credential, credential);
  assert.equal(desktopBridge.isConnected(sessionId), true);

  const result = await desktopBridge.sendCommand(sessionId, "take_screenshot");
  assert.deepEqual(result, { action: "take_screenshot" });
  reconnected.ws.close();
  await once(reconnected.ws, "close");
});

test("paired desktop companion is reusable from other authenticated sessions", async (t) => {
  const server = http.createServer();
  desktopBridge.attach(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());

  const firstSession = `owner_first_${Date.now()}`;
  const otherSession = `owner_second_${Date.now()}`;
  const ownerId = `owner_${Date.now()}`;
  const address = `ws://127.0.0.1:${server.address().port}/ws/desktop`;
  const ticket = desktopBridge.createPairing(firstSession, ownerId);
  const initialUrl = new URL(address);
  initialUrl.searchParams.set("sessionId", firstSession);
  initialUrl.searchParams.set("ownerId", ownerId);
  initialUrl.searchParams.set("pairToken", ticket);

  const companion = connect(initialUrl);
  await once(companion.ws, "open");
  const credential = await companion.credential;
  desktopBridge.registerSessionOwner(otherSession, ownerId);

  assert.equal(desktopBridge.isConnected(firstSession), true);
  assert.equal(desktopBridge.isConnected(otherSession), true);
  const unregisteredSession = `owner_unregistered_${Date.now()}`;
  assert.equal(desktopBridge.isConnected(unregisteredSession, ownerId), true);
  assert.deepEqual(await desktopBridge.sendCommand(unregisteredSession, "take_screenshot", {}, ownerId), { action: "take_screenshot" });
  const result = await desktopBridge.sendCommand(otherSession, "take_screenshot");
  assert.deepEqual(result, { action: "take_screenshot" });

  companion.ws.close();
  await once(companion.ws, "close");

  const reconnectUrl = new URL(address);
  reconnectUrl.searchParams.set("sessionId", firstSession);
  reconnectUrl.searchParams.set("ownerId", ownerId);
  const reconnected = connect(reconnectUrl, { headers: { Authorization: `Bearer ${credential}` } });
  await once(reconnected.ws, "open");
  assert.equal(await reconnected.credential, credential);
  assert.equal(desktopBridge.isConnected(otherSession), true);
  reconnected.ws.close();
  await once(reconnected.ws, "close");
});

test("native app launch uses the authenticated owner pairing when a chat session has no local mapping", async () => {
  const system = require("../server/deviceControl/handlers/system");
  const originalServiceId = process.env.RAILWAY_SERVICE_ID;
  const originalIsConnected = desktopBridge.isConnected;
  const originalSendCommand = desktopBridge.sendCommand;
  const sent = [];
  process.env.RAILWAY_SERVICE_ID = "test-service";
  desktopBridge.isConnected = (_sessionId, ownerId) => ownerId === "paired-owner";
  desktopBridge.sendCommand = async (...args) => { sent.push(args); return { opened: "calculator" }; };
  try {
    const result = await system.openApp({ app: "calculator" }, { sessionId: "fresh-chat-session", ownerId: "paired-owner" });
    assert.deepEqual(result, { opened: "calculator" });
    assert.deepEqual(sent, [["fresh-chat-session", "open_app", { app: "calculator", query: undefined }, "paired-owner"]]);
  } finally {
    desktopBridge.isConnected = originalIsConnected;
    desktopBridge.sendCommand = originalSendCommand;
    if (originalServiceId === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = originalServiceId;
  }
});

test("hosted risky file actions require approval before reaching the desktop companion", async () => {
  const { ACTIONS } = require("../server/deviceControl/actionRegistry");
  const { executeAction } = require("../server/deviceControl/executor");
  const originalServiceId = process.env.RAILWAY_SERVICE_ID;
  const originalIsConnected = desktopBridge.isConnected;
  const originalSendCommand = desktopBridge.sendCommand;
  const sent = [];
  process.env.RAILWAY_SERVICE_ID = "test-service";
  desktopBridge.isConnected = (sessionId) => sessionId === "paired-session";
  desktopBridge.sendCommand = async (...args) => { sent.push(args); return { success: true }; };
  try {
    const waiting = await executeAction("write_file", { file: "notes.txt", content: "hello" }, { sessionId: "paired-session" });
    assert.equal(waiting.needsConfirmation, true);
    assert.deepEqual(sent, []);

    const approved = await executeAction("write_file", { file: "notes.txt", content: "hello" }, { confirmed: true, sessionId: "paired-session" });
    assert.equal(approved.ok, true);
    assert.deepEqual(sent, [["paired-session", "write_file", { file: "notes.txt", content: "hello" }]]);
  } finally {
    desktopBridge.isConnected = originalIsConnected;
    desktopBridge.sendCommand = originalSendCommand;
    if (originalServiceId === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = originalServiceId;
  }
});
