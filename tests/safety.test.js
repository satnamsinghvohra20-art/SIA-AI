const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

test("offline fallback does not fabricate answers for unsupported tasks", async () => {
  const modulePath = require.resolve("../server/localBrain");
  const originalModule = require.cache[modulePath];
  const originalHost = process.env.OLLAMA_HOST;
  const originalPort = process.env.OLLAMA_PORT;
  delete require.cache[modulePath];
  process.env.OLLAMA_HOST = "127.0.0.1";
  process.env.OLLAMA_PORT = "1";

  try {
    const localBrain = require(modulePath);
    assert.equal(localBrain.solveSovereignHeuristic("write a Python web server"), null);
    assert.match(
      localBrain.solveSovereignHeuristic("what can you do"),
      /Offline fallback supports basic arithmetic/
    );
    await assert.rejects(
      localBrain.generateLocalFallback({ message: "write a Python web server" }),
      /cannot be completed in offline fallback mode/
    );
  } finally {
    delete require.cache[modulePath];
    if (originalModule) require.cache[modulePath] = originalModule;
    if (originalHost === undefined) delete process.env.OLLAMA_HOST;
    else process.env.OLLAMA_HOST = originalHost;
    if (originalPort === undefined) delete process.env.OLLAMA_PORT;
    else process.env.OLLAMA_PORT = originalPort;
  }
});

test("classified tasks use current specialist models for both paid and free tiers", () => {
  const { getModelForCategory } = require("../server/router");
  const { MODEL_REGISTRY } = require("../server/modelRegistry");
  assert.equal(getModelForCategory("coding_python").model, "qwen/qwen3-coder-next");
  assert.equal(getModelForCategory("coding").model, "anthropic/claude-sonnet-5.5");
  assert.equal(getModelForCategory("vision").model, "google/gemini-3.8-flash");
  assert.equal(getModelForCategory("coding", { freeTier: true }).model, MODEL_REGISTRY.coding.freeModel);
  assert.equal(getModelForCategory("vision", { freeTier: true }).model, MODEL_REGISTRY.vision.freeModel);
  assert.equal(getModelForCategory("reasoning", { freeTier: true }).model, MODEL_REGISTRY.reasoning.freeModel);
});

test("consensus mode queries three distinct current specialist models", () => {
  const { FREE_COUNCIL_MODELS, PAID_COUNCIL_MODELS } = require("../server/consensusEngine");
  assert.equal(new Set(FREE_COUNCIL_MODELS.map((m) => m.id)).size, 3);
  assert.equal(new Set(PAID_COUNCIL_MODELS.map((m) => m.id)).size, 3);
});

test("semantic cache never returns another session's answer", () => {
  const { SemanticCache } = require("../server/semanticCache");
  const cache = new SemanticCache();
  cache.set("what is my plan", { answer: "private plan" }, { scope: "session-a" });
  assert.equal(cache.get("what is my plan", { scope: "session-b" }), null);
  assert.equal(cache.get("what is my plan", { scope: "session-a" }).answer, "private plan");
});

test("risky device actions require approval before running", async () => {
  const { ACTIONS } = require("../server/deviceControl/actionRegistry");
  const { executeAction } = require("../server/deviceControl/executor");
  const original = ACTIONS.write_file.handler;
  const originalCreateFolder = ACTIONS.create_folder.handler;
  const originalCloseApp = ACTIONS.close_app.handler;
  let calls = 0;
  ACTIONS.write_file.handler = async () => { calls++; return { success: true }; };
  ACTIONS.create_folder.handler = async () => { calls++; return { success: true }; };
  ACTIONS.close_app.handler = async () => { calls++; return { closeRequested: true }; };
  try {
    const blocked = await executeAction("write_file", { file: "note.txt", content: "x" });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.needsConfirmation, true);
    assert.equal(calls, 0);
    const blockedFolder = await executeAction("create_folder", { dir: "reports" });
    assert.equal(blockedFolder.ok, false);
    assert.equal(blockedFolder.needsConfirmation, true);
    const blockedClose = await executeAction("close_app", { app: "notepad" });
    assert.equal(blockedClose.ok, false);
    assert.equal(blockedClose.needsConfirmation, true);
    assert.equal(calls, 0);
    const res = await executeAction("write_file", { file: "note.txt", content: "x" }, { confirmed: true });
    assert.equal(res.ok, true);
    assert.equal(calls, 1);
    const folder = await executeAction("create_folder", { dir: "reports" }, { confirmed: true });
    assert.equal(folder.ok, true);
    const closed = await executeAction("close_app", { app: "notepad" }, { confirmed: true });
    assert.equal(closed.ok, true);
    assert.equal(calls, 3);
    assert.equal(ACTIONS.write_file.risk, "risky");
    assert.equal(ACTIONS.close_app.risk, "risky");
  } finally {
    ACTIONS.write_file.handler = original;
    ACTIONS.create_folder.handler = originalCreateFolder;
    ACTIONS.close_app.handler = originalCloseApp;
  }
});

test("consequential window and UI actions require approval while harmless controls stay available", async () => {
  const { ACTIONS } = require("../server/deviceControl/actionRegistry");
  const { executeAction } = require("../server/deviceControl/executor");
  const originals = {
    window: ACTIONS.window_control.handler,
    key: ACTIONS.ui_press_key.handler,
    click: ACTIONS.ui_click.handler,
  };
  let calls = 0;
  ACTIONS.window_control.handler = async ({ action }) => { calls++; return { success: true, action }; };
  ACTIONS.ui_press_key.handler = async ({ key }) => { calls++; return { success: true, key }; };
  ACTIONS.ui_click.handler = async ({ buttonText }) => { calls++; return { success: true, buttonText }; };
  try {
    const blocked = await executeAction("window_control", { action: "CLOSE" });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.needsConfirmation, true);
    assert.equal(blocked.action, "window_control");
    assert.equal(calls, 0);

    const minimized = await executeAction("window_control", { action: "minimize" });
    assert.equal(minimized.ok, true);
    assert.equal(minimized.result.action, "minimize");
    assert.equal(calls, 1);

    const closed = await executeAction("window_control", { action: "close" }, { confirmed: true });
    assert.equal(closed.ok, true);
    assert.equal(closed.result.action, "close");
    assert.equal(calls, 2);

    const blockedEnter = await executeAction("ui_press_key", { key: "Ctrl+Enter" });
    assert.equal(blockedEnter.needsConfirmation, true);
    const blockedSend = await executeAction("ui_click", { x: 10, y: 10, buttonText: "Send" });
    assert.equal(blockedSend.needsConfirmation, true);
    assert.equal(calls, 2);

    const harmlessClick = await executeAction("ui_click", { x: 10, y: 10, buttonText: "Open menu" });
    assert.equal(harmlessClick.ok, true);
    assert.equal(calls, 3);
    const approvedEnter = await executeAction("ui_press_key", { key: "Ctrl+Enter" }, { confirmed: true });
    assert.equal(approvedEnter.ok, true);
    assert.equal(calls, 4);
  } finally {
    ACTIONS.window_control.handler = originals.window;
    ACTIONS.ui_press_key.handler = originals.key;
    ACTIONS.ui_click.handler = originals.click;
  }
});

test("Android taps require a visible label and owner approval for consequential controls", async () => {
  const { ACTIONS } = require("../server/deviceControl/actionRegistry");
  const { executeAction } = require("../server/deviceControl/executor");
  const original = ACTIONS.mobile_tap.handler;
  const taps = [];
  ACTIONS.mobile_tap.handler = async (params) => { taps.push(params); return { tapped: true }; };
  try {
    const ungrounded = await executeAction("mobile_tap", { x: 100, y: 200 });
    assert.equal(ungrounded.needsConfirmation, true);
    assert.equal(taps.length, 0);

    const send = await executeAction("mobile_tap", { x: 100, y: 200, buttonText: "Send" });
    assert.equal(send.needsConfirmation, true);
    assert.equal(taps.length, 0);

    const navigation = await executeAction("mobile_tap", { x: 100, y: 200, buttonText: "Open menu" });
    assert.equal(navigation.ok, true);
    assert.equal(taps.length, 1);

    const approvedSend = await executeAction("mobile_tap", { x: 100, y: 200, buttonText: "Send" }, { confirmed: true });
    assert.equal(approvedSend.ok, true);
    assert.equal(taps.length, 2);
    assert.equal(ACTIONS.mobile_tap.risk, "safe");
  } finally {
    ACTIONS.mobile_tap.handler = original;
  }
});

test("device executor reports handler-declared failures as failures", async () => {
  const { ACTIONS } = require("../server/deviceControl/actionRegistry");
  const { executeAction } = require("../server/deviceControl/executor");
  const original = ACTIONS.get_system_info.handler;
  ACTIONS.get_system_info.handler = async () => ({ success: false, error: "desktop is unavailable" });
  try {
    const result = await executeAction("get_system_info", {});
    assert.equal(result.ok, false);
    assert.match(result.error, /desktop is unavailable/);
  } finally {
    ACTIONS.get_system_info.handler = original;
  }
});

test("hosted fast dispatch refuses local computer actions instead of targeting the server", async () => {
  const { tryFastDispatch } = require("../server/fastDispatcher");
  const original = process.env.RAILWAY_SERVICE_ID;
  process.env.RAILWAY_SERVICE_ID = "test-service";
  try {
    const result = await tryFastDispatch("mute");
    assert.equal(result.matched, true);
    assert.equal(result.ok, false);
    assert.match(result.answer, /cannot run on SIA's hosted server/);
    assert.equal(result.steps[0].result.ok, false);
    const appResult = await tryFastDispatch("open calculator", { sessionId: "unpaired-session" });
    assert.equal(appResult.matched, true);
    assert.equal(appResult.ok, false);
    assert.match(appResult.answer, /Desktop Companion is not connected/);
    const misspelledApp = await tryFastDispatch("open calculater", { sessionId: "unpaired-session" });
    assert.equal(misspelledApp.matched, true);
    assert.equal(misspelledApp.ok, false);
    assert.match(misspelledApp.answer, /Desktop Companion is not connected/);
    const compound = await tryFastDispatch("open youtube and pause music");
    assert.equal(compound.ok, false);
    assert.match(compound.answer, /cannot run on SIA's hosted server/);
  } finally {
    if (original === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = original;
  }
});

test("hosted fast dispatch routes deterministic PC commands to the paired companion", async () => {
  const { tryFastDispatch } = require("../server/fastDispatcher");
  const desktopBridge = require("../server/deviceControl/desktopBridge");
  const originalServiceId = process.env.RAILWAY_SERVICE_ID;
  const originalIsConnected = desktopBridge.isConnected;
  const originalSendCommand = desktopBridge.sendCommand;
  const sent = [];
  process.env.RAILWAY_SERVICE_ID = "test-service";
  desktopBridge.isConnected = (sessionId) => sessionId === "paired-fast-session";
  desktopBridge.sendCommand = async (...args) => {
    sent.push(args);
    return args[1] === "open_app" ? { opened: "Calculator" } : { screenshot: "captured" };
  };
  try {
    const result = await tryFastDispatch("take screenshot", { sessionId: "paired-fast-session" });
    assert.equal(result.matched, true);
    assert.equal(result.ok, true);
    assert.deepEqual(sent, [["paired-fast-session", "take_screenshot", {}]]);
    const calculator = await tryFastDispatch("open calculator", { sessionId: "paired-fast-session" });
    assert.equal(calculator.matched, true);
    assert.equal(calculator.ok, true);
    assert.equal(calculator.steps[0].action, "open_app");
    assert.deepEqual(sent[1], ["paired-fast-session", "open_app", { app: "calculator", query: undefined }]);
    const qualifiedCalculator = await tryFastDispatch(
      "Open Calculator on this PC and confirm only after verifying it opened.",
      { sessionId: "paired-fast-session" },
    );
    assert.equal(qualifiedCalculator.matched, true);
    assert.equal(qualifiedCalculator.ok, true);
    assert.equal(qualifiedCalculator.steps[0].action, "open_app");
    assert.deepEqual(sent[2], ["paired-fast-session", "open_app", { app: "calculator", query: undefined }]);
  } finally {
    desktopBridge.isConnected = originalIsConnected;
    desktopBridge.sendCommand = originalSendCommand;
    if (originalServiceId === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = originalServiceId;
  }
});

test("hosted native app launches use the connected desktop companion", async () => {
  const system = require("../server/deviceControl/handlers/system");
  const desktopBridge = require("../server/deviceControl/desktopBridge");
  const originalServiceId = process.env.RAILWAY_SERVICE_ID;
  const originalIsConnected = desktopBridge.isConnected;
  const originalSendCommand = desktopBridge.sendCommand;
  const sent = [];
  process.env.RAILWAY_SERVICE_ID = "test-service";
  desktopBridge.isConnected = (sessionId) => sessionId === "voice-session";
  desktopBridge.sendCommand = async (...args) => { sent.push(args); return { opened: "calculator" }; };
  try {
    const result = await system.openApp({ app: "calculator" }, { sessionId: "voice-session" });
    assert.deepEqual(result, { opened: "calculator" });
    assert.deepEqual(sent, [["voice-session", "open_app", { app: "calculator", query: undefined }]]);
  assert.equal(system.resolveApp("calculater"), system.resolveApp("calculator"));
  } finally {
    desktopBridge.isConnected = originalIsConnected;
    desktopBridge.sendCommand = originalSendCommand;
    if (originalServiceId === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = originalServiceId;
  }
});

test("fast-dispatched website tasks carry the browser companion session", async () => {
  const { tryFastDispatch } = require("../server/fastDispatcher");
  const system = require("../server/deviceControl/handlers/system");
  const original = system.openApp;
  let receivedContext;
  system.openApp = async (_params, context) => {
    receivedContext = context;
    return { opened: "Flipkart", mode: "website_opened" };
  };
  try {
    const result = await tryFastDispatch("open flipkart", { sessionId: "browser-test-session" });
    assert.equal(result.ok, true);
    assert.equal(receivedContext.sessionId, "browser-test-session");
  } finally {
    system.openApp = original;
  }
});

test("polite calendar requests reuse the browser companion and fail clearly when it is disconnected", async () => {
  const { tryFastDispatch } = require("../server/fastDispatcher");
  const browserBridge = require("../server/deviceControl/browserBridge");
  const originalServiceId = process.env.RAILWAY_SERVICE_ID;
  const originalIsConnected = browserBridge.isConnected;
  const originalSendCommand = browserBridge.sendCommand;
  const sent = [];
  process.env.RAILWAY_SERVICE_ID = "test-service";
  browserBridge.isConnected = (sessionId) => sessionId === "calendar-session";
  browserBridge.sendCommand = async (...args) => {
    sent.push(args);
    return { openedUrl: args[2].url, reused: true };
  };
  try {
    const calendar = await tryFastDispatch("Sia, can you open calendar for me?", { sessionId: "calendar-session" });
    assert.equal(calendar.matched, true);
    assert.equal(calendar.ok, true);
    assert.deepEqual(sent[0], ["calendar-session", "SIA_OPEN_URL", { url: "https://calendar.google.com/", reuseOnly: true }]);

    const outlook = await tryFastDispatch("Could you please open outlook calendar for me?", { sessionId: "unpaired-calendar-session" });
    assert.equal(outlook.matched, true);
    assert.equal(outlook.ok, false);
    assert.match(outlook.answer, /browser companion is not connected/);
  } finally {
    browserBridge.isConnected = originalIsConnected;
    browserBridge.sendCommand = originalSendCommand;
    if (originalServiceId === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = originalServiceId;
  }
});

test("file handlers are limited to the configured device root", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-owner-files-"));
  const files = require("../server/deviceControl/handlers/files");
  const originalRoot = process.env.SIA_DEVICE_ROOT;
  process.env.SIA_DEVICE_ROOT = tempDir;
  try {
    const folder = await files.createFolder({ dir: path.join("nested", "reports") });
    assert.equal(folder.success, true);
    assert.equal((await fs.stat(folder.dir)).isDirectory(), true);
    assert.match((await files.createFolder({ dir: "../escape" })).error, /outside SIA_DEVICE_ROOT/);

    const targetFile = path.join("nested", "owner-note.txt");
    const written = await files.writeFile({ file: targetFile, content: "owner-direct-ok" });
    assert.equal(written.success, true);
    assert.equal((await files.readFile({ file: targetFile })).content, "owner-direct-ok");
    const deleted = await files.deleteFile({ file: targetFile });
    assert.equal(deleted.success, true);
    const outsidePath = path.join(path.dirname(tempDir), `sia-outside-${path.basename(tempDir)}.txt`);
    const outsideWrite = await files.writeFile({ file: outsidePath, content: "must stay blocked" });
    assert.match(outsideWrite.error, /outside SIA_DEVICE_ROOT/);
  } finally {
    if (originalRoot === undefined) delete process.env.SIA_DEVICE_ROOT;
    else process.env.SIA_DEVICE_ROOT = originalRoot;
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("file handlers refuse symlink escapes without creating anything outside the configured root", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-owner-files-root-"));
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-owner-files-outside-"));
  const files = require("../server/deviceControl/handlers/files");
  const originalRoot = process.env.SIA_DEVICE_ROOT;
  process.env.SIA_DEVICE_ROOT = tempDir;
  try {
    const link = path.join(tempDir, "outside-link");
    try {
      await fs.symlink(outsideDir, link, process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      if (["EPERM", "EACCES", "ENOTSUP", "EINVAL"].includes(error.code)) {
        t.skip(`The current environment does not allow creating a directory symlink (${error.code}).`);
        return;
      }
      throw error;
    }

    const result = await files.createFolder({ dir: path.join("outside-link", "should-not-exist") });
    assert.match(result.error, /outside SIA_DEVICE_ROOT/);
    await assert.rejects(fs.stat(path.join(outsideDir, "should-not-exist")), { code: "ENOENT" });

    const write = await files.writeFile({
      file: path.join("outside-link", "write-escape", "note.txt"),
      content: "must not escape",
    });
    assert.match(write.error, /outside SIA_DEVICE_ROOT/);
    await assert.rejects(fs.stat(path.join(outsideDir, "write-escape")), { code: "ENOENT" });

    const source = await files.writeFile({ file: "move-source.txt", content: "keep inside" });
    assert.equal(source.success, true);
    const move = await files.moveFile({
      from: "move-source.txt",
      to: path.join("outside-link", "move-escape", "moved.txt"),
    });
    assert.match(move.error, /outside SIA_DEVICE_ROOT/);
    await assert.rejects(fs.stat(path.join(outsideDir, "move-escape")), { code: "ENOENT" });
    assert.equal((await files.readFile({ file: "move-source.txt" })).content, "keep inside");
  } finally {
    if (originalRoot === undefined) delete process.env.SIA_DEVICE_ROOT;
    else process.env.SIA_DEVICE_ROOT = originalRoot;
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  }
});

test("agent loop reports its iteration limit instead of claiming success", async () => {
  const { stepLoop } = require("../server/deviceControl/agentLoop");
  const task = {
    id: "test-task", sessionId: "test-session", status: "running", messages: [], log: [],
  };
  const result = await stepLoop(task, {
    maxIterations: 1,
    invokeModel: async () => ({
      content: null,
      tool_calls: [{ id: "test-call", function: { name: "get_system_info", arguments: "{}" } }],
    }),
  });
  assert.equal(result.status, "error");
  assert.match(result.finalAnswer, /Stopped after 1 steps/);
});

test("goal planner never fakes completion when a sub-step fails", async () => {
  const { GoalPlanner } = require("../server/goalPlanner");
  const agentLoopPath = require.resolve("../server/deviceControl/agentLoop");
  const originalStartTask = require(agentLoopPath).startTask;
  require(agentLoopPath).startTask = async ({ instruction }) => ({
    status: "error",
    finalAnswer: `Blocked: ${instruction}`,
    log: [{ type: "error", content: "simulated failure" }],
  });
  try {
    const planner = new GoalPlanner();
    const dag = planner.decompose("check disk health and verify backup log");
    const report = await planner.executeDAG(dag, { sessionId: "test-session" });
    assert.equal(report.completed, false);
    assert.equal(report.steps[0].status, "failed");
  } finally {
    require(agentLoopPath).startTask = originalStartTask;
  }
});

test("knowledge graph rejects invalid session ids and stores verified fixes", () => {
  const kg = require("../server/memory/knowledgeGraph");
  assert.throws(() => kg.readKnowledge("../escape"), /Invalid sessionId/);
  const updated = kg.addVerifiedFix("unit_test_fix_session", "402 cascade", "Auto-detect free tier", "unit_test");
  assert.ok(updated.verified_fixes.some((f) => f.issue === "402 cascade" && f.resolution === "Auto-detect free tier"));
});

test("fast dispatcher defers risky file, shell, clipboard, messaging, and call tasks for approval", async () => {
  const { tryFastDispatch } = require("../server/fastDispatcher");
  const guardedTasks = [
    "create file hello.txt with hello",
    "read file hello.txt",
    "delete file hello.txt",
    "move file hello.txt to archive.txt",
    "create folder reports",
    "run command node -v",
    "check git status",
    "read clipboard",
    "send a WhatsApp message to Anuj: Hello",
    "Send WhatsApp message anuj hello",
    "Sia, send WhatsApp message anuj hello",
    "call +15551234567",
    "close notepad",
    "close active window",
  ];
  for (const instruction of guardedTasks) {
    const result = await tryFastDispatch(instruction);
    assert.equal(result.matched, false, `${instruction} must go through approval-aware task handling`);
    assert.equal(result.deferredForApproval, true, `${instruction} should be marked as approval-gated`);
  }
});

test("hosted open-and-type tasks type on the paired PC, not the hosted server", async () => {
  const { tryFastDispatch } = require("../server/fastDispatcher");
  const system = require("../server/deviceControl/handlers/system");
  const desktopBridge = require("../server/deviceControl/desktopBridge");
  const originalServiceId = process.env.RAILWAY_SERVICE_ID;
  const originalIsConnected = desktopBridge.isConnected;
  const originalSendCommand = desktopBridge.sendCommand;
  const originalOpenApp = system.openApp;
  const sent = [];
  process.env.RAILWAY_SERVICE_ID = "test-service";
  desktopBridge.isConnected = (sessionId) => sessionId === "paired-test-session";
  desktopBridge.sendCommand = async (...args) => { sent.push(args); return { typed: args[2].text }; };
  system.openApp = async ({ app }, { sessionId }) => {
    sent.push([sessionId, "open_app", { app }]);
    return { opened: app };
  };
  try {
    const result = await tryFastDispatch("open notepad and type hello from SIA", { sessionId: "paired-test-session" });
    assert.equal(result.matched, true);
    assert.equal(result.ok, true);
    assert.deepEqual(sent, [
      ["paired-test-session", "open_app", { app: "notepad" }],
      ["paired-test-session", "ui_type", { text: "hello from SIA" }],
    ]);
  } finally {
    desktopBridge.isConnected = originalIsConnected;
    desktopBridge.sendCommand = originalSendCommand;
    system.openApp = originalOpenApp;
    if (originalServiceId === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = originalServiceId;
  }
});

test("open-and-type fast dispatch fails when the companion reports typing failure", async () => {
  const { tryFastDispatch } = require("../server/fastDispatcher");
  const system = require("../server/deviceControl/handlers/system");
  const desktopBridge = require("../server/deviceControl/desktopBridge");
  const originalServiceId = process.env.RAILWAY_SERVICE_ID;
  const originalIsConnected = desktopBridge.isConnected;
  const originalSendCommand = desktopBridge.sendCommand;
  const originalOpenApp = system.openApp;
  process.env.RAILWAY_SERVICE_ID = "test-service";
  desktopBridge.isConnected = (sessionId) => sessionId === "paired-failure-session";
  desktopBridge.sendCommand = async () => ({ ok: false, error: "Typing target was unavailable." });
  system.openApp = async () => ({ opened: "Notepad" });
  try {
    const result = await tryFastDispatch("open notepad and type hello", { sessionId: "paired-failure-session" });
    assert.equal(result.matched, true);
    assert.equal(result.ok, false);
    assert.match(result.answer, /did not complete/);
  } finally {
    desktopBridge.isConnected = originalIsConnected;
    desktopBridge.sendCommand = originalSendCommand;
    system.openApp = originalOpenApp;
    if (originalServiceId === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = originalServiceId;
  }
});
