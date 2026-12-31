const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const appSource = fs.readFileSync(path.join(__dirname, "../client/app.js"), "utf8");
const pollStart = appSource.indexOf("const DEVICE_TASK_POLL_INTERVAL_MS =");
const pollEnd = appSource.indexOf("\nif (deviceControlBtn)", pollStart);
assert.notEqual(pollStart, -1, "device task polling must exist");
assert.notEqual(pollEnd, -1, "device task polling should have a clear boundary");
const pollFunction = appSource.slice(pollStart, pollEnd);
const commandFunction = appSource.slice(appSource.indexOf("const pendingChatPosts ="), appSource.indexOf("function stopWatchingChatWork("))
  + appSource.slice(appSource.indexOf("async function executeDeviceInstruction("), appSource.indexOf("\nif (deviceForm)"));

test("a late device rejection is recoverable in its original chat only for a confirmed busy response", async () => {
  for (const [status, code] of [[409, "CHAT_BUSY"], [409, "OTHER"], [503, "UNAVAILABLE"], [200, "OK"]]) {
    const drafts = [];
    const noop = () => {};
    let posts = 0;
    const ctx = {
      activeConversationId: "original", historyGeneration: 1, chatWorkWatch: null,
      deviceLog: { dataset: {} }, deviceRunBtn: { disabled: false },
      cancelVoiceCapture: noop, clearDeviceWorkingLine: noop, hideConfirmCard: noop,
      whatsAppSubmissionId: noop, setDeviceBusy: noop, deviceLogLine: noop,
      keepUnsentDraft: (text, files, workflow, id, target) => drafts.push([text, id, target]),
      fetch: async () => {
        posts++;
        ctx.activeConversationId = "other";
        ctx.historyGeneration++;
        return Response.json({ code }, { status });
      },
    };
    vm.runInNewContext(commandFunction, ctx);
    await ctx.executeDeviceInstruction("list running apps");
    assert.equal(posts, 1);
    assert.deepEqual(drafts, code === "CHAT_BUSY" ? [["list running apps", "original", "device"]] : []);
  }
});

test("command rejections stop immediately and a timed-out receipt checks only the saved reply", async () => {
  for (const [status, expected] of [
    [401, [false, "login"]],
    [403, ["error", false]],
    ["timeout", [30_000, "history"]],
  ]) {
    const events = [];
    const noop = () => {};
    const context = {
      activeConversationId: "chat", historyGeneration: 1, chatWorkWatch: null,
      deviceLog: { dataset: {} }, deviceRunBtn: { disabled: false },
      cancelVoiceCapture: noop, clearDeviceWorkingLine: noop, hideConfirmCard: noop,
      crypto: { randomUUID: () => "turn" }, whatsAppSubmissionId: noop,
      setDeviceBusy: busy => events.push(busy),
      deviceLogLine: (_, kind) => { if (kind === "error") events.push("error"); },
      showLogin: () => events.push("login"), watchChatWork: () => events.push("history"),
      AbortSignal: { timeout: ms => ({ ms }) },
      fetch: async (url, options) => {
        events.push(options.method);
        if (status === "timeout") {
          events.push(options.signal?.ms);
          throw new Error("Timed out");
        }
        return new Response("<html>Access denied</html>", {status});
      },
    };
    await vm.runInNewContext(`${commandFunction}\nexecuteDeviceInstruction('list running apps')`, context);
    assert.deepEqual(events, [true, "POST", ...expected]);
  }
});

function createPollContext(responses) {
  const requests = [];
  const applied = [];
  const notices = [];
  const context = {
    deviceCurrentTask: { taskId: "task-ui-1", status: "running", log: [] },
    fetch: async (url, options) => {
      requests.push({ url, options });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return {
        status: next.status ?? 200,
        ok: next.ok ?? (next.status === undefined || (next.status >= 200 && next.status < 300)),
        headers: { get: name => name === "X-SIA-Waited" && next.waited ? "1" : null },
        json: async () => next.snapshot || {},
      };
    },
    setTimeout: (callback) => { callback(); return 0; },
    applyTaskSnapshot: (snapshot) => {
      context.deviceCurrentTask = snapshot;
      applied.push(snapshot);
    },
    deviceLogLine: (...args) => notices.push(args),
    showLogin: () => { context.loginShown = true; },
    encodeURIComponent,
    Promise,
    Math,
  };
  return { context, requests, applied, notices };
}

test("device panel polls session task state and renders intermediate and final steps", async () => {
  const running = {
    taskId: "task-ui-1",
    status: "running",
    log: [{ type: "progress", content: "Calculator opened; checking the result." }],
  };
  const done = {
    taskId: "task-ui-1",
    status: "done",
    finalAnswer: "Calculator opened.",
    log: [
      ...running.log,
      { type: "final", content: "Calculator opened." },
    ],
  };
  const { context, requests, applied } = createPollContext([
    { snapshot: running },
    { snapshot: done },
  ]);

  await vm.runInNewContext(`${pollFunction}\npollDeviceTask("task-ui-1")`, context);

  assert.equal(requests.length, 2);
  assert.ok(requests.every(({ url }) => url === "/api/device/task/task-ui-1"));
  assert.ok(requests.every(({ options }) => options.cache === "no-store"));
  assert.deepEqual(applied.map((snapshot) => snapshot.status), ["running", "done"]);
  assert.equal(context.deviceCurrentTask.finalAnswer, "Calculator opened.");
});

test("only the server or the panel waits between reads, with network backoff still in effect", async () => {
  const running = { taskId: "task-ui-1", status: "running" };
  const { context, requests } = createPollContext([
    { snapshot: running, waited: true },
    new Error("network lost"),
    { snapshot: running },
    { snapshot: { ...running, status: "done" } },
  ]);
  const sleeps = [];
  context.setTimeout = (callback, delay) => { sleeps.push([requests.length, delay]); callback(); };
  await vm.runInNewContext(`${pollFunction}\npollDeviceTask("task-ui-1")`, context);
  assert.deepEqual(sleeps, [[2, 1105], [3, 650]]);
  assert.ok(requests.every(({options}) => options.headers["X-SIA-Wait-For-Update"] === "1"));
});

test("a missing task record reports uncertainty instead of inviting a duplicate action", async () => {
  const { context, requests, applied } = createPollContext([{ status: 404 }]);

  await vm.runInNewContext(`${pollFunction}\npollDeviceTask("task-ui-1")`, context);

  assert.equal(requests.length, 1);
  assert.equal(context.deviceCurrentTask.status, "error");
  assert.match(context.deviceCurrentTask.finalAnswer, /check the device before retrying/i);
  assert.equal(applied.length, 1);
});

test("missing or repeatedly unavailable status falls back once and never repeats a device command", async () => {
  for (const responses of [
    [{ status: 404 }],
    [{ status: 410 }],
    [new Error("offline"), {status: 503}, {snapshot: {taskId: "wrong", status: "done", finalAnswer: "Unrelated"}}],
  ]) {
    const expectedCount = responses.length;
    // A final sentinel prevents an unbounded loop if failures aren't counted.
    responses.push({ snapshot: { taskId: "task-ui-1", status: "done", finalAnswer: "Unexpected fourth read" } });
    const { context, requests, applied } = createPollContext(responses);
    let recoveries = 0;
    context.recover = () => { recoveries++; };
    await vm.runInNewContext(`${pollFunction}\npollDeviceTask("task-ui-1", { onStatusLost: recover })`, context);
    assert.equal(recoveries, 1);
    assert.equal(requests.length, expectedCount);
    assert.ok(requests.every(({url, options}) => url === "/api/device/task/task-ui-1" && !options.method));
    assert.deepEqual(applied, []);
  }
});

test("access denial cannot trigger history fallback or another status read", async () => {
  for (const status of [400, 401, 403]) {
    const { context, requests, applied } = createPollContext([{ status }]);
    context.recover = () => assert.fail("unexpected recovery");
    await vm.runInNewContext(`${pollFunction}\npollDeviceTask("task-ui-1", { onStatusLost: recover })`, context);
    assert.equal(requests.length, 1);
    if (status === 401) assert.equal(context.loginShown, true);
    else assert.equal(applied[0].status, "error");
  }
});

test("a healthy running update resets the status failure count", async () => {
  const fault = { status: 503 };
  const snapshot = {taskId: "task-ui-1", status: "running"};
  const {context, requests, applied} = createPollContext([
    fault, fault, {snapshot}, fault, fault, {snapshot:{...snapshot, status:"done", finalAnswer:"Verified"}}
  ]);
  context.recover = () => assert.fail("valid progress should reset the failure count");
  await vm.runInNewContext(`${pollFunction}\npollDeviceTask("task-ui-1", { onStatusLost: recover })`, context);
  assert.equal(requests.length, 6);
  assert.deepEqual(applied.map(s=>s.status), ["running", "done"]);
});

test("temporary task-status network failures retry without starting another action", async () => {
  const done = {
    taskId: "task-ui-1",
    status: "done",
    finalAnswer: "Task completed.",
    log: [{ type: "final", content: "Task completed." }],
  };
  const { context, requests, applied, notices } = createPollContext([
    new Error("temporary network failure"),
    { snapshot: done },
  ]);

  await vm.runInNewContext(`${pollFunction}\npollDeviceTask("task-ui-1")`, context);

  assert.equal(requests.length, 2);
  assert.equal(applied.length, 1);
  assert.equal(context.deviceCurrentTask.status, "done");
  assert.match(notices[0][0], /reconnect automatically/i);
});

test("a late task response cannot replace the task in another chat", async () => {
  const { context, applied, notices } = createPollContext([]);
  context.fetch = async () => ({
    status: 200, ok: true, json: async () => {
      context.deviceCurrentTask = { taskId: "other-chat", status: "running" };
      return { taskId: "task-ui-1", status: "done", finalAnswer: "Result for old chat" };
    },
  });
  await vm.runInNewContext(`${pollFunction}\npollDeviceTask("task-ui-1")`, context);
  assert.equal(context.deviceCurrentTask.taskId, "other-chat");
  assert.deepEqual(applied, []);
  assert.deepEqual(notices, []);
});

test("browser voice follows the selected language and a cancelled reply cannot advance another queue", () => {
  const voices = [
    { name: "UK default", lang: "en-GB", default: true },
    { name: "Indian English", lang: "en-IN" },
    { name: "Hindi Natural", lang: "hi-IN" },
    { name: "Female Natural", lang: "en_IN" },
  ];
  const spoken = [];
  const context = vm.createContext({
    voices, currentSpeechRate: 1, currentTtsRequestId: 10,
    liveRecognitionLanguageSelect: { value: "en-IN" },
    speechQueue: ["First reply."], isPlayingQueue: true,
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    window: { speechSynthesis: { getVoices: () => voices, speak: u => spoken.push(u) } },
    stopSpeaking() { assert.fail("Stale callback stopped a newer reply"); },
  });
  vm.runInContext(appSource.slice(appSource.indexOf("function selectSpeechVoice"), appSource.indexOf("// Speak text using either")), context);
  assert.equal(context.selectSpeechVoice(voices, "hi-IN"), voices[2]);
  assert.equal(context.selectSpeechVoice(voices, "fr-FR"), undefined);
  context.playNextChunk();
  assert.equal(spoken[0].voice, voices[3]);
  context.currentTtsRequestId++;
  context.speechQueue.push("Next reply.");
  spoken[0].onend();
  spoken[0].onerror({ error: "network" });
  assert.equal(spoken.length, 1);
  assert.deepEqual(context.speechQueue, ["Next reply."]);
});

