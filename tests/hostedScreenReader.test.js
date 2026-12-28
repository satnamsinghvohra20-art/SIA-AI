const assert = require("node:assert/strict");
const test = require("node:test");
const { ACTIONS } = require("../server/deviceControl/actionRegistry");
const desktopBridge = require("../server/deviceControl/desktopBridge");
const { SCREEN_CAPTURE_FOR_ANALYSIS_ACTION } = require("../server/deviceControl/companionProtocol");
const { executeAction } = require("../server/deviceControl/executor");

function saveEnv(names) {
  return Object.fromEntries(names.map((name) => [name, process.env[name]]));
}

function restoreEnv(saved) {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

test("hosted screen reading captures at the paired PC then analyzes through the server handler", async (t) => {
  const env = saveEnv(["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RAILWAY_GIT_COMMIT_SHA", "RAILWAY_ENVIRONMENT", "RAILWAY_ENVIRONMENT_NAME", "RAILWAY_PROJECT_ID", "RENDER", "RENDER_SERVICE_ID", "RENDER_EXTERNAL_URL"]);
  const previousConnected = desktopBridge.isConnected;
  const previousSendCommand = desktopBridge.sendCommand;
  const names = ["read_whatsapp_messages", "read_screen_messages", "read_screen_text"];
  const previousHandlers = Object.fromEntries(names.map((name) => [name, ACTIONS[name].handler]));
  const sent = [];
  const analyzed = [];
  process.env.RAILWAY_SERVICE_ID = "test-hosted-screen-reader";
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
  delete process.env.RENDER;
  desktopBridge.isConnected = (sessionId, ownerId) => sessionId === "screen-session" && ownerId === "screen-owner";
  desktopBridge.sendCommand = async (...args) => {
    sent.push(args);
    return {
      mimeType: "image/png",
      imageBase64: Buffer.from("test-png").toString("base64"),
      activeWindows: '- msedge: "WhatsApp"',
    };
  };
  for (const name of names) {
    ACTIONS[name].handler = async (params, context) => {
      analyzed.push({ name, params, context });
      return { status: "success", source: "hosted vision" };
    };
  }
  t.after(() => {
    restoreEnv(env);
    desktopBridge.isConnected = previousConnected;
    desktopBridge.sendCommand = previousSendCommand;
    for (const name of names) ACTIONS[name].handler = previousHandlers[name];
  });

  const commands = [
    ["read_whatsapp_messages", { question: "Read Anuj's latest message" }, "whatsapp"],
    ["read_screen_messages", { targetApp: "instagram", question: "Read the latest message" }, "instagram"],
    ["read_screen_text", { question: "What error is visible?" }, ""],
  ];
  for (const [name, params] of commands) {
    const result = await executeAction(name, params, { sessionId: "screen-session", ownerId: "screen-owner" });
    assert.deepEqual(result, { ok: true, result: { status: "success", source: "hosted vision" } });
  }

  assert.deepEqual(sent.map(([sessionId, action, params, ownerId]) => [sessionId, action, params, ownerId]), commands.map(([, , targetApp]) => [
    "screen-session",
    SCREEN_CAPTURE_FOR_ANALYSIS_ACTION,
    { targetApp },
    "screen-owner",
  ]));
  assert.equal(analyzed.length, 3);
  assert.deepEqual(analyzed.map(({ name }) => name), names);
  for (const entry of analyzed) {
    assert.deepEqual(entry.context.imageBuffer, Buffer.from("test-png"));
    assert.equal(entry.context.activeWindows, '- msedge: "WhatsApp"');
  }
  assert.equal(analyzed[0].params.question, "Read Anuj's latest message");
});

test("hosted screen reading reports an unpaired PC without trying a server screenshot", async (t) => {
  const env = saveEnv(["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RAILWAY_GIT_COMMIT_SHA", "RAILWAY_ENVIRONMENT", "RAILWAY_ENVIRONMENT_NAME", "RAILWAY_PROJECT_ID", "RENDER", "RENDER_SERVICE_ID", "RENDER_EXTERNAL_URL"]);
  const previousConnected = desktopBridge.isConnected;
  const previousSendCommand = desktopBridge.sendCommand;
  process.env.RAILWAY_SERVICE_ID = "test-hosted-screen-offline";
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
  delete process.env.RENDER;
  desktopBridge.isConnected = () => false;
  desktopBridge.sendCommand = async () => { throw new Error("Should not capture without a paired PC."); };
  t.after(() => {
    restoreEnv(env);
    desktopBridge.isConnected = previousConnected;
    desktopBridge.sendCommand = previousSendCommand;
  });

  const result = await executeAction("read_screen_text", { question: "Read this error" }, { sessionId: "offline-session" });
  assert.equal(result.ok, false);
  assert.match(result.error, /needs the local SIA Desktop Companion/);
});

test("hosted screen reader rejects malformed or oversized screenshot responses", async (t) => {
  const env = saveEnv(["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RAILWAY_GIT_COMMIT_SHA", "RAILWAY_ENVIRONMENT", "RAILWAY_ENVIRONMENT_NAME", "RAILWAY_PROJECT_ID", "RENDER", "RENDER_SERVICE_ID", "RENDER_EXTERNAL_URL"]);
  const previousConnected = desktopBridge.isConnected;
  const previousSendCommand = desktopBridge.sendCommand;
  const previousHandler = ACTIONS.read_screen_text.handler;
  process.env.RAILWAY_SERVICE_ID = "test-hosted-screen-invalid";
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
  delete process.env.RENDER;
  desktopBridge.isConnected = () => true;
  desktopBridge.sendCommand = async () => ({ mimeType: "image/png", imageBase64: "%%%" });
  ACTIONS.read_screen_text.handler = async () => { throw new Error("Vision must not see malformed data."); };
  t.after(() => {
    restoreEnv(env);
    desktopBridge.isConnected = previousConnected;
    desktopBridge.sendCommand = previousSendCommand;
    ACTIONS.read_screen_text.handler = previousHandler;
  });

  const result = await executeAction("read_screen_text", {}, { sessionId: "bad-capture-session" });
  assert.equal(result.ok, false);
  assert.match(result.error, /invalid or oversized screenshot/);
});

test("Railway revision metadata alone routes screen reading to the paired PC", async (t) => {
  const env = saveEnv(["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RAILWAY_GIT_COMMIT_SHA", "RAILWAY_ENVIRONMENT", "RAILWAY_ENVIRONMENT_NAME", "RAILWAY_PROJECT_ID", "RENDER", "RENDER_SERVICE_ID", "RENDER_EXTERNAL_URL"]);
  const previousConnected = desktopBridge.isConnected;
  const previousSendCommand = desktopBridge.sendCommand;
  const previousHandler = ACTIONS.read_screen_text.handler;
  for (const name of ["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RAILWAY_ENVIRONMENT", "RAILWAY_ENVIRONMENT_NAME", "RAILWAY_PROJECT_ID", "RENDER", "RENDER_SERVICE_ID", "RENDER_EXTERNAL_URL"]) delete process.env[name];
  process.env.RAILWAY_GIT_COMMIT_SHA = "deployed-revision-only";
  desktopBridge.isConnected = () => true;
  desktopBridge.sendCommand = async (_sessionId, action) => {
    assert.equal(action, SCREEN_CAPTURE_FOR_ANALYSIS_ACTION);
    return { mimeType: "image/png", imageBase64: Buffer.from("test-png").toString("base64") };
  };
  ACTIONS.read_screen_text.handler = async (_params, context) => {
    assert.deepEqual(context.imageBuffer, Buffer.from("test-png"));
    return { status: "success", source: "paired desktop" };
  };
  t.after(() => {
    restoreEnv(env);
    desktopBridge.isConnected = previousConnected;
    desktopBridge.sendCommand = previousSendCommand;
    ACTIONS.read_screen_text.handler = previousHandler;
  });

  const result = await executeAction("read_screen_text", { question: "Read the visible page" }, { sessionId: "revision-only-session" });
  assert.deepEqual(result, { ok: true, result: { status: "success", source: "paired desktop" } });
});
