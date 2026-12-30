const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const WebSocket = require("ws");

test("authenticated hosted device commands reach the paired desktop owner", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-desktop-http-"));
  const port = 31000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server", "index.js"), "--local-accounts"], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      NODE_ENV: "production",
      SIA_PASSWORD: "desktop-test-password",
      SESSION_SECRET: "desktop-test-session-secret",
      OPENROUTER_API_KEY: "",
      NEON_DATABASE_URL: "",
      DATABASE_URL: "",
      SIA_MEDIA_PROVIDER: "runway",
      SIA_DATA_DIR: dataDir,
      RAILWAY_SERVICE_ID: "desktop-test-service",
      HOST: "127.0.0.1",
      PORT: String(port),
    },
    stdio: "ignore",
  });
  t.after(async () => {
    child.kill();
    await new Promise((resolve) => child.once("exit", resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  const startupDeadline = Date.now() + 30_000;
  while (Date.now() < startupDeadline) {
    if (child.exitCode !== null) assert.fail(`SIA exited during startup (${child.exitCode})`);
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) { ready = true; break; }
    } catch (_) { /* Wait for the test server to bind. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(ready, true, "SIA test server should become available");

  const publicBrowserStatus = await fetch(`${base}/api/browser-companion/status`);
  assert.equal(publicBrowserStatus.status, 401, "browser companion status must remain session-protected");

  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "desktop-test-password" }),
  });
  assert.equal(login.status, 200);
  const cookie = (typeof login.headers.getSetCookie === "function"
    ? login.headers.getSetCookie()
    : [login.headers.get("set-cookie")])
    .map((value) => value.split(";")[0]).join("; ");
  assert.ok(cookie.includes("sia_session="));

  await t.test("the first background device task creates default history and deletion clears it", async () => {
    const headers = { Cookie: cookie, "Content-Type": "application/json" };
    const read = async route => {
      const response = await fetch(base + route, { headers });
      assert.equal(response.status, 200, route);
      return response.json();
    };
    const history = () => read("/api/history?conversationId=default");
    assert.deepEqual((await read("/api/conversations")).conversations, []);
    const instruction = "Open Wikipedia";
    const response = await fetch(base + "/api/device/command", {
      method: "POST", headers,
      body: JSON.stringify({ instruction, conversationId: "default", background: true, waitForResult: true }),
    });
    assert.equal(response.status, 200);
    const { taskId } = await response.json();
    const until = Date.now() + 10000;
    let saved = await history();
    while (saved.inProgress && Date.now() < until) {
      await new Promise(resolve => setTimeout(resolve, 50));
      saved = await history();
    }
    assert.equal(saved.inProgress, false);
    const task = await read("/api/device/task/" + encodeURIComponent(taskId));
    assert.match(task.finalAnswer, /browser companion.*not connected/i);
    assert.deepEqual(saved.messages.map(m => [m.role, m.content, m.id, m.at]), [
      ["user", instruction, task.userMessageId, task.userMessageAt],
      ["assistant", task.finalAnswer, task.assistantMessageId, task.assistantMessageAt],
    ]);
    assert.deepEqual((await read("/api/conversations")).conversations.map(c => [c.id, c.title]), [["default", instruction]]);
    const removed = await fetch(base + "/api/conversations/default", {
      method: "DELETE", headers, body: JSON.stringify({ confirm: true }),
    });
    assert.equal(removed.status, 200);
    assert.deepEqual((await history()).messages, []);
    assert.deepEqual((await read("/api/conversations")).conversations, []);
  });

  const prepare = (signedIn = true) => fetch(base + "/api/voice/prepare-pc", {
    method: "POST", headers: signedIn ? { Cookie: cookie } : {},
  });
  assert.equal((await prepare(false)).status, 401);
  assert.equal((await prepare()).status, 503);
  const dictate = (bytes, signedIn = true, connection) => fetch(base + "/api/voice/transcribe/pc", {
    method: "POST", body: Buffer.from(bytes),
    headers: { "content-type": "application/octet-stream", ...(signedIn ? { Cookie: cookie } : {}),
      ...(connection ? { "X-SIA-Dictation-Connection": connection } : {}) },
  });
  assert.equal((await dictate([1, 2], false)).status, 401);
  assert.equal((await dictate([1])).status, 400);
  assert.equal((await dictate([1, 2])).status, 503);

  const deviceImageResponse = await fetch(`${base}/api/device/command`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ instruction: "Make me some images of a lion" }),
  });
  assert.equal(deviceImageResponse.status, 200);
  const deviceImage = await deviceImageResponse.json();
  assert.equal(deviceImage.status, "done");
  assert.equal(deviceImage.mediaIntent.kind, "image");
  assert.equal(deviceImage.mediaIntent.action, "generate");
  assert.match(deviceImage.finalAnswer, /SIA Media Studio/);
  assert.equal(deviceImage.log.length, 1);

  const disconnectedResponse = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "open calculator" }),
  });
  assert.equal(disconnectedResponse.status, 200);
  const disconnectedEvents = await disconnectedResponse.text();
  const disconnectedDone = disconnectedEvents.split("\n\n").find((block) => block.startsWith("event: done\n"));
  assert.ok(disconnectedDone, "unpaired app launch should return a completed dispatch result");
  assert.equal(JSON.parse(disconnectedDone.split("data: ")[1]).ok, false);
  assert.match(disconnectedEvents, /Desktop Companion is not connected/);
  assert.doesNotMatch(disconnectedEvents, /SIA could not get an AI response/);

  const disconnectedBrowserResponse = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "open youtube" }),
  });
  const disconnectedBrowserEvents = await disconnectedBrowserResponse.text();
  assert.match(disconnectedBrowserEvents, /browser companion is not connected to this chat/);
  assert.doesNotMatch(disconnectedBrowserEvents, /SIA could not get an AI response/);

  const disconnectedWhatsAppResponse = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Send WhatsApp message anuj hello." }),
  });
  const disconnectedWhatsAppEvents = await disconnectedWhatsAppResponse.text();
  assert.match(disconnectedWhatsAppEvents, /no browser or Android companion is connected/i);
  assert.doesNotMatch(disconnectedWhatsAppEvents, /Autonomous Goal Planner completed/);

  const disconnectedOpenAndMessageResponse = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Open WhatsApp and send a message to anuj. Hello." }),
  });
  const disconnectedOpenAndMessageEvents = await disconnectedOpenAndMessageResponse.text();
  assert.match(disconnectedOpenAndMessageEvents, /no browser or Android companion is connected/i);
  assert.doesNotMatch(disconnectedOpenAndMessageEvents, /Autonomous Goal Planner completed/);
  assert.doesNotMatch(disconnectedOpenAndMessageEvents, /SIA could not get an AI response/i);

  const forcedModelWhatsAppResponse = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "Send WhatsApp message anuj hello.",
      forceModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    }),
  });
  const forcedModelWhatsAppEvents = await forcedModelWhatsAppResponse.text();
  assert.match(forcedModelWhatsAppEvents, /no browser or Android companion is connected/i);
  assert.doesNotMatch(forcedModelWhatsAppEvents, /Autonomous Goal Planner completed/);

  const disconnectedBrowserStatus = await fetch(`${base}/api/browser-companion/status`, { headers: { Cookie: cookie } });
  assert.deepEqual(await disconnectedBrowserStatus.json(), { ok: true, connected: false });
  const browserPairResponse = await fetch(`${base}/api/browser-companion/pair`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(browserPairResponse.status, 200);
  const browserPair = await browserPairResponse.json();
  assert.ok(browserPair.sessionId && browserPair.pairToken);
  const browserUrl = new URL("/ws/browser", base.replace(/^http/, "ws"));
  browserUrl.searchParams.set("sessionId", browserPair.sessionId);
  browserUrl.searchParams.set("pairToken", browserPair.pairToken);
  const browserWs = new WebSocket(browserUrl);
  await new Promise((resolve, reject) => {
    browserWs.once("open", resolve);
    browserWs.once("error", reject);
  });
  t.after(() => { if (browserWs.readyState === WebSocket.OPEN) browserWs.close(); });

  const browserActions = [];
  const videoActions = [];
  browserWs.on("message", (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type === "SIA_OPEN_URL" && message.params.playVideo) {
      const query = new URL(message.params.url).searchParams.get("search_query");
      videoActions.push(query);
      const result = videoActions.length === 1 ? { opened: true } :
        { opened: true, playing: true, videoId: "fixture1234", advancedSeconds: 0.25, reusedTab: true };
      browserWs.send(JSON.stringify({ id: message.id, ok: true, result }));
      return;
    }
    if (message.type === "resolve_whatsapp_contact") {
      const contact = message.params?.candidates?.includes("Anuj Singh") ? "Anuj Singh" : "Anuj";
      browserWs.send(JSON.stringify({
        id: message.id,
        ok: true,
        result: { contact, ambiguous: false, matches: [contact], available: true },
      }));
      return;
    }
    if (message.type !== "send_whatsapp") return;
    browserActions.push(message);
    browserWs.send(JSON.stringify({
      id: message.id,
      ok: true,
      result: { sent: true, verified: true, reusedTab: true },
    }));
  });

  await t.test("YouTube needs playback evidence and a same-chat title refinement uses the connected browser once", async () => {
    const send = (route, data) => fetch(base + "/api/" + route, {
      method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(data),
    });
    const chat = (await (await send("conversations", {})).json()).conversation.id;
    const initial = await (await send("chat/stream", { message: "Open YouTube and play 295 song", conversationId: chat })).text();
    assert.match(initial, /couldn't verify YouTube playback/);
    assert.doesNotMatch(initial, /ready on screen|YouTube playback verified/);
    const refined = await (await send("chat/stream", { message: "Sindhu Munshi Vaala 295 song.", conversationId: chat })).text();
    assert.match(refined, /YouTube playback verified/);
    const panel = await (await send("device/command", { instruction: "Play a silent mountain video on YouTube",
      conversationId: chat, background: true, waitForResult: true })).json();
    assert.equal(panel.status, "done", JSON.stringify(panel));
    const updated = await (await send("device/command", { instruction: "I meant a silent waterfall video",
      conversationId: chat, background: true, waitForResult: true })).json();
    assert.equal(updated.status, "done", JSON.stringify(updated));
    const ordinary = await (await send("chat", { message: "Sia, please play space documentary on YouTube.", conversationId: chat })).json();
    assert.equal(ordinary.ok, true);
    const voice = await (await fetch(base + "/api/voice-command", {
      method: "POST", headers: { "X-Sia-Password": "desktop-test-password", "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Play a planet video on YouTube", sessionId: browserPair.sessionId }),
    })).json();
    assert.equal(voice.ok, true);
    assert.deepEqual(videoActions, ["295 song", "Sindhu Munshi Vaala 295 song", "a silent mountain video",
      "a silent waterfall video", "space documentary", "a planet video"]);
  });

  const deviceWhatsAppResponse = await fetch(`${base}/api/device/command`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ reviewBeforeSend: true, instruction: "Open WhatsApp and send a message to anuj. Hello." }),
  });
  assert.equal(deviceWhatsAppResponse.status, 200);
  const deviceWhatsApp = await deviceWhatsAppResponse.json();
  assert.equal(deviceWhatsApp.status, "awaiting_confirmation");
  assert.equal(deviceWhatsApp.pendingConfirmation.action, "send_whatsapp_message");
  assert.deepEqual(deviceWhatsApp.pendingConfirmation.params, { to: "Anuj", message: "Hello." });
  assert.equal(deviceWhatsApp.log.filter((entry) => entry.type === "action").length, 0);
  const deniedDeviceWhatsApp = await fetch(`${base}/api/device/confirm`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      taskId: deviceWhatsApp.taskId,
      confirmationId: deviceWhatsApp.pendingConfirmation.confirmationId,
      approved: false,
    }),
  });
  assert.equal(deniedDeviceWhatsApp.status, 200);
  assert.equal((await deniedDeviceWhatsApp.json()).status, "error");
  assert.equal(browserActions.length, 0, "the device panel must not send before approval");

  const backgroundWhatsAppChatResponse = await fetch(`${base}/api/conversations`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: "{}",
  });
  const backgroundWhatsAppChat = (await backgroundWhatsAppChatResponse.json()).conversation;
  const backgroundWhatsAppResponse = await fetch(`${base}/api/device/command`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      instruction: "Send WhatsApp message to anuj hello from background test.",
      reviewBeforeSend: true,
      background: true,
      conversationId: backgroundWhatsAppChat.id,
    }),
  });
  assert.equal(backgroundWhatsAppResponse.status, 200);
  const backgroundWhatsAppTask = await backgroundWhatsAppResponse.json();
  assert.equal(backgroundWhatsAppTask.status, "running");
  let backgroundWhatsAppPending = null;
  const backgroundWhatsAppDeadline = Date.now() + 3000;
  while (Date.now() < backgroundWhatsAppDeadline) {
    const taskResponse = await fetch(`${base}/api/device/task/${encodeURIComponent(backgroundWhatsAppTask.taskId)}`, {
      headers: { Cookie: cookie },
      cache: "no-store",
    });
    backgroundWhatsAppPending = await taskResponse.json();
    if (backgroundWhatsAppPending.status !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(backgroundWhatsAppPending?.status, "awaiting_confirmation");
  assert.equal(backgroundWhatsAppPending.conversationId, backgroundWhatsAppChat.id);
  const backgroundWhatsAppHistoryResponse = await fetch(`${base}/api/history?conversationId=${encodeURIComponent(backgroundWhatsAppChat.id)}`, {
    headers: { Cookie: cookie },
    cache: "no-store",
  });
  const backgroundWhatsAppHistory = await backgroundWhatsAppHistoryResponse.json();
  assert.deepEqual(backgroundWhatsAppHistory.messages.map((message) => message.role), ["user"]);
  assert.equal(backgroundWhatsAppPending.userMessageId, backgroundWhatsAppHistory.messages[0].id);
  assert.equal(backgroundWhatsAppPending.userMessageAt, backgroundWhatsAppHistory.messages[0].at);
  assert.equal(backgroundWhatsAppPending.assistantMessageId, undefined);
  assert.match(backgroundWhatsAppHistory.messages[0].content, /WhatsApp message to anuj/i);
  const backgroundWhatsAppDecline = await fetch(`${base}/api/device/confirm`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      taskId: backgroundWhatsAppTask.taskId,
      confirmationId: backgroundWhatsAppPending.pendingConfirmation.confirmationId,
      approved: false,
      conversationId: backgroundWhatsAppChat.id,
    }),
  });
  assert.equal(backgroundWhatsAppDecline.status, 200);
  const declined = await backgroundWhatsAppDecline.json();
  assert.equal(declined.status, "error");
  assert.equal(browserActions.length, 0, "background WhatsApp work must remain behind explicit approval");
  const finishedWhatsAppHistory = await (await fetch(`${base}/api/history?conversationId=${encodeURIComponent(backgroundWhatsAppChat.id)}`, {
    headers: { Cookie: cookie },
    cache: "no-store",
  })).json();
  assert.deepEqual(finishedWhatsAppHistory.messages.map((message) => message.role), ["user", "assistant"]);
  const storedDecision = await (await fetch(`${base}/api/device/task/${backgroundWhatsAppTask.taskId}`, {
    headers: { Cookie: cookie },
  })).json();
  for (const receipt of [declined, storedDecision]) {
    assert.equal(receipt.assistantMessageId, finishedWhatsAppHistory.messages[1].id);
    assert.equal(receipt.assistantMessageAt, finishedWhatsAppHistory.messages[1].at);
  }
  assert.match(finishedWhatsAppHistory.messages[1].content, /did not send|declined/i);

  const voiceWhatsAppResponse = await fetch(`${base}/api/voice-command`, {
    method: "POST",
    headers: { "X-Sia-Password": "desktop-test-password", "Content-Type": "application/json" },
    body: JSON.stringify({
      text: "Send WhatsApp message Anuj hello.",
      reviewBeforeSend: true,
      sessionId: browserPair.sessionId,
      forceModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    }),
  });
  assert.equal(voiceWhatsAppResponse.status, 200);
  const voiceWhatsApp = await voiceWhatsAppResponse.json();
  assert.equal(voiceWhatsApp.awaitingConfirmation, true);
  assert.match(voiceWhatsApp.reply, /review the WhatsApp recipient and message/i);
  assert.equal(voiceWhatsApp.pendingConfirmation.action, "send_whatsapp_message");
  assert.deepEqual(voiceWhatsApp.pendingConfirmation.params, { to: "Anuj", message: "hello." });
  assert.equal(browserActions.length, 0, "voice must not send before approval");

  const voiceConfirmationPayload = {
    sessionId: browserPair.sessionId,
    taskId: voiceWhatsApp.taskId,
    confirmationId: voiceWhatsApp.pendingConfirmation.confirmationId,
    approved: true,
  };
  const unauthorizedVoiceConfirmation = await fetch(`${base}/api/voice-command/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(voiceConfirmationPayload),
  });
  assert.equal(unauthorizedVoiceConfirmation.status, 401);
  assert.equal(browserActions.length, 0, "an unauthenticated remote caller must not send the message");

  const wrongVoiceConfirmation = await fetch(`${base}/api/voice-command/confirm`, {
    method: "POST",
    headers: { "X-Sia-Password": "desktop-test-password", "Content-Type": "application/json" },
    body: JSON.stringify({ ...voiceConfirmationPayload, confirmationId: "wrong-confirmation-id" }),
  });
  assert.equal(wrongVoiceConfirmation.status, 400);
  assert.equal(browserActions.length, 0, "a mismatched approval id must not send the message");

  const voiceWhatsAppConfirmation = await fetch(`${base}/api/voice-command/confirm`, {
    method: "POST",
    headers: { "X-Sia-Password": "desktop-test-password", "Content-Type": "application/json" },
    body: JSON.stringify(voiceConfirmationPayload),
  });
  assert.equal(voiceWhatsAppConfirmation.status, 200);
  const voiceWhatsAppSent = await voiceWhatsAppConfirmation.json();
  assert.equal(voiceWhatsAppSent.status, "done");
  assert.match(voiceWhatsAppSent.finalAnswer, /Confirmed the WhatsApp message to Anuj was sent/);
  assert.equal(browserActions.length, 1);
  assert.deepEqual(browserActions[0].params, { to: "Anuj", message: "hello." });

  const voiceHistoryResponse = await fetch(`${base}/api/history`, { headers: { Cookie: cookie } });
  assert.equal(voiceHistoryResponse.status, 200);
  const voiceHistory = await voiceHistoryResponse.json();
  assert.ok(voiceHistory.messages.some((message) => message.role === "user" && message.content === "Send WhatsApp message Anuj hello."));
  assert.ok(voiceHistory.messages.some((message) => message.role === "assistant" && /Confirmed the WhatsApp message to Anuj was sent/.test(message.content)));

  const legacyWhatsAppResponse = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "Send WhatsApp message Anuj hello from live voice.",
      reviewBeforeSend: true,
      forceCategory: "device_control",
    }),
  });
  assert.equal(legacyWhatsAppResponse.status, 200);
  const legacyWhatsApp = await legacyWhatsAppResponse.json();
  assert.equal(legacyWhatsApp.awaitingConfirmation, true);
  assert.equal(legacyWhatsApp.pendingConfirmation.action, "send_whatsapp_message");
  assert.deepEqual(legacyWhatsApp.pendingConfirmation.params, {
    to: "Anuj",
    message: "hello from live voice.",
  });
  assert.match(legacyWhatsApp.answer, /review the WhatsApp recipient and message/i);
  assert.equal(browserActions.length, 1, "the live voice path must not send before approval");

  const legacyConfirmation = await fetch(`${base}/api/device/confirm`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      taskId: legacyWhatsApp.taskId,
      confirmationId: legacyWhatsApp.pendingConfirmation.confirmationId,
      approved: true,
    }),
  });
  assert.equal(legacyConfirmation.status, 200);
  const legacySentTask = await legacyConfirmation.json();
  assert.equal(legacySentTask.status, "done");
  assert.match(legacySentTask.finalAnswer, /Confirmed the WhatsApp message to Anuj was sent/);
  assert.equal(browserActions.length, 2);
  assert.deepEqual(browserActions[1].params, { to: "Anuj", message: "hello from live voice." });

  const whatsappResponse = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ reviewBeforeSend: true, message: "Send WhatsApp message Anuj Singh hello." }),
  });
  assert.equal(whatsappResponse.status, 200);
  const whatsappEvents = await whatsappResponse.text();
  assert.match(whatsappEvents, /event: routing\ndata: .*WhatsApp contact lookup/);
  assert.match(whatsappEvents, /event: token\ndata: .*Checking the contact in your existing WhatsApp tab/);
  const stepsBlock = whatsappEvents.split("\n\n").find((block) => block.startsWith("event: steps\n"));
  assert.ok(stepsBlock, "the chat should return an approval card payload");
  const approvalPayload = JSON.parse(stepsBlock.split("\n").find((line) => line.startsWith("data: ")).slice(6));
  assert.equal(approvalPayload.pendingConfirmation.action, "send_whatsapp_message");
  assert.deepEqual(approvalPayload.pendingConfirmation.params, { to: "Anuj Singh", message: "hello." });
  assert.equal(browserActions.length, 2, "the new message must wait for its own approval");

  const whatsappConfirmation = await fetch(`${base}/api/device/confirm`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      taskId: approvalPayload.taskId,
      confirmationId: approvalPayload.pendingConfirmation.confirmationId,
      approved: true,
    }),
  });
  assert.equal(whatsappConfirmation.status, 200);
  const sentTask = await whatsappConfirmation.json();
  assert.equal(sentTask.status, "done");
  assert.match(sentTask.finalAnswer, /Confirmed the WhatsApp message to Anuj Singh was sent/);
  assert.equal(browserActions.length, 3);
  assert.deepEqual(browserActions[2].params, { to: "Anuj Singh", message: "hello." });

  const headers = { Cookie: cookie, "Content-Type": "application/json" };
  const post = async (url, body) => fetch(base + url, { method: "POST", headers, body: JSON.stringify(body) });
  const chat = (await (await post("/api/conversations", {})).json()).conversation;
  const request = await (await post("/api/chat", {
    conversationId: chat.id, reviewBeforeSend: true, message: "Send WhatsApp message Anuj test only.",
  })).json();
  const history = async id => (await fetch(base + "/api/history?conversationId=" + id, { headers })).json();
  const restored = (await history(chat.id)).pendingApprovals;
  assert.equal(restored.length, 1);
  assert.equal(restored[0].taskId, request.taskId);
  assert.deepEqual(restored[0].pendingConfirmation, request.pendingConfirmation);
  assert.deepEqual((await history("default")).pendingApprovals, []);
  const decision = { taskId: request.taskId, confirmationId: request.pendingConfirmation.confirmationId, approved: true };
  assert.equal((await post("/api/device/confirm", { ...decision, conversationId: "default" })).status, 400);
  assert.equal((await post("/api/device/confirm", decision)).status, 400);
  const deletion = await fetch(base + "/api/conversations/" + chat.id, {
    method: "DELETE", headers, body: JSON.stringify({ confirm: true }),
  });
  assert.equal(deletion.status, 200);
  assert.equal((await post("/api/device/confirm", decision)).status, 400);
  assert.equal(browserActions.length, 3, "a stale approval must never send a message");
  const editChat = (await (await post("/api/conversations", {})).json()).conversation;
  const editable = await (await post("/api/chat", {
    conversationId: editChat.id, reviewBeforeSend: true, message: "Send WhatsApp message Anuj original.",
  })).json();
  const edit = await post("/api/conversations/" + editChat.id + "/edit", {
    messageId: editable.userMessageId, content: "Show system information",
  });
  assert.equal(edit.status, 200);
  assert.deepEqual((await history(editChat.id)).pendingApprovals, []);
  const oldDecision = await post("/api/device/confirm", {
    taskId: editable.taskId, confirmationId: editable.pendingConfirmation.confirmationId,
    approved: true, conversationId: editChat.id,
  });
  assert.equal(oldDecision.status, 400);
  assert.equal(browserActions.length, 3, "editing the original instruction revokes its pending approval");

  const foreground = (await (await post("/api/conversations", {})).json()).conversation;
  const instruction = "Send WhatsApp message Anuj: Foreground test.";
  const pending = await (await post("/api/device/command", { instruction, reviewBeforeSend: true, conversationId: foreground.id })).json();
  assert.equal(pending.status, "awaiting_confirmation");
  assert.equal(pending.conversationId, foreground.id);
  const beforeDecision = await history(foreground.id);
  assert.equal(beforeDecision.pendingApprovals[0].taskId, pending.taskId);
  assert.deepEqual(beforeDecision.messages.map(m => m.content), [instruction]);
  const decline = { taskId: pending.taskId, confirmationId: pending.pendingConfirmation.confirmationId, approved: false };
  assert.equal((await post("/api/device/confirm", { ...decline, conversationId: editChat.id })).status, 400);
  assert.equal((await post("/api/device/confirm", { ...decline, conversationId: foreground.id })).status, 200);
  const afterDecision = await history(foreground.id);
  assert.equal(afterDecision.pendingApprovals.length, 0);
  const readReview = (taskId, id) => fetch(base + "/api/device/task/" + taskId + "?review=1&conversationId=" + id, { headers });
  await t.test("the decision result is private to its chat and recovering it is read-only", async () => {
    assert.equal((await readReview(pending.taskId, editChat.id)).status, 404);
    const response = await readReview(pending.taskId, foreground.id);
    assert.equal(response.status, 200);
    const reviewed = await response.json();
    assert.equal(reviewed.status, "error");
    assert.equal(reviewed.finalAnswer, afterDecision.messages.at(-1).content);
    assert.equal(reviewed.pendingConfirmation, null);
    assert.equal((await history(foreground.id)).messages.length, 2);
  });
  assert.deepEqual(afterDecision.messages.map(m => m.role), ["user", "assistant"]);
  assert.match(afterDecision.messages[1].content, /did not send/);
  assert.equal(browserActions.length, 3);

  await t.test("fresh WhatsApp commands send directly across chat, voice and Device Control without a second click", async () => {
    const { randomUUID } = require("node:crypto");
    const count = browserActions.length;
    const id = randomUUID();
    const live = await (await post("/api/chat", {
      message: "Sia, send WhatsApp message Anuj Hi Anuj, live test.", whatsAppSendId: id,
    })).json();
    assert.equal(live.awaitingConfirmation, false);
    assert.match(live.answer, /Confirmed.*sent/);
    assert.equal(live.routing.model, "direct-whatsapp");
    assert.deepEqual(browserActions.at(-1).params, { to: "Anuj", message: "Hi Anuj, live test." });
    const duplicate = await post("/api/device/command", { instruction: "Send WhatsApp message Anuj: Different.", whatsAppSendId: id });
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).code, "DUPLICATE_SEND");
    assert.equal(browserActions.length, count + 1);
    const voice = await (await fetch(base + "/api/voice-command", {
      method: "POST", headers: { "X-Sia-Password": "desktop-test-password", "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Send WhatsApp message Anuj hello from the voice endpoint.", sessionId: browserPair.sessionId }),
    })).json();
    assert.equal(voice.awaitingConfirmation, false);
    assert.match(voice.answer, /Confirmed.*sent/);
    const regular = { message: "Send WhatsApp message Anuj Singh hello without a colon." };
    const output = await (await post("/api/chat/stream", regular)).text();
    assert.match(output, /Confirmed the WhatsApp message to Anuj Singh was sent/);
    assert.doesNotMatch(output, /approval required|confirmation_needed|approve to send/i);
    assert.match(await (await post("/api/chat/stream", regular)).text(), /DUPLICATE_SEND/);
    const direct = await (await post("/api/device/command", { instruction: "Open WhatsApp and send a message to Anuj. Hello again." })).json();
    assert.equal(direct.status, "done");
    assert.deepEqual(browserActions.at(-1).params, { to: "Anuj", message: "Hello again." });
    const deviceChat = (await (await post("/api/conversations", {})).json()).conversation;
    const job = await (await post("/api/device/command", {
      instruction: "Please send Anuj a WhatsApp message saying back in five.",
      background: true, conversationId: deviceChat.id, whatsAppSendId: randomUUID(),
    })).json();
    let progress = job;
    const deadline = Date.now() + 5000;
    while (progress.status === "running" && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 30));
      progress = await (await fetch(base + "/api/device/task/" + job.taskId, { headers })).json();
    }
    assert.equal(progress.status, "done", progress.finalAnswer);
    assert.deepEqual(browserActions.at(-1).params, { to: "Anuj", message: "back in five." });
    assert.equal((await history(deviceChat.id)).pendingApprovals.length, 0);
    const mismatch = await (await post("/api/chat", { message: "Send WhatsApp message to Other Person: test." })).json();
    assert.match(mismatch.answer, /did not match|could not match/i);
    assert.equal(mismatch.awaitingConfirmation, false);
    assert.equal(browserActions.length, count + 5);
  });

  const connectedBrowserStatus = await fetch(`${base}/api/browser-companion/status`, { headers: { Cookie: cookie } });
  assert.deepEqual(await connectedBrowserStatus.json(), { ok: true, connected: true });
  await new Promise((resolve) => {
    browserWs.once("close", resolve);
    browserWs.close();
  });
  const disconnectedAgainStatus = await fetch(`${base}/api/browser-companion/status`, { headers: { Cookie: cookie } });
  assert.deepEqual(await disconnectedAgainStatus.json(), { ok: true, connected: false });

  const pairingResponse = await fetch(`${base}/api/desktop-companion/pair`, {
    method: "POST",
    headers: { Cookie: cookie },
  });
  assert.equal(pairingResponse.status, 200);
  const pairing = await pairingResponse.json();
  assert.match(pairing.command, /^node scripts\/runDesktopCompanion\.js /);
  const commandParts = pairing.command.split(" ");
  const ownerId = commandParts[commandParts.length - 1];
  assert.ok(ownerId, "pairing should bind the companion to the authenticated owner");

  const socketUrl = new URL("/ws/desktop", base.replace(/^http/, "ws"));
  socketUrl.searchParams.set("sessionId", pairing.sessionId);
  socketUrl.searchParams.set("pairToken", pairing.pairToken);
  socketUrl.searchParams.set("ownerId", ownerId);
  const ws = new WebSocket(socketUrl, { headers: { "X-SIA-Device-Name": "Test-Laptop" } });
  t.after(() => { if (ws.readyState === WebSocket.OPEN) ws.close(); });
  // The server sends the reconnect credential immediately after upgrade. Set
  // up the message listener before awaiting `open`, or that first frame can
  // race ahead of the listener on fast machines.
  const credentialPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("pair credential was not delivered")), 3000);
    ws.once("message", (raw) => {
      const message = JSON.parse(raw.toString());
      clearTimeout(timeout);
      assert.equal(message.type, "desktop_companion_credential");
      resolve(message.credential);
    });
  });
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  const credential = await credentialPromise;
  const legacy = await prepare();
  assert.equal(legacy.status, 200);
  const originalConnection = (await legacy.json()).connectionId;
  assert.ok(originalConnection, "older paired PCs work without a new preparation command");

  await t.test("PC dictation relays only PCM and returns review flags without issuing an action", async () => {
    const frames = [];
    let result;
    const reply = raw => {
      const command = JSON.parse(raw);
      if (!command.id) return;
      frames.push(command);
      ws.send(JSON.stringify({ id: command.id, ok: true, result }));
    };
    ws.on("message", reply);
    try {
      for (const [confidence, review, needsReview] of [[0.8,false,false],[0.3,false,true],[0.9,true,true]]) {
        result = { text: "Open calendar", confidence, review };
        const response = await dictate([1, 0, 2, 0]);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { text: result.text, provider: "windows", needsReview });
      }
      result = { text: "Missing evidence" };
      assert.equal((await dictate([1, 0, 2, 0])).status, 502);
      result = { text: " ", confidence: 1, review: false };
      assert.equal((await dictate([1, 0, 2, 0])).status, 422);
      result = { unavailable: true };
      assert.equal((await dictate([1, 0, 2, 0])).status, 503);
      assert.equal(frames.length, 6);
      for (const frame of frames) {
        assert.equal(frame.action, "transcribe_pcm");
        assert.deepEqual(frame.params, { pcm: Buffer.from([1, 0, 2, 0]).toString("base64") });
      }
    } finally { ws.off("message", reply); }
  });

  await t.test("dictation distinguishes a busy PC, a timeout and a failed recognition without leaking errors or replaying", async () => {
    const frames = [];
    let failure;
    const reply = raw => {
      const command = JSON.parse(raw);
      if (!command.id) return;
      frames.push(command.action);
      ws.send(JSON.stringify({ id: command.id, ok: false, error: failure }));
    };
    ws.on("message", reply);
    try {
      for (const [message, status, code] of [
        ["PC dictation is busy.", 409, "PC_DICTATION_BUSY"],
        ["Windows dictation is still starting.", 503, "PC_DICTATION_STARTING"],
        ["Windows could not transcribe that recording in time.", 504, "PC_DICTATION_TIMEOUT"],
        ["Local desktop companion timed out.", 504, "PC_DICTATION_TIMEOUT"],
        ["Windows could not transcribe that recording.", 502, "PC_DICTATION_FAILED"],
        ["private companion diagnostic", 502, "PC_DICTATION_FAILED"],
      ]) {
        failure = message;
        const response = await dictate([1, 0]);
        assert.equal(response.status, status);
        const data = await response.json();
        assert.equal(data.code, code);
        assert.doesNotMatch(JSON.stringify(data), /private companion diagnostic/);
        assert.match(data.error, /no cloud transcription/i);
      }
      assert.deepEqual(frames, Array(6).fill("transcribe_pcm"));
    } finally { ws.off("message", reply); }
  });

  // Delay a simulated PC result until the original HTTP connection is gone.
  // The next tab must be able to observe and recover it without a second launch.
  for (const mode of ["stream", "background"]) {
    await t.test(`reopening a chat while a ${mode} action is running preserves its result`, async () => {
      const { conversation: { id } } = await (await post("/api/conversations", {})).json();
      const sent = [];
      const listener = raw => {
        const command = JSON.parse(raw.toString());
        if (command.action === "open_app") sent.push(command);
      };
      ws.on("message", listener);
      try {
        const command = "Open Notepad";
        const response = mode === "stream"
          ? await post("/api/chat/stream", { conversationId: id, message: command })
          : await post("/api/device/command", { instruction: command, background: true, conversationId: id });
        assert.equal(response.status, 200);
        const deadline = Date.now() + 5000;
        while (!sent.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
        assert.equal(sent.length, 1);
        if (mode === "stream") await response.body.cancel();
        else assert.equal((await response.json()).status, "running");
        await new Promise(resolve => setTimeout(resolve, 70));
        const pendingHistory = await history(id);
        const activity = async conversationId => (await fetch(base + "/api/history?activity=1&conversationId=" + conversationId, { headers })).json();
        assert.deepEqual(await activity(id), { inProgress: true });
        assert.deepEqual(await activity("default"), { inProgress: false });
        const duplicate = await post("/api/chat", { conversationId: id, message: command });
        assert.equal(duplicate.status, 409, "a second tab may not launch a duplicate while the first is running");
        assert.equal((await duplicate.json()).code, "CHAT_BUSY");
        const deletion = await fetch(base + "/api/conversations/" + id, {
          method: "DELETE", headers, body: JSON.stringify({ confirm: true }),
        });
        assert.equal(deletion.status, 409);
        if (mode === "background") {
          const edit = await post("/api/conversations/" + id + "/edit", {
            messageId: pendingHistory.messages[0].id, content: "Open a different app",
          });
          assert.equal(edit.status, 409);
        }
        ws.send(JSON.stringify({ id: sent[0].id, ok: true, result: { opened: "Notepad", verifiedWindow: true } }));
        const until = Date.now() + 3500;
        let final = await history(id);
        while ((final.inProgress || final.messages.length < 2) && Date.now() < until) {
          await new Promise(resolve => setTimeout(resolve, 30));
          final = await history(id);
        }
        assert.deepEqual(final.messages.map(m => m.role), ["user", "assistant"]);
        assert.equal(final.messages[0].content, command);
        assert.match(final.messages[1].content, /opened notepad/i);
        assert.equal(pendingHistory.inProgress, true, "the task should still be visible to a reloaded tab");
        assert.equal(final.inProgress, false);
        assert.deepEqual(await activity(id), { inProgress: false });
        assert.equal((await fetch(base + "/api/conversations/" + id, {
          method: "DELETE", headers, body: JSON.stringify({ confirm: true }),
        })).status, 200, "the lock must be released after the task settles");
        assert.equal(sent.length, 1);
      } finally {
        ws.off("message", listener);
      }
    });
  }

  // Device Control starts PC work as a pollable task instead of holding the
  // initial HTTP request open until the companion finishes the action.
  let backgroundActionCount = 0;
  const backgroundActionPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("background calculator action did not reach the paired companion")), 3000);
    const onMessage = (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.action !== "open_app" || message.params?.app !== "calculator") return;
      backgroundActionCount += 1;
      ws.off("message", onMessage);
      clearTimeout(timeout);
      resolve(message);
    };
    ws.on("message", onMessage);
  });
  const backgroundResponsePromise = fetch(`${base}/api/device/command`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ instruction: "open calculator", background: true }),
  });
  const backgroundAction = await backgroundActionPromise;
  const earlyResponse = await Promise.race([
    backgroundResponsePromise,
    new Promise((resolve) => setTimeout(() => resolve(null), 500)),
  ]);
  assert.ok(earlyResponse, "Device Control should return a task id without waiting for the PC action result");
  assert.equal(earlyResponse.status, 200);
  const backgroundTask = await earlyResponse.json();
  assert.equal(backgroundTask.status, "running");
  ws.send(JSON.stringify({
    id: backgroundAction.id,
    ok: true,
    result: { opened: "Calculator", verifiedWindow: true },
  }));
  let backgroundResult = null;
  const backgroundDeadline = Date.now() + 3000;
  while (Date.now() < backgroundDeadline) {
    const statusResponse = await fetch(`${base}/api/device/task/${encodeURIComponent(backgroundTask.taskId)}`, {
      headers: { Cookie: cookie },
      cache: "no-store",
    });
    assert.equal(statusResponse.status, 200);
    backgroundResult = await statusResponse.json();
    if (backgroundResult.status !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(backgroundResult?.status, "done");
  assert.match(backgroundResult.finalAnswer, /opened calculator/i);
  assert.equal(backgroundActionCount, 1, "the task poll must not resend the PC action");

  let compoundActionIndex = 0;
  const compoundActions = [];
  let resolveFirstCompoundAction;
  let resolveSecondCompoundAction;
  const firstCompoundAction = new Promise((resolve) => { resolveFirstCompoundAction = resolve; });
  const secondCompoundAction = new Promise((resolve) => { resolveSecondCompoundAction = resolve; });
  const compoundConversationResponse = await fetch(`${base}/api/conversations`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: "{}",
  });
  const compoundConversation = (await compoundConversationResponse.json()).conversation;
  assert.ok(compoundConversation?.id);
  const onCompoundMessage = (raw) => {
    const message = JSON.parse(raw.toString());
    const expectedApps = ["calculator", "notepad"];
    if (message.action !== "open_app" || message.params?.app !== expectedApps[compoundActionIndex]) return;
    compoundActionIndex += 1;
    compoundActions.push(message);
    if (compoundActionIndex === 1) resolveFirstCompoundAction(message);
    if (compoundActionIndex === 2) {
      ws.off("message", onCompoundMessage);
      resolveSecondCompoundAction(message);
    }
  };
  ws.on("message", onCompoundMessage);
  const compoundResponsePromise = fetch(`${base}/api/device/command`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ instruction: "open calculator and then open notepad", background: true, conversationId: compoundConversation.id }),
  });
  const earlyCompoundResponse = await Promise.race([
    compoundResponsePromise,
    new Promise((resolve) => setTimeout(() => resolve(null), 500)),
  ]);
  assert.ok(earlyCompoundResponse, "compound Device Control requests should return a pollable task before their steps finish");
  assert.equal(earlyCompoundResponse.status, 200);
  const compoundTask = await earlyCompoundResponse.json();
  assert.equal(compoundTask.status, "running");
  const firstAction = await Promise.race([
    firstCompoundAction,
    new Promise((_, reject) => setTimeout(() => reject(new Error("first compound action did not reach the paired companion")), 3000)),
  ]);
  ws.send(JSON.stringify({ id: firstAction.id, ok: true, result: { opened: "Calculator", verifiedWindow: true } }));
  const secondAction = await Promise.race([
    secondCompoundAction,
    new Promise((_, reject) => setTimeout(() => reject(new Error("second compound action did not reach the paired companion")), 3000)),
  ]);
  ws.send(JSON.stringify({ id: secondAction.id, ok: true, result: { opened: "Notepad", verifiedWindow: true } }));
  let compoundResult = null;
  const compoundDeadline = Date.now() + 3000;
  while (Date.now() < compoundDeadline) {
    const statusResponse = await fetch(`${base}/api/device/task/${encodeURIComponent(compoundTask.taskId)}`, {
      headers: { Cookie: cookie },
      cache: "no-store",
    });
    assert.equal(statusResponse.status, 200);
    compoundResult = await statusResponse.json();
    if (compoundResult.status !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(compoundResult?.status, "done");
  assert.match(compoundResult.finalAnswer, /Completed 2 of 2 steps/i);
  assert.equal(compoundActions.length, 2, "compound task polling must not repeat completed steps");
  assert.equal(compoundResult.conversationId, compoundConversation.id);
  let compoundHistory = null;
  const historyDeadline = Date.now() + 3000;
  while (Date.now() < historyDeadline) {
    const historyResponse = await fetch(`${base}/api/history?conversationId=${encodeURIComponent(compoundConversation.id)}`, {
      headers: { Cookie: cookie },
      cache: "no-store",
    });
    assert.equal(historyResponse.status, 200);
    compoundHistory = await historyResponse.json();
    if (compoundHistory.messages.some((message) => message.role === "assistant" && /Completed 2 of 2 steps/i.test(message.content))) break;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.deepEqual(compoundHistory.messages.map((message) => message.role), ["user", "assistant"]);
  assert.equal(compoundHistory.messages[0].content, "open calculator and then open notepad");
  assert.match(compoundHistory.messages[1].content, /Completed 2 of 2 steps/i);

  // A paired desktop with Ollama can answer hosted inference requests too.
  // Keep this integration test independent of external AI providers while
  // still exercising the new server-to-companion inference path.
  let localInferenceRequests = 0;
  let lastLocalMessages = null;
  ws.on("message", (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.action !== "local_model_infer") return;
    localInferenceRequests += 1;
    lastLocalMessages = message.params?.messages || null;
    const instruction = [...(message.params?.messages || [])]
      .reverse()
      .find((item) => item.role === "user")?.content || "";
    if (typeof instruction === "string" && instruction.includes("SIA_XLSX_LOCAL_FALLBACK_TEST")) {
      ws.send(JSON.stringify({ id: message.id, ok: true, result: { content: "XLSX_LOCAL_OK", model: "ollama/test-model" } }));
      return;
    }
    if (instruction === "Give me a short greeting about the sunrise.") {
      ws.send(JSON.stringify({ id: message.id, ok: true, result: { content: "Good morning, sunshine.", model: "ollama/test-model" } }));
      return;
    }
    const toolResult = (message.params?.messages || []).find((item) => item.role === "tool");
    if (toolResult) {
      const answer = /screenshot/i.test(instruction) ? "Captured screenshot." : "Opened Calculator.";
      ws.send(JSON.stringify({ id: message.id, ok: true, result: { content: answer, tool_calls: [], model: "ollama/test-model" } }));
      return;
    }
    const screenshot = /screenshot/i.test(instruction);
    const closeWindow = /close current window/i.test(instruction);
    const action = screenshot ? "take_screenshot" : closeWindow ? "window_control" : "open_app";
    const args = screenshot ? {} : closeWindow ? { action: "close" } : { app: "Calculator" };
    ws.send(JSON.stringify({
      id: message.id,
      ok: true,
      result: {
        content: "",
        tool_calls: [{ id: `local-${Date.now()}`, type: "function", function: { name: action, arguments: JSON.stringify(args) } }],
        model: "ollama/test-model",
      },
    }));
  });

  await t.test("uploaded Excel data reaches the paired local model after the provider is unavailable", async () => {
    const [{ createWorkbook, addWorksheet }, { setCell }, { workbookToBytes }] = await Promise.all([
      import("@office-kit/xlsx/workbook"),
      import("@office-kit/xlsx/worksheet"),
      import("@office-kit/xlsx/io"),
    ]);
    const workbook = createWorkbook();
    const sales = addWorksheet(workbook, "Sales");
    setCell(sales, 1, 1, "Product");
    setCell(sales, 1, 2, "Quantity");
    setCell(sales, 1, 3, "Unit Price");
    setCell(sales, 2, 1, "Widget");
    setCell(sales, 2, 2, 2);
    setCell(sales, 2, 3, 125);
    const bytes = await workbookToBytes(workbook, { mtime: new Date("2020-01-01T00:00:00Z") });
    const dataUrl = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${Buffer.from(bytes).toString("base64")}`;
    const processed = await post("/api/files/process", {
      name: "sales.xlsx",
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      dataUrl,
    });
    assert.equal(processed.status, 200);
    const { file } = await processed.json();
    assert.equal(file.kind, "tabular");

    const { conversation } = await (await post("/api/conversations", {})).json();
    const before = localInferenceRequests;
    const response = await post("/api/chat/stream", {
      message: "SIA_XLSX_LOCAL_FALLBACK_TEST: Analyze this workbook.",
      files: [file],
      conversationId: conversation.id,
    });
    assert.equal(response.status, 200);
    const events = (await response.text()).split("\n\n").filter(Boolean).map(block => {
      const [event, data] = block.split("\ndata: ");
      return { event, data: JSON.parse(data) };
    });
    const done = events.find(event => event.event === "event: done")?.data;
    assert.equal(done?.ok, true);
    assert.equal(done.answer, "XLSX_LOCAL_OK");
    assert.equal(localInferenceRequests, before + 1);
    const attachedMessage = lastLocalMessages?.find(message => message.role === "user")?.content;
    assert.equal(typeof attachedMessage, "string");
    assert.match(attachedMessage, /Sheet: Sales/);
    assert.match(attachedMessage, /Widget\t2\t125/);
    assert.match((await history(conversation.id)).messages.at(-1).content, /XLSX_LOCAL_OK/);

    const dashboardResponse = await post("/api/chat/stream", {
      message: "make the dashboard of analysis",
      files: [file],
      conversationId: conversation.id,
    });
    const dashboardEvents = (await dashboardResponse.text()).split("\n\n").filter(Boolean).map(block => {
      const [event, data] = block.split("\ndata: ");
      return { event, data: JSON.parse(data) };
    });
    const dashboardDone = dashboardEvents.find(event => event.event === "event: done")?.data;
    assert.equal(dashboardDone?.ok, true);
    assert.match(dashboardDone.answer, /Gross sales \| 250/);
    assert.match(dashboardDone.answer, /Net sales \| 250/);
    assert.equal(dashboardEvents.find(event => event.event === "event: routing")?.data.classifiedBy, "deterministic_spreadsheet_dashboard");
    assert.equal(localInferenceRequests, before + 1, "a deterministic dashboard must not call the local model");
    assert.match((await history(conversation.id)).messages.at(-1).content, /Net sales \| 250/);
  });

  await t.test("the streamed tokens read aloud contain exactly one copy of the answer", async () => {
    const { conversation } = await (await post("/api/conversations", {})).json();
    const response = await post("/api/chat/stream", {
      message: "Give me a short greeting about the sunrise.", conversationId: conversation.id,
    });
    const events = (await response.text()).split("\n\n").filter(Boolean).map(block => {
      const [event, data] = block.split("\ndata: ");
      return { event, data: JSON.parse(data) };
    });
    const tokens = events.filter(item => item.event === "event: token").map(item => item.data.content).join("");
    assert.equal(events.find(item => item.event === "event: done")?.data.answer, "Good morning, sunshine.");
    assert.equal(tokens, "Good morning, sunshine.");
    assert.equal((await history(conversation.id)).messages.at(-1).content, tokens);
  });

  // A compound plan must keep its parent task id while it pauses for an
  // approval, and declining a step must stop every later step.
  const approvalConversationResponse = await fetch(`${base}/api/conversations`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: "{}",
  });
  const approvalConversation = (await approvalConversationResponse.json()).conversation;
  let approvedPlanLaunch = null;
  const onApprovalPlanLaunch = (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.action !== "open_app" || message.params?.app !== "calculator") return;
    ws.off("message", onApprovalPlanLaunch);
    approvedPlanLaunch = message;
  };
  ws.on("message", onApprovalPlanLaunch);
  const approvalPlanResponse = await fetch(`${base}/api/device/command`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      instruction: "open calculator and then close current window and then open notepad",
      background: true,
      conversationId: approvalConversation.id,
    }),
  });
  assert.equal(approvalPlanResponse.status, 200);
  const approvalPlan = await approvalPlanResponse.json();
  assert.equal(approvalPlan.status, "running");
  const launchDeadline = Date.now() + 3000;
  while (!approvedPlanLaunch && Date.now() < launchDeadline) await new Promise((resolve) => setTimeout(resolve, 15));
  assert.ok(approvedPlanLaunch, "first action should reach the paired companion");
  ws.send(JSON.stringify({ id: approvedPlanLaunch.id, ok: true, result: { opened: "Calculator", verifiedWindow: true } }));

  let approvalSnapshot = null;
  const approvalDeadline = Date.now() + 5000;
  while (Date.now() < approvalDeadline) {
    const statusResponse = await fetch(`${base}/api/device/task/${encodeURIComponent(approvalPlan.taskId)}`, {
      headers: { Cookie: cookie },
      cache: "no-store",
    });
    approvalSnapshot = await statusResponse.json();
    if (approvalSnapshot.status === "awaiting_confirmation") break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(approvalSnapshot?.status, "awaiting_confirmation");
  assert.equal(approvalSnapshot.pendingConfirmation?.action, "window_control");
  const restoredPlanApprovals = (await fetch(`${base}/api/history?conversationId=${encodeURIComponent(approvalConversation.id)}`, {
    headers: { Cookie: cookie },
    cache: "no-store",
  }).then((response) => response.json())).pendingApprovals;
  assert.equal(restoredPlanApprovals.length, 1, "a compound task should restore one approval card, not both parent and child tasks");
  assert.equal(restoredPlanApprovals[0].taskId, approvalPlan.taskId);

  const declineResponse = await fetch(`${base}/api/device/confirm`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      taskId: approvalPlan.taskId,
      confirmationId: approvalSnapshot.pendingConfirmation.confirmationId,
      approved: false,
      conversationId: approvalConversation.id,
    }),
  });
  assert.equal(declineResponse.status, 200);
  const decliningSnapshot = await declineResponse.json();
  assert.equal(decliningSnapshot.taskId, approvalPlan.taskId);
  assert.equal(decliningSnapshot.status, "running");
  let declinedPlanResult = null;
  const declineDeadline = Date.now() + 3000;
  while (Date.now() < declineDeadline) {
    const statusResponse = await fetch(`${base}/api/device/task/${encodeURIComponent(approvalPlan.taskId)}`, {
      headers: { Cookie: cookie },
      cache: "no-store",
    });
    declinedPlanResult = await statusResponse.json();
    if (declinedPlanResult.status !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(declinedPlanResult?.status, "error");
  assert.match(declinedPlanResult.finalAnswer, /declined/i);
  assert.equal(declinedPlanResult.conversationId, approvalConversation.id);
  assert.equal(declinedPlanResult.log.some((entry) => entry.action === "open_app" && entry.params?.app === "notepad"), false,
    "the plan must not execute steps after a declined approval");

  await t.test("recovering a lost foreground decision returns the whole plan outcome, not one tool step", async () => {
    const { conversation } = await (await post("/api/conversations", {})).json();
    const question = await (await post("/api/chat", {
      conversationId: conversation.id, message: "close current window and then open notepad",
    })).json();
    assert.ok(question.pendingConfirmation, "the first step should require a decision");
    const decision = await (await post("/api/device/confirm", {
      taskId: question.taskId, confirmationId: question.pendingConfirmation.confirmationId,
      conversationId: conversation.id, approved: false,
    })).json();
    assert.equal(decision.status, "error");
    assert.equal(decision.dag.steps.length, 2);
    const recovered = await (await readReview(question.taskId, conversation.id)).json();
    assert.equal(recovered.finalAnswer, decision.finalAnswer);
    assert.equal(recovered.status, decision.status);
    assert.equal(recovered.dag.steps[1].status, "pending");
    assert.equal((await history(conversation.id)).messages.length, 2);
  });

  const status = await fetch(`${base}/api/desktop-companion/status`, { headers: { Cookie: cookie } });
  assert.ok(pairing.pairingId && pairing.pairingId !== pairing.pairToken);
  assert.deepEqual(await status.json(), { ok: true, connected: true, deviceName: "Test-Laptop", pairingId: pairing.pairingId });

  const commands = [];
  const handleInfo = (raw) => {
    const { id, action } = JSON.parse(raw.toString());
    if (!["get_system_info", "list_running_apps"].includes(action)) return;
    commands.push(action);
    const result = action === "list_running_apps" ? { windows: [{ name: "Example app" }] }
      : { platform: "test-pc", architecture: "test", freeMemMB: 125, totalMemMB: 512, cpuCount: 2, uptimeSeconds: 300 };
    ws.send(JSON.stringify({ id, ok: true, result }));
  };
  ws.on("message", handleInfo);
  const priorInference = localInferenceRequests;
  for (const [path, key, instruction, detail, number] of [
    ["chat/stream", "message", "List running apps then tell me what 37 plus 5 equals", "Example app", "42"],
    ["chat", "message", "Show system info and then calculate 6 times 8", "test-pc", "48"],
    ["device/command", "instruction", "Show running apps, then calculate 42 minus 19", "Example app", "23"],
    ["voice-command", "text", "Check my system information and calculate 124 divided by 2", "test-pc", "62"],
  ]) {
    const response = await fetch(base + "/api/" + path, {
      method: "POST",
      headers: { Cookie: cookie, "X-Sia-Password": "desktop-test-password", "Content-Type": "application/json" },
      body: JSON.stringify({ [key]: instruction, sessionId: pairing.sessionId, forceCategory: "device_control" }),
    });
    assert.equal(response.status, 200);
    const payload = path === "chat/stream"
      ? JSON.parse((await response.text()).split("event: done\ndata: ")[1].split("\n")[0])
      : await response.json();
    const answer = payload.answer || payload.finalAnswer;
    assert.equal(payload.ok ?? (payload.status === "done"), true, path + " " + answer);
    assert.ok(answer.includes(detail) && answer.includes("2. " + number), path + " " + answer);
    if (path === "chat/stream" || path === "chat") {
      assert.ok(payload.userMessageId);
      assert.ok(Date.parse(payload.userMessageAt) <= Date.parse(payload.assistantMessageAt));
    }
  }
  assert.deepEqual(commands, ["list_running_apps", "get_system_info", "list_running_apps", "get_system_info"]);
  await t.test("a quick background action can finish in the original response with a single execution", async () => {
    const before = commands.length;
    const response = await fetch(base + "/api/device/command", {
      method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ instruction: "Show system info", background: true, waitForResult: true }),
    });
    const snapshot = await response.json();
    assert.equal(snapshot.status, "done");
    assert.match(snapshot.finalAnswer, /test-pc/);
    const stored = await (await fetch(base + "/api/device/task/" + snapshot.taskId, { headers: { Cookie: cookie } })).json();
    assert.equal(stored.finalAnswer, snapshot.finalAnswer);
    assert.deepEqual(commands.slice(before), ["get_system_info"]);
  });
  await t.test("a status read waits for the existing PC action and never starts it again", async () => {
    const before = commands.length;
    ws.off("message", handleInfo);
    const reply = raw => {
      if (JSON.parse(raw.toString()).action === "get_system_info") setTimeout(() => handleInfo(raw), 200);
    };
    ws.on("message", reply);
    try {
      const response = await fetch(base + "/api/device/command", {
        method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ instruction: "Show system info", background: true }),
      });
      const initial = await response.json();
      assert.equal(initial.status, "running");
      const status = await fetch(base + "/api/device/task/" + initial.taskId, {
        headers: { Cookie: cookie, "X-SIA-Wait-For-Update": "1" },
      });
      assert.equal(status.headers.get("X-SIA-Waited"), "1");
      const result = await status.json();
      assert.equal(result.taskId, initial.taskId);
      assert.equal(result.status, "done");
      assert.match(result.finalAnswer, /test-pc/);
      assert.deepEqual(commands.slice(before), ["get_system_info"]);
    } finally {
      ws.off("message", reply);
      ws.on("message", handleInfo);
    }
  });
  await t.test("a paired PC reply after 350 ms still completes in the first opted-in response", async () => {
    const before = commands.length;
    ws.off("message", handleInfo);
    const reply = raw => setTimeout(() => handleInfo(raw), 455);
    ws.on("message", reply);
    try {
      const response = await fetch(base + "/api/device/command", {
        method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ instruction: "Show system info", background: true, waitForResult: true }),
      });
      const result = await response.json();
      assert.equal(result.status, "done");
      assert.match(result.finalAnswer, /test-pc/);
      assert.deepEqual(commands.slice(before), ["get_system_info"]);
    } finally {
      ws.off("message", reply);
      ws.on("message", handleInfo);
    }
  });
  for (const [path, key, instruction] of [
    ["chat/stream", "message", "Which apps are running right now?"],
    ["chat", "message", "What apps are open on my laptop?"],
    ["device/command", "instruction", "Show me the active apps"],
    ["voice-command", "text", "Sia, what programs are currently running?"],
  ]) {
    const before = commands.length;
    const response = await fetch(base + "/api/" + path, {
      method: "POST",
      headers: { Cookie: cookie, "X-Sia-Password": "desktop-test-password", "Content-Type": "application/json" },
      body: JSON.stringify({ [key]: instruction, sessionId: pairing.sessionId }),
    });
    assert.equal(response.status, 200, path);
    const body = await response.text();
    assert.deepEqual(commands.slice(before), ["list_running_apps"], path);
    assert.match(body, /Example app/, path);
    assert.match(body, /older companion/, path);
  }
  ws.off("message", handleInfo);
  assert.equal(localInferenceRequests, priorInference);

  const localRequestsBeforeVoiceForcedDeviceCommand = localInferenceRequests;
  const voiceCalculatorCommandPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("forced-model voice calculator command did not reach the paired companion")), 3000);
    const onMessage = (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.action !== "open_app") return;
      ws.off("message", onMessage);
      clearTimeout(timeout);
      ws.send(JSON.stringify({ id: message.id, ok: true, result: { opened: message.params.app } }));
      resolve();
    };
    ws.on("message", onMessage);
  });
  const voiceCalculatorResponse = await fetch(`${base}/api/voice-command`, {
    method: "POST",
    headers: { "X-Sia-Password": "desktop-test-password", "Content-Type": "application/json" },
    body: JSON.stringify({
      text: "Sia, can you open the Calculator app on my computer?",
      sessionId: pairing.sessionId,
      forceModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    }),
  });
  await voiceCalculatorCommandPromise;
  assert.equal(voiceCalculatorResponse.status, 200);
  const voiceCalculator = await voiceCalculatorResponse.json();
  assert.equal(voiceCalculator.ok, true);
  assert.equal(voiceCalculator.routing.classifiedBy, "fast_dispatcher");
  assert.match(voiceCalculator.answer, /opened calculator/i);
  assert.equal(localInferenceRequests, localRequestsBeforeVoiceForcedDeviceCommand, "forced-model device commands must not be routed to model inference");

  const commandPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("screenshot command did not reach the companion")), 3000);
    const onMessage = (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.action !== "take_screenshot") return;
      ws.off("message", onMessage);
      clearTimeout(timeout);
      ws.send(JSON.stringify({ id: message.id, ok: true, result: { screenshot: "C:\\test\\capture.png" } }));
      resolve();
    };
    ws.on("message", onMessage);
  });
  const commandResponse = await fetch(`${base}/api/device/command`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ instruction: "take screenshot" }),
  });
  await commandPromise;
  assert.equal(commandResponse.status, 200);
  const task = await commandResponse.json();
  assert.equal(task.status, "done");
  assert.equal(task.log[0].action, "take_screenshot");
  assert.equal(task.log[0].result.ok, true);

  const chatCommandPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("chat screenshot command did not reach the companion")), 3000);
    const onMessage = (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.action !== "take_screenshot") return;
      ws.off("message", onMessage);
      clearTimeout(timeout);
      ws.send(JSON.stringify({ id: message.id, ok: true, result: { screenshot: "C:\\test\\chat-capture.png" } }));
      resolve();
    };
    ws.on("message", onMessage);
  });
  const chatResponse = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "take screenshot" }),
  });
  await chatCommandPromise;
  assert.equal(chatResponse.status, 200);
  const chatResult = await chatResponse.json();
  assert.match(chatResult.answer, /Captured screenshot/);
  assert.equal(chatResult.steps[0].result.ok, true);

  const calculatorCommandPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("calculator command did not reach the paired companion")), 3000);
    const onMessage = (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.action !== "open_app") return;
      ws.off("message", onMessage);
      clearTimeout(timeout);
      ws.send(JSON.stringify({ id: message.id, ok: true, result: { opened: "Calculator" } }));
      resolve();
    };
    ws.on("message", onMessage);
  });
  const calculatorResponse = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Please open calculater on my PC." }),
  });
  const calculatorEvents = await calculatorResponse.text();
  await calculatorCommandPromise;
  assert.match(calculatorEvents, /^event: device_wait\ndata: \{"target":"pc"\}\n\n/);
  assert.equal(calculatorEvents.match(/event: device_wait/g).length, 1);
  const calculatorDone = calculatorEvents.split("\n\n").find((block) => block.startsWith("event: done\n"));
  assert.ok(calculatorDone, "paired app launch should return a completed chat result");
  const calculatorResult = JSON.parse(calculatorDone.split("data: ")[1]);
  assert.equal(calculatorResult.ok, true);
  assert.match(calculatorResult.answer, /Opened Calculator/);

  const localRequestsBeforeForcedDeviceCommand = localInferenceRequests;
  const forcedDeviceCommandPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("explicit Device Control selection did not reach the paired companion")), 3000);
    ws.on("message", function onMessage(raw) {
      const message = JSON.parse(raw.toString());
      if (message.action !== "take_screenshot") return;
      ws.off("message", onMessage);
      clearTimeout(timeout);
      ws.send(JSON.stringify({ id: message.id, ok: true, result: { screenshot: "C:\\test\\forced-device-capture.png" } }));
      resolve();
    });
  });
  const forcedDeviceResponse = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "take screenshot", forceCategory: "device_control" }),
  });
  const forcedDeviceEvents = await forcedDeviceResponse.text();
  await forcedDeviceCommandPromise;
  const forcedDeviceDone = forcedDeviceEvents.split("\n\n").find((block) => block.startsWith("event: done\n"));
  assert.ok(forcedDeviceDone, "explicit Device Control selection should return a final result");
  const forcedDeviceResult = JSON.parse(forcedDeviceDone.split("data: ")[1]);
  assert.equal(forcedDeviceResult.ok, true);
  assert.match(forcedDeviceResult.answer, /Captured screenshot/);
  const forcedDeviceRouting = JSON.parse(forcedDeviceEvents.split("\n\n").find((block) => block.startsWith("event: routing\n")).split("data: ")[1]);
  assert.equal(forcedDeviceRouting.classifiedBy, "fast_dispatcher");
  assert.equal(localInferenceRequests, localRequestsBeforeForcedDeviceCommand, "supported direct actions should not wait on a local model response");

  const localRequestsBeforeForcedRestCommand = localInferenceRequests;
  const forcedRestCommandPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("legacy chat Device Control selection did not reach the paired companion")), 3000);
    ws.on("message", function onMessage(raw) {
      const message = JSON.parse(raw.toString());
      if (message.action !== "take_screenshot") return;
      ws.off("message", onMessage);
      clearTimeout(timeout);
      ws.send(JSON.stringify({ id: message.id, ok: true, result: { screenshot: "C:\\test\\forced-rest-capture.png" } }));
      resolve();
    });
  });
  const forcedRestResponse = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "take screenshot", forceCategory: "device_control" }),
  });
  await forcedRestCommandPromise;
  assert.equal(forcedRestResponse.status, 200);
  const forcedRestResult = await forcedRestResponse.json();
  assert.match(forcedRestResult.answer, /Captured screenshot/);
  assert.equal(forcedRestResult.routing.classifiedBy, "fast_dispatcher");
  assert.equal(localInferenceRequests, localRequestsBeforeForcedRestCommand, "the legacy chat route should also avoid unnecessary model inference");

  const localRequestsBeforeSelectedModelDeviceTask = localInferenceRequests;
  const selectedModelOpenPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("selected-model voice task did not reach the paired companion")), 10_000);
    ws.on("message", function onMessage(raw) {
      const message = JSON.parse(raw.toString());
      if (message.action !== "open_app") return;
      ws.off("message", onMessage);
      clearTimeout(timeout);
      ws.send(JSON.stringify({ id: message.id, ok: true, result: { opened: "Calculator" } }));
      resolve(message);
    });
  });
  const selectedModelVoiceResponse = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "Please open Calculator on my PC.",
      forceModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
    }),
  });
  const selectedModelVoiceResult = await selectedModelVoiceResponse.json();
  const selectedModelOpenAction = await selectedModelOpenPromise;
  assert.equal(selectedModelVoiceResponse.status, 200);
  assert.equal(selectedModelOpenAction.params.app.toLowerCase(), "calculator");
  assert.match(selectedModelVoiceResult.answer, /Opened Calculator/);
  assert.equal(selectedModelVoiceResult.routing.category, "device_control");
  assert.equal(localInferenceRequests, localRequestsBeforeSelectedModelDeviceTask, "a deterministic selected-model device request should not wait on model inference");

  // A command arriving between socket loss and automatic authentication
  // should reach the returning companion exactly once.
  const closed = require("node:events").once(ws, "close");
  ws.terminate();
  await closed;
  const gapStatus = await fetch(base + "/api/desktop-companion/status", { headers: { Cookie: cookie } });
  assert.equal((await gapStatus.json()).connected, false);
  const speechDuringGap = dictate([2, 0, 4, 0]);
  const duringGap = fetch(base + "/api/chat", {
    method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "open notepad" }),
  });
  await new Promise(resolve => setTimeout(resolve, 250));
  socketUrl.searchParams.delete("pairToken");
  const returning = new WebSocket(socketUrl, { headers: { Authorization: "Bearer " + credential, "X-SIA-Dictation-Prepare": "1" } });
  t.after(() => returning.terminate());
  const actions = [];
  const utterances = [];
  const preparations = [];
  let prepared = { ready: true };
  returning.on("message", raw => {
    const msg = JSON.parse(raw.toString());
    if (!msg.action) return;
    if (msg.action === "prepare_dictation") {
      preparations.push(msg.params);
      returning.send(JSON.stringify({ id: msg.id, ok: true, result: prepared }));
      return;
    }
    if (msg.action === "transcribe_pcm") {
      utterances.push(msg.params.pcm);
      const result = { text: "Check my schedule", confidence: 0.98, review: false };
      returning.send(JSON.stringify({ id: msg.id, ok: true, result }));
      return;
    }
    actions.push([msg.action, msg.params.app.toLowerCase()]);
    returning.send(JSON.stringify({ id: msg.id, ok: true, result: { opened: "Notepad" } }));
  });
  const recovered = await (await duringGap).json();
  const speech = await speechDuringGap;
  assert.equal(speech.status, 200);
  assert.deepEqual(await speech.json(), { text: "Check my schedule", needsReview: false, provider: "windows" });
  assert.deepEqual(utterances, [Buffer.from([2, 0, 4, 0]).toString("base64")]);
  assert.deepEqual(actions, [["open_app", "notepad"]]);
  assert.match(recovered.answer, /Opened Notepad/i);
  await t.test("speech readiness carries no audio and an old recording cannot cross a reconnection", async () => {
    const stale = await dictate([8,0], true, originalConnection);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, "PC_DICTATION_CHANGED");
    assert.equal(utterances.length, 1);
    const fresh = await prepare();
    assert.equal(fresh.status, 200);
    const { connectionId } = await fresh.json();
    assert.ok(connectionId && connectionId !== originalConnection);
    assert.equal((await dictate([6,0], true, connectionId)).status, 200);
    assert.equal(utterances.length, 2);
    for (prepared of [{ unavailable: true }, {}, { ready: "yes" }]) {
      assert.equal((await prepare()).status, 503);
    }
    assert.deepEqual(preparations, [{}, {}, {}, {}]);
    assert.equal(utterances.length, 2);
  });
});
