const assert = require("node:assert/strict");
const test = require("node:test");
const { ACTIONS } = require("../server/deviceControl/actionRegistry");
const files = require("../server/deviceControl/handlers/files");
const scripts = require("../server/deviceControl/handlers/scripts");
const system = require("../server/deviceControl/handlers/system");
const desktopBridge = require("../server/deviceControl/desktopBridge");
const { HOSTED_ENVIRONMENT_MARKERS } = require("../server/deviceControl/runtimeEnvironment");
const { needsApprovalBeforeFastDispatch, isSafeDeterministicFastIntent, isPcStatusRequest, tryFastDispatch } = require("../server/fastDispatcher");
const { videoRequest } = require("../server/browserPlayback");

test("media follow-ups are limited to the last matching request and never search a private correction", () => {
  const previous = (age = 0) => [{ role: "user", content: "Open YouTube and play mountain video" },
    { role: "assistant", content: "YouTube playback verified", at: new Date(Date.now() - age).toISOString() }];
  assert.equal(videoRequest("Snowy mountain video", previous), "Snowy mountain video");
  assert.equal(videoRequest("Snowy mountain video", () => previous(31 * 60_000)), null);
  assert.equal(videoRequest("Snowy mountain video", () => []), null);
  for (const prompt of ["I meant my email is test@example.org", "I meant my password", "what is a mountain video",
    "I meant my car", "Snowy mountain video?", "river song", "don't play the mountain video", "send a mountain video"]) {
    assert.equal(videoRequest(prompt, previous), null, prompt);
  }
  assert.equal(isSafeDeterministicFastIntent("Open YouTube and play mountain video"), true);
  assert.equal(isSafeDeterministicFastIntent("Open YouTube and play mountain video then delete file secret"), false);
  assert.equal(isSafeDeterministicFastIntent('Open YouTube and play "Mountain then open river"'), true);
});

test("a command inside an unquoted YouTube title cannot leak into a search or run another task", async () => {
  const result = await tryFastDispatch("Open YouTube and play mountain video then delete file secret");
  assert.equal(result.ok, false);
  assert.match(result.answer, /next task separately/);
});

test("only complete PC status questions can start during a prompt save", () => {
  for (const prompt of ["Show system info", "Show system information", "What are my PC specs?", "Which apps are running right now?"]) {
    assert.equal(isPcStatusRequest(prompt), true, prompt);
  }
  for (const prompt of [
    "Show system info then open Calculator", "Lock the screen", "Close all windows",
    "How much memory does my pc have and then type hello", "open calculator",
    "Send WhatsApp message to Test: Show system info", "Take a screenshot", "How do I list open windows?",
  ]) assert.equal(isPcStatusRequest(prompt), false, prompt);
});

test("PC launch wording is separated from app names, including aliases and compound steps", async t => {
  const saved = process.env.RAILWAY_SERVICE_ID;
  process.env.RAILWAY_SERVICE_ID = "test-service";
  t.after(() => {
    if (saved === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = saved;
  });
  const sent = [];
  t.mock.method(desktopBridge, "isConnected", () => true);
  t.mock.method(desktopBridge, "sendCommand", async (session, action, params, owner) => {
    sent.push([session, action, params.app, owner]);
    return { opened: params.app, verifiedWindow: true };
  });
  const ctx = { sessionId: "chat", ownerId: "owner" };
  for (const [request, app] of [
    ["Please open Calculator on my PC.", "calculator"],
    ["Sia, can you open the calculater app on this laptop for me?", "calculator"],
    ["Open the Notepad app on this laptop", "notepad"],
    ["Launch the Task Manager for me", "task manager"],
    ["Bring up Windows Calculator", "calculator"],
    ["Switch to calc on my computer", "calculator"],
    ["Launch Paint on this Windows 11 computer", "paint"],
    ["Open Krita on my PC", "krita"],
    ["Open the file explorer on the desktop", "file explorer"],
  ]) {
    assert.equal(isSafeDeterministicFastIntent(request), true, request);
    const result = await tryFastDispatch(request, ctx);
    assert.equal(result.ok, true, request);
    assert.deepEqual(sent.splice(0), [["chat", "open_app", app, "owner"]], request);
    assert.equal(result.steps[0].params.app, app);
  }
  const compound = await tryFastDispatch("Open the calculator and then launch Notepad on my PC.", ctx);
  assert.equal(compound.ok, true);
  assert.deepEqual(sent.splice(0).map(entry => entry[2]), ["calculator", "notepad"]);
  for (const request of ["Open Calculator on my Android phone", "Open WhatsApp on my phone"]) {
    assert.equal(isSafeDeterministicFastIntent(request), false, request);
    assert.equal((await tryFastDispatch(request, ctx)).matched, false, request);
  }
  assert.deepEqual(sent, []);
});

test("a timed out PC launch stays unconfirmed and is never dispatched twice", async t => {
  const saved = process.env.RAILWAY_SERVICE_ID;
  process.env.RAILWAY_SERVICE_ID = "hosted-timeout";
  t.after(() => {
    if (saved === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = saved;
  });
  t.mock.method(desktopBridge, "isConnected", () => true);
  const events = [];
  t.mock.method(desktopBridge, "sendCommand", async () => {
    events.push("dispatch");
    throw new Error("Local desktop companion timed out.");
  });
  const result = await tryFastDispatch("Please open Calculator on my PC.", {
    sessionId: "time-limit", onPcWait: () => events.push("waiting"),
  });
  assert.deepEqual(events, ["waiting", "dispatch"]);
  assert.equal(result.ok, false);
  assert.match(result.answer, /confirmation.*check the pc before retrying/i);
  assert.doesNotMatch(result.answer, /opened|did not complete/i);
});

test("launch normalization preserves embedded queries and app names containing common words", () => {
  for (const text of ["youtube how to use paint on my pc", "the weather app pro", "my calendar", "my files",
    "google how to take a screenshot on my laptop", "the app", "https://example.com/path"]) {
    assert.equal(system.normalizeLaunchTarget(text), text);
  }
  assert.equal(system.normalizeLaunchTarget("the Whats App application on my PC"), "whatsapp");
  assert.equal(system.normalizeLaunchTarget("the Google Calendar app on my laptop"), "google calendar");
});

test("spoken configuration requests read only the paired PC's reported fields", async t => {
  const { heuristicClassify } = require("../server/classifier");
  const saved = process.env.RAILWAY_SERVICE_ID;
  process.env.RAILWAY_SERVICE_ID = "test";
  t.after(() => {
    if (saved === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = saved;
  });
  t.mock.method(desktopBridge, "isConnected", () => true);
  let reply = { platform: "fixturePC", totalMemMB: 2048, cpuCount: 4 };
  t.mock.method(desktopBridge, "sendCommand", async (session, action) => {
    assert.equal(session, "test-session");
    assert.equal(action, "get_system_info");
    return reply;
  });
  for (const request of ["tell me my device configuration", "Sia, what are my laptop specs?", "Please show me this PC's specifications"]) {
    assert.equal(heuristicClassify(request), "device_control");
    assert.equal(isSafeDeterministicFastIntent(request), true);
    const result = await tryFastDispatch(request, { sessionId: "test-session" });
    assert.equal(result.ok, true);
    assert.match(result.answer, /fixturePC, 2048 MiB RAM, 4 logical processors/);
    assert.doesNotMatch(result.answer, /undefined|NaN|x64|arm64|Uptime/);
  }
  reply = {};
  assert.equal((await tryFastDispatch("my device specs", { sessionId: "test-session" })).ok, false);
  assert.equal(isSafeDeterministicFastIntent("Explain how to change my device configuration"), false);
});

test("running-app replies show window evidence and identify older process-only inventories", async t => {
  for (const key of HOSTED_ENVIRONMENT_MARKERS) {
    const old = process.env[key];
    delete process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  let inventory = { success: true, scope: "desktop_windows", observedAt: "2026-04-03T05:01:09.145Z", windows: [
    { name: "msedge", title: "SIA — Edge", minimized: false },
    { name: "chrome", title: "Example — Chrome", minimized: true },
  ] };
  t.mock.method(ACTIONS.list_running_apps, "handler", async () => inventory);
  const current = await tryFastDispatch("list running apps");
  assert.equal(current.ok, true);
  assert.match(current.answer, /2 open desktop windows/);
  assert.match(current.answer, /Snapshot taken 2026-04-03 05:01:09 UTC\./);
  assert.match(current.answer, /1 minimized\. Hidden windows and background processes are excluded\./);
  assert.deepEqual(current.answer.split("\n").slice(1), [
    "- SIA — Edge — msedge",
    "- Example — Chrome — chrome [minimized]",
  ]);
  const compound = await tryFastDispatch("list running apps and then show open windows");
  assert.equal(compound.answer, current.answer + "\n\n" + current.answer);
  const { heuristicClassify } = require("../server/classifier");
  for (const request of [
    "Sia, what apps are running right now?", "Show me the active apps", "which apps are open on my laptop?",
    "Tell me what programs are currently running", "list running applications", "What windows do I have open?", "Open windows",
    "tell me the running apps", "what's running on my PC?", "detected runing apps", "show me all the running apps",
    "Show me the programs running on my computer", "Which apps are open now on my PC?",
    "list all the apps that are currently running", "apps running on my laptop",
  ]) {
    assert.equal(heuristicClassify(request), "device_control", request);
    assert.equal(isSafeDeterministicFastIntent(request), true, request);
    assert.equal((await tryFastDispatch(request)).answer, current.answer, request);
  }
  for (const request of ["How do I check running apps?", "What apps are running on the server?", "What apps are open source?", "apps running on a different PC", "list programs running on the server"]) {
    assert.equal(isSafeDeterministicFastIntent(request), false, request);
  }
  inventory.windows.push({ name: "MSEdge", title: "Another browser window" });
  const count = await tryFastDispatch("How many apps are running right now?");
  assert.match(count.answer, /3 open desktop windows.*2 distinct process names/);
  assert.match(count.answer, /Snapshot taken 2026-04-03 05:01:09 UTC\./);
  assert.doesNotMatch(count.answer, /SIA — Edge|Another browser window/);
  delete inventory.scope;
  const legacy = await tryFastDispatch("list running apps");
  assert.match(legacy.answer, /older companion does not verify/);
  assert.doesNotMatch(legacy.answer, /Detected.*application windows/);
  inventory = { success: true };
  const missing = await tryFastDispatch("list running apps");
  assert.equal(missing.ok, false);
  assert.doesNotMatch(missing.answer, /0 open desktop windows/);
  for (const bad of [
    { success: true, scope: "desktop_windows", count: 7, windows: [] },
    { success: true, scope: "desktop_windows", observedAt: "invalid", windows: [] },
    { success: true, scope: "desktop_windows", windows: [{ name: "editor", title: "Example", pid: -1 }] },
    { success: false, windows: [] }, { windows: [null] }, { windows: [{}] },
    { success: true, scope: "desktop_windows", windows: [{ name: "editor", title: " " }] },
    { success: true, scope: "desktop_windows", windows: [{ name: "editor", title: "Example", minimized: "false" }] },
  ]) {
    inventory = bad;
    const failure = await tryFastDispatch("what apps are running?");
    assert.equal(failure.ok, false);
    assert.doesNotMatch(failure.answer, /reported \d/);
  }
});

test("pre-model fast routing is limited to single safe deterministic commands", () => {
  for (const instruction of [
    "open calculator",
    "open Genshin Impact",
    "launch Krita",
    "minimize Notepad window",
    "restore Notepad",
    "set volume to 35",
    "next track",
    "How much RAM does this PC have?",
  ]) {
    assert.equal(isSafeDeterministicFastIntent(instruction), true, instruction);
  }
  for (const instruction of [
    "Launch the editor and type my note",
    "send WhatsApp message to Anuj hello",
    "add an iPhone to my cart",
    "run command Get-Process",
    "press enter",
    "open my files and organize them",
  ]) {
    assert.equal(isSafeDeterministicFastIntent(instruction), false, instruction);
  }
});

test("hosted WhatsApp navigation reuses the browser first and falls back only to the paired PC for the home page", async (t) => {
  const browser = require("../server/deviceControl/browserBridge");
  const saved = process.env.RAILWAY_SERVICE_ID;
  process.env.RAILWAY_SERVICE_ID = "test-service";
  t.after(() => {
    if (saved === undefined) delete process.env.RAILWAY_SERVICE_ID;
    else process.env.RAILWAY_SERVICE_ID = saved;
  });
  const seen = [];
  const ctx = { sessionId: "voice-session", ownerId: "paired-owner" };
  let connected = false;
  t.mock.method(browser, "isConnected", () => connected);
  t.mock.method(browser, "sendCommand", async (...args) => { seen.push(args); return { reusedTab: true }; });
  t.mock.method(desktopBridge, "isConnected", (session, owner) => session === ctx.sessionId && owner === ctx.ownerId);
  t.mock.method(desktopBridge, "sendCommand", async (...args) => { seen.push(args); return { reused: true }; });
  for (const prompt of ["open WhatsApp", "Sia, open Whats App.", "Please launch What's App"]) {
    const result = await tryFastDispatch(prompt, ctx);
    assert.equal(result.ok, true, prompt);
    assert.match(result.answer, /switched to active WhatsApp/i);
    assert.deepEqual(seen.pop(), [ctx.sessionId, "open_url", { url: "https://web.whatsapp.com/", reuseOnly: true }, ctx.ownerId]);
  }
  await assert.rejects(system.openUrl({ url: "https://web.whatsapp.com/send?text=hi" }, ctx), /not connected/);
  await assert.rejects(system.openApp({ app: "WhatsApp", query: "hello" }, ctx), /review the message/);
  assert.equal(seen.length, 0);
  connected = true;
  assert.equal((await tryFastDispatch("open WhatsApp Web", ctx)).ok, true);
  assert.deepEqual(seen, [[ctx.sessionId, "SIA_OPEN_URL", { url: "https://web.whatsapp.com/", reuseOnly: true }]]);
});

test("ambiguous personal calendar requests ask which service instead of launching an unrelated app", async () => {
  const result = await tryFastDispatch("open my calendar");
  assert.equal(result.matched, true);
  assert.equal(result.category, "clarification");
  assert.match(result.answer, /Google Calendar or Outlook/i);
  assert.deepEqual(result.steps, []);
});

test("deterministic safe PC tasks route to the requested action with truthful results", async () => {
  const envNames = ["RAILWAY_SERVICE_ID", "RAILWAY_PUBLIC_DOMAIN", "RENDER"];
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  const restores = [];
  const calls = [];
  const patch = (target, key, replacement) => {
    const original = target[key];
    target[key] = replacement;
    restores.push(() => { target[key] = original; });
  };
  const patchAction = (name, handler) => patch(ACTIONS[name], "handler", handler);

  for (const name of envNames) delete process.env[name];
  patch(system, "normalizeAppName", (value) => String(value).trim().toLowerCase());
  patch(system, "openApp", async (params) => {
    calls.push(["open_app", params]);
    return { success: true, opened: params.app };
  });
  patch(system, "openUrl", async (params) => {
    calls.push(["open_url", params]);
    return { success: true, url: params.url };
  });
  patch(files, "resolvePath", (value) => value);
  patch(scripts, "runCommand", async ({ command }) => ({ success: true, stdout: `ran ${command}` }));

  const actionStubs = {
    set_volume: async (params) => ({ success: true, ...params }),
    adjust_volume: async ({ delta }) => ({ adjustedBy: delta, volume: Math.max(0, Math.min(100, 50 + delta)) }),
    ui_type: async (params) => {
      calls.push(["ui_type", params]);
      return { success: true, ...params };
    },
    ui_press_key: async (params) => ({ success: true, ...params }),
    ui_scroll: async (params) => ({ success: true, ...params }),
    take_screenshot: async () => ({ success: true, screenshot: "mock.png" }),
    get_system_info: async () => ({ platform: "test", architecture: "x64", freeMemMB: 10, totalMemMB: 20, cpuCount: 2, uptimeSeconds: 60, uptimeFormatted: "1m" }),
    media_control: async (params) => ({ success: true, ...params }),
    window_control: async (params) => {
      calls.push(["window_control", params]);
      return { success: true, ...params };
    },
    lock_workstation: async () => ({ success: true, requestAccepted: true, verified: false }),
    set_brightness: async (params) => ({ success: true, ...params }),
    list_running_apps: async () => ({ success: true, windows: [{ name: "Calculator" }] }),
  };
  for (const [name, handler] of Object.entries(actionStubs)) patchAction(name, handler);

  try {
    const cases = [
      ["open calculator", "open_app"],
      ["Open Calculator on this PC and confirm only after verifying it opened.", "open_app"],
      ["Would you mind opening Calculator?", "open_app"],
      ["open Genshin Impact", "open_app"],
      ["launch Krita", "open_app"],
      ["open https://example.com", "open_url"],
      ["search for blue orchid on google", "open_url"],
      ["open notepad and type hello", "open_and_type"],
      ["type hello there", "ui_type"],
      ["press escape", "ui_press_key"],
      ["scroll down 3", "ui_scroll"],
      ["set volume to 42", "set_volume"],
      ["mute volume", "set_volume"],
      ["increase volume by 12", "adjust_volume"],
      ["take screenshot", "take_screenshot"],
      ["system info", "get_system_info"],
      ["How much RAM does this PC have?", "get_system_info"],
      ["play/pause", "media_control"],
      ["next track", "media_control"],
      ["previous track", "media_control"],
      ["stop music", "media_control"],
      ["show desktop", "window_control"],
      ["minimize active window", "window_control"],
      ["minimize window", "window_control"],
      ["minimize", "window_control"],
      ["minimize the current window", "window_control"],
      ["minimise active window", "window_control"],
      ["maximize active window", "window_control"],
      ["restore active window", "window_control"],
      ["minimize Calculator window", "window_control"],
      ["maximize the Calculator window", "window_control"],
      ["restore Calculator", "window_control"],
      ["lock pc", "lock_workstation"],
      ["lock screen", "lock_workstation"],
      ["lock the screen", "lock_workstation"],
      ["lock my screen", "lock_workstation"],
      ["brightness 45", "set_brightness"],
      ["dim screen", "set_brightness"],
      ["brighten screen", "set_brightness"],
      ["list running apps", "list_running_apps"],
    ];

    for (const [command, expectedAction] of cases) {
      const result = await tryFastDispatch(command);
      assert.equal(result.matched, true, `${command} should be handled deterministically`);
      assert.equal(result.ok, true, `${command} should report the mocked action result`);
      assert.equal(result.steps[0].action, expectedAction, `${command} should route to ${expectedAction}`);
      if (command === "take screenshot") assert.match(result.answer, /Captured screenshot and saved it to mock\.png/);
    }
    assert.deepEqual(calls.filter(([action]) => action === "window_control").slice(-3), [
      ["window_control", { action: "minimize", title: "calculator" }],
      ["window_control", { action: "maximize", title: "calculator" }],
      ["window_control", { action: "restore", title: "calculator" }],
    ]);

    const searchOnly = await tryFastDispatch("play jazz on spotify");
    assert.equal(searchOnly.matched, true);
    assert.equal(searchOnly.steps[0].action, "open_app");
    assert.equal(searchOnly.ok, false, "a search-only result cannot prove Spotify playback");
    assert.match(searchOnly.answer, /couldn't verify playback/);
    const reuseUrl = await tryFastDispatch(
      "open https://example.com using only the already open matching browser tab. Do not create a new tab or reload the page.",
    );
    assert.equal(reuseUrl.matched, true);
    assert.equal(reuseUrl.ok, true);
    assert.deepEqual(reuseUrl.steps[0].params, { url: "https://example.com", reuseOnly: true });
    assert.deepEqual(calls.filter(([action]) => action === "open_url").at(-1), [
      "open_url",
      { url: "https://example.com", reuseOnly: true },
    ]);

    patchAction("set_brightness", async () => ({ success: true, brightness: 44, verified: true }));
    const actualBrightness = await tryFastDispatch("brightness 45");
    assert.equal(actualBrightness.ok, true);
    assert.match(actualBrightness.answer, /44%/);
    assert.doesNotMatch(actualBrightness.answer, /45%/);

    patchAction("set_brightness", async () => ({ success: false, brightness: 45, verified: false, error: "display level was not changed" }));
    const unverifiedBrightness = await tryFastDispatch("brightness 45");
    assert.equal(unverifiedBrightness.ok, false);
    assert.match(unverifiedBrightness.answer, /display level was not changed/i);
    assert.doesNotMatch(unverifiedBrightness.answer, /Adjusted brightness/);

    const compound = await tryFastDispatch("volume up and then next track");
    assert.equal(compound.matched, true);
    assert.equal(compound.ok, true);
    assert.deepEqual(compound.steps.map((step) => step.action), ["adjust_volume", "media_control"]);

    const typedBeforeFailedOpen = calls.filter(([action]) => action === "ui_type").length;
    patch(system, "openApp", async () => ({ ok: false, error: "application launch failed" }));
    const failedOpenAndType = await tryFastDispatch("open notepad and type do not leak");
    assert.equal(failedOpenAndType.ok, false);
    assert.match(failedOpenAndType.answer, /typing was skipped/i);
    assert.equal(calls.filter(([action]) => action === "ui_type").length, typedBeforeFailedOpen);

    patchAction("set_volume", async () => ({ success: false, error: "device unavailable" }));
    const failedAction = await tryFastDispatch("set volume to 31");
    assert.equal(failedAction.ok, false);
    assert.match(failedAction.answer, /device unavailable/);

    patchAction("set_volume", async () => ({ success: false, error: "device unavailable" }));
    const failedMute = await tryFastDispatch("mute volume");
    assert.equal(failedMute.ok, false);
    assert.match(failedMute.answer, /did not complete.*device unavailable/i);
    assert.doesNotMatch(failedMute.answer, /Muted volume/);

    patchAction("media_control", async () => ({ success: false, error: "No active media player." }));
    const failedPlayback = await tryFastDispatch("next track");
    assert.equal(failedPlayback.ok, false);
    assert.match(failedPlayback.answer, /did not complete.*No active media player/i);
    assert.doesNotMatch(failedPlayback.answer, /Skipped to next track/);

    assert.ok(calls.some(([action, params]) => action === "open_app" && params.app === "calculator"));
    assert.ok(calls.some(([action, params]) => action === "open_url" && params.url.includes("blue%20orchid")));
  } finally {
    for (const restore of restores.reverse()) restore();
    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});

test("hosted minimize and lock commands reach the paired PC and surface connection failures", async () => {
  const envNames = HOSTED_ENVIRONMENT_MARKERS;
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  const originalIsConnected = desktopBridge.isConnected;
  const originalSendCommand = desktopBridge.sendCommand;
  const sent = [];
  envNames.forEach((name) => delete process.env[name]);
  process.env.RAILWAY_GIT_COMMIT_SHA = "test-hosted-window-revision";
  desktopBridge.isConnected = (sessionId, ownerId) => sessionId === "hosted-window-session" && ownerId === "hosted-window-owner";
  desktopBridge.sendCommand = async (sessionId, action, params, ownerId) => {
    sent.push({ sessionId, action, params, ownerId });
    if (action === "open_app") return { opened: "Free Fire MAX x NARUTO", verifiedWindow: true };
    return action === "window_control"
      ? { success: true, action: "minimize", verified: true }
      : { success: true, requestAccepted: true, verified: false };
  };

  try {
    const context = { sessionId: "hosted-window-session", ownerId: "hosted-window-owner" };
    const minimized = await tryFastDispatch("minimise active window", context);
    const locked = await tryFastDispatch("lock my screen", context);
    const freeFire = await tryFastDispatch("open free fire", context);
    const installedApp = await tryFastDispatch("open Obsidian", context);
    assert.equal(minimized.ok, true);
    assert.equal(minimized.steps[0].action, "window_control");
    assert.equal(locked.ok, true);
    assert.equal(locked.steps[0].action, "lock_workstation");
    assert.equal(freeFire.ok, true);
    assert.equal(freeFire.steps[0].action, "open_app");
    assert.equal(installedApp.ok, true);
    assert.equal(installedApp.steps[0].action, "open_app");
    assert.deepEqual(sent, [
      { ...context, action: "window_control", params: { action: "minimize" } },
      { ...context, action: "lock_workstation", params: {} },
      { ...context, action: "open_app", params: { app: "free fire", query: undefined } },
      { ...context, action: "open_app", params: { app: "obsidian", query: undefined } },
    ]);

    desktopBridge.isConnected = () => false;
    const disconnected = await tryFastDispatch("minimize active window", context);
    assert.equal(disconnected.ok, false);
    assert.match(disconnected.answer, /local SIA desktop companion/i);
    assert.equal(disconnected.steps[0].action, "device_control");

    const disconnectedUnknownApp = await tryFastDispatch("open Obsidian", context);
    assert.equal(disconnectedUnknownApp.ok, false);
    assert.match(disconnectedUnknownApp.answer, /local SIA desktop companion/i);
    assert.equal(disconnectedUnknownApp.steps[0].action, "device_control");
  } finally {
    desktopBridge.isConnected = originalIsConnected;
    desktopBridge.sendCommand = originalSendCommand;
    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});

test("commands with external or protected effects are held for the approval-capable agent", () => {
  for (const command of [
    "Send WhatsApp message Anuj hello",
    "Message Ali Hi! Are you free?",
    "Text Priya Sharma: hello",
    "Message +44 7700 900123: Hi",
    "Message Sam",
    "press enter",
    "delete file notes.txt",
    "run command whoami",
    "place order for a phone",
    "call Anuj",
    "copy the password to clipboard",
  ]) {
    assert.equal(needsApprovalBeforeFastDispatch(command), true, `${command} needs the approval path`);
  }
});
