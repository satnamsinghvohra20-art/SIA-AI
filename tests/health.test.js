const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { makePdfDataUrl } = require("./fixtures/pdfFixture");

test("health probe is public while private APIs remain authenticated", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-health-test-"));
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server", "index.js"), "--local-accounts"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, OPENROUTER_API_KEY: "", ELEVENLABS_API_KEY: "", OLLAMA_HOST: "127.0.0.1", OLLAMA_PORT: "1", SIA_FREE_ONLY: "true", RUNWAYML_API_SECRET: "", SIA_MEDIA_PROVIDER: "runway", NEON_DATABASE_URL: "", DATABASE_URL: "", NODE_ENV: "production", SIA_PASSWORD: "test-only-password", SESSION_SECRET: "test-only-session-secret", SIA_DATA_DIR: dataDir, RAILWAY_VOLUME_MOUNT_PATH: dataDir, RAILWAY_SERVICE_ID: "health-test-service", RAILWAY_GIT_COMMIT_SHA: "test-commit-revision", HOST: "127.0.0.1", PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let startupOutput = "";
  const recordStartupOutput = (chunk) => { startupOutput = `${startupOutput}${chunk}`.slice(-6000); };
  child.stdout.on("data", recordStartupOutput);
  child.stderr.on("data", recordStartupOutput);
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => {
        const onExit = () => resolve();
        child.once("exit", onExit);
        // Re-check after installing the listener so a just-exited child
        // cannot leave teardown waiting forever for an event already emitted.
        if (child.exitCode !== null || child.signalCode !== null) {
          child.removeListener("exit", onExit);
          resolve();
          return;
        }
        child.kill();
      });
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  let port = null;
  let base = null;
  let health;
  const startupDeadline = Date.now() + 30_000;
  while (Date.now() < startupDeadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      assert.fail(`SIA exited during startup (${child.exitCode ?? child.signalCode}). Output: ${startupOutput}`);
    }
    const startupEvent = startupOutput.split(/\r?\n/).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).find((event) => event?.event === "server.lifecycle" && event.action === "startup");
    if (startupEvent?.port) {
      port = startupEvent.port;
      base = `http://127.0.0.1:${port}`;
      try { health = await fetch(`${base}/api/health`); break; }
      catch (_) { await new Promise((resolve) => setTimeout(resolve, 100)); }
    } else {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.ok(port && health, `SIA health route should become available. Output: ${startupOutput}`);
  assert.equal(health.status, 200);
  const healthData = await health.json();
  assert.deepEqual({
    ...healthData,
    processMemoryMB: undefined,
    serverCpuPercent: undefined,
    serverCpuSampleMs: undefined,
    serverCpuMeasuredAt: undefined,
    serverCpuProcessorCount: undefined,
    serverCpuScope: undefined,
  }, {
    status: "healthy",
    persistence: "configured",
    memoryDatabase: "disabled",
    revision: "test-commit-revision",
    processMemoryMB: undefined,
    serverCpuPercent: undefined,
    serverCpuSampleMs: undefined,
    serverCpuMeasuredAt: undefined,
    serverCpuProcessorCount: undefined,
    serverCpuScope: undefined,
  });
  assert.equal(typeof healthData.processMemoryMB, "number");
  assert.ok(healthData.processMemoryMB > 0);
  assert.equal(healthData.serverCpuScope, "node_process");
  assert.ok(healthData.serverCpuPercent === null || Number.isFinite(healthData.serverCpuPercent));
  assert.ok(healthData.serverCpuProcessorCount > 0);
  await new Promise((resolve) => setTimeout(resolve, 550));
  const sampleResponse = await fetch(`${base}/api/health`);
  const sampledHealth = await sampleResponse.json();
  assert.ok(Number.isFinite(sampledHealth.serverCpuPercent));
  assert.ok(sampledHealth.serverCpuSampleMs >= 500);
  assert.equal(typeof sampledHealth.serverCpuMeasuredAt, "string");
  const page = await fetch(base);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /id="member-form"/);
  assert.doesNotMatch(html, /id="media-studio-btn"|id="message-input"|app\.js\?/);
  assert.match(page.headers.get("cache-control"), /no-store/);
  for (const path of ["/api/models", "/api/tts/config"]) {
    assert.equal((await fetch(base + path)).status, 401);
  }
  const serverNow = Number(sampleResponse.headers.get("x-sia-sampled-at"));
  const age = serverNow - Date.parse(sampledHealth.serverCpuMeasuredAt);
  assert.ok(age >= 0 && age < 30_000, "the server should date its own sample");
  assert.equal((await fetch(`${base}/api/history`)).status, 401);
  assert.equal((await fetch(`${base}/api/conversations`)).status, 401);
  assert.equal((await fetch(`${base}/api/device/actions`)).status, 401);
  assert.equal((await fetch(`${base}/api/media/config`)).status, 401, "provider configuration must stay private");
  assert.equal((await fetch(`${base}/api/models/health`)).status, 401, "model account and quota telemetry should be private");
  const unauthenticatedVoice = await fetch(`${base}/api/voice-command`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "open calculator" }),
  });
  assert.equal(unauthenticatedVoice.status, 401);
  const unauthenticatedTranscription = await fetch(`${base}/api/voice/transcribe`, {
    method: "POST",
    headers: { "Content-Type": "audio/webm" },
    body: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
  });
  assert.equal(unauthenticatedTranscription.status, 401);
  const largeAnonymousUpload = await fetch(`${base}/api/files/process`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "large.txt", type: "text/plain", textContent: "x".repeat(2 * 1024 * 1024) }),
  });
  assert.equal(largeAnonymousUpload.status, 401, "large protected request bodies should reach auth before the upload parser");
  const authStatus = await fetch(`${base}/api/auth-status`);
  assert.equal(authStatus.status, 200);
  assert.deepEqual(await authStatus.json(), { authRequired: true });

  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "test-only-password" }),
  });
  assert.equal(login.status, 200);
  const loginCookies = typeof login.headers.getSetCookie === "function"
    ? login.headers.getSetCookie()
    : String(login.headers.get("set-cookie") || "").split(/, (?=[^;,]+=)/);
  const cookie = loginCookies.map((item) => item.split(";")[0]).filter(Boolean).join("; ");
  assert.ok(cookie, "login should issue an auth cookie");
  await t.test("invalid memory fields cannot create entries that the memory panel cannot render", async () => {
    for (const body of [{ value: "   " }, { category: "contact", key: ["buyer"], value: "Call" },
        { category: "contact", key: "buyer", value: { hidden: "not a label" } }]) {
      const response = await fetch(base + "/api/memory/knowledge", {
        method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      assert.equal(response.status, 400);
    }
  });
  const workspace = await (await fetch(base, { headers: { Cookie: cookie } })).text();
  assert.match(workspace, /id="media-studio-btn"/);
  const appAsset = workspace.match(/src="(app\.js\?v=[\d.]+)"/);
  assert.ok(appAsset);
  assert.equal(health.headers.get("x-sia-client-version"), appAsset[1].split("?v=")[1]);
  const mediaScript = await fetch(base + "/" + appAsset[1]);
  assert.equal(mediaScript.status, 200);
  assert.match(await mediaScript.text(), /api\/media\/generate/);
  const modelHealthResponse = await fetch(`${base}/api/models/health`, { headers: { Cookie: cookie } });
  assert.equal(modelHealthResponse.status, 200);
  const modelHealth = await modelHealthResponse.json();
  assert.equal(modelHealth.freeOnly, true);
  assert.ok(["current", "outdated", "unknown"].includes(modelHealth.modelAvailability?.status));
  assert.ok(Array.isArray(modelHealth.modelAvailability?.missing));
  assert.equal(modelHealth.usage.period, "since_server_start");
  assert.equal(modelHealth.usage.reportedResponses, 0);
  assert.equal(modelHealth.usage.costReportedResponses, 0);
  assert.equal(modelHealth.usage.totalTokens, 0);
  assert.equal(modelHealth.usage.reportedCost, 0);
  const mediaConfig = await fetch(`${base}/api/media/config`, { headers: { Cookie: cookie } });
  assert.equal(mediaConfig.status, 200);
  assert.deepEqual(await mediaConfig.json(), {
    configured: false,
    provider: null,
    freeMode: false,
    capabilities: { imageGenerate: true, videoGenerate: true, edit: true },
  });
  const missingMediaProvider = await fetch(`${base}/api/media/generate`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "image", action: "generate", prompt: "A test image", ratio: "1024:1024" }),
  });
  assert.equal(missingMediaProvider.status, 503);
  assert.equal((await missingMediaProvider.json()).code, "MEDIA_PROVIDER_NOT_CONFIGURED");
  const emptyTranscription = await fetch(`${base}/api/voice/transcribe`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "audio/webm" },
  });
  assert.equal(emptyTranscription.status, 400, "authenticated empty recordings should fail before contacting a speech provider");
  for (const mime of ["audio/webm;codecs=opus", "audio/ogg", "audio/mp4", "audio/wav"]) {
    const recording = await fetch(`${base}/api/voice/transcribe`, {
      method: "POST", headers: { Cookie: cookie, "Content-Type": mime },
      body: Buffer.alloc(1024 * 1024 + 1, 0xa3),
    });
    // With both keys explicitly unset, a recording reaching the transcriber
    // returns its no-key error. The JSON parser would return HTML 400 or 413.
    assert.equal(recording.status, 503, mime);
    assert.match((await recording.json()).error, /no speech provider key/);
  }
  const initialSessions = await fetch(`${base}/api/conversations`, { headers: { Cookie: cookie } });
  assert.equal(initialSessions.status, 200);
  assert.deepEqual((await initialSessions.json()).conversations, []);
  const streamFailure = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Tell me a short story about a blue cat" }),
  });
  const streamFailureBody = await streamFailure.text();
  assert.equal(streamFailure.status, 200);
  assert.match(streamFailureBody, /SIA's AI provider is not configured/);
  assert.match(streamFailureBody, /AI_PROVIDER_NOT_CONFIGURED/);
  assert.doesNotMatch(streamFailureBody, /OPENROUTER_API_KEY|Missing OPENROUTER|provider quota details/);
  const unavailableChat = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Tell me a short story about a blue cat" }),
  });
  assert.equal(unavailableChat.status, 503);
  const unavailableChatBody = await unavailableChat.json();
  assert.equal(unavailableChatBody.code, "AI_PROVIDER_NOT_CONFIGURED");
  assert.match(unavailableChatBody.error, /provider is not configured/);
  assert.doesNotMatch(JSON.stringify(unavailableChatBody), /OPENROUTER_API_KEY|test-only-password/);
  const streamedError = JSON.parse(streamFailureBody.split("event: error\ndata: ")[1].split("\n")[0]);
  const failedTurns = await (await fetch(base + "/api/history", { headers: { Cookie: cookie } })).json();
  const saved = failedTurns.messages.slice(-4);
  assert.deepEqual(saved.map(m => m.id), [
    streamedError.userMessageId, streamedError.assistantMessageId,
    unavailableChatBody.userMessageId, unavailableChatBody.assistantMessageId,
  ]);
  assert.equal(new Set(saved.map(m => m.id)).size, 4);
  assert.ok(saved.every(m => m.failedReply && m.at));
  assert.deepEqual(saved.map(m => m.content), [
    "Tell me a short story about a blue cat", streamedError.error,
    "Tell me a short story about a blue cat", unavailableChatBody.error,
  ]);

  const tooLongMessage = "x".repeat(120001);
  for (const route of ["/api/chat", "/api/chat/stream", "/api/chat/consensus"]) {
    const oversized = await fetch(`${base}${route}`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ message: tooLongMessage }),
    });
    assert.equal(oversized.status, 413, `${route} should reject oversized requests before model work`);
  }
  const invalidType = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: { text: "not a string" } }),
  });
  assert.equal(invalidType.status, 400);
  const invalidImage = await fetch(`${base}/api/files/process`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "bad.png", type: "image/png" }),
  });
  assert.equal(invalidImage.status, 400);
  const processedPdf = await fetch(`${base}/api/files/process`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "notes.pdf", type: "application/pdf", dataUrl: makePdfDataUrl("SIA API PDF processing works") }),
  });
  assert.equal(processedPdf.status, 200);
  const pdfResult = await processedPdf.json();
  assert.match(pdfResult.file.rawText, /SIA API PDF processing works/);
  const processedTsv = await fetch(`${base}/api/files/process`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "metrics.tsv", type: "text/tab-separated-values", textContent: "Metric\tValue\nlatency\t42ms" }),
  });
  assert.equal(processedTsv.status, 200);
  const tsvResult = await processedTsv.json();
  assert.equal(tsvResult.file.kind, "tabular");
  assert.match(tsvResult.file.summary, /latency \| 42ms/);

  const largeAuthenticatedUpload = await fetch(`${base}/api/files/process`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "large.txt", type: "text/plain", textContent: "x".repeat(2 * 1024 * 1024) }),
  });
  assert.equal(largeAuthenticatedUpload.status, 200, "authenticated upload routes should retain their larger body limit");
  assert.equal((await largeAuthenticatedUpload.json()).file.rawText.length, 100000);

  const tabularChat = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "Analyze this dataset",
      files: [tsvResult.file],
    }),
  });
  assert.equal(tabularChat.status, 200);
  const tabularChatBody = await tabularChat.text();
  assert.match(tabularChatBody, /event: routing\ndata: .*"category":"data".*"classifiedBy":"tabular_attachment"/);
  const overriddenTabularChat = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Analyze this dataset", forceCategory: "coding", files: [tsvResult.file] }),
  });
  assert.equal(overriddenTabularChat.status, 200);
  assert.match(await overriddenTabularChat.text(), /event: routing\ndata: .*"category":"coding".*"classifiedBy":"category_override"/);
  const forgedImageInChat = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Describe this", files: [{ kind: "image", name: "bad.png", dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" }] }),
  });
  assert.equal(forgedImageInChat.status, 400);

  const afterErrors = await fetch(`${base}/api/conversations`, { headers: { Cookie: cookie } });
  assert.deepEqual((await afterErrors.json()).conversations.map(chat => chat.title), ["Tell me a short story about a blue cat"]);

  const createdResponse = await fetch(`${base}/api/conversations`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(createdResponse.status, 201);
  const { conversation } = await createdResponse.json();
  assert.match(conversation.id, /^[a-f0-9-]{36}$/i);
  const listed = await fetch(`${base}/api/conversations`, { headers: { Cookie: cookie } });
  assert.equal((await listed.json()).conversations[0].id, conversation.id);
  const renamedResponse = await fetch(`${base}/api/conversations/${conversation.id}`, {
    method: "PATCH",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "  Project   planning  " }),
  });
  assert.equal(renamedResponse.status, 200);
  assert.equal((await renamedResponse.json()).conversation.title, "Project planning");
  const secondConversationResponse = await fetch(`${base}/api/conversations`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(secondConversationResponse.status, 201);
  const { conversation: secondConversation } = await secondConversationResponse.json();
  const pinResponse = await fetch(`${base}/api/conversations/${conversation.id}/pin`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ pinned: true }),
  });
  assert.equal(pinResponse.status, 200);
  assert.equal((await pinResponse.json()).conversation.pinned, true);
  const pinnedListResponse = await fetch(`${base}/api/conversations`, { headers: { Cookie: cookie } });
  assert.equal((await pinnedListResponse.json()).conversations[0].id, conversation.id);
  const unpinResponse = await fetch(`${base}/api/conversations/${conversation.id}/pin`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ pinned: false }),
  });
  assert.equal(unpinResponse.status, 200);
  const invalidPin = await fetch(`${base}/api/conversations/${conversation.id}/pin`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ pinned: "true" }),
  });
  assert.equal(invalidPin.status, 400);
  const invalidRename = await fetch(`${base}/api/conversations/${conversation.id}`, {
    method: "PATCH",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ title: " " }),
  });
  assert.equal(invalidRename.status, 400);
  const overlongRename = await fetch(`${base}/api/conversations/${conversation.id}`, {
    method: "PATCH",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "x".repeat(81) }),
  });
  assert.equal(overlongRename.status, 400);
  const sessionId = cookie.match(/(?:^|;\s*)sia_session=([^;]+)/)?.[1];
  assert.ok(sessionId, "login should establish an isolated SIA session");
  const conversationScope = `${sessionId}_${conversation.id.replace(/-/g, "")}`;
  const transcriptDir = path.join(dataDir, "sessions", conversationScope);
  await fs.mkdir(transcriptDir, { recursive: true });
  await fs.writeFile(path.join(transcriptDir, "chat-history.jsonl"), JSON.stringify({
    id: "search-hit-1",
    role: "user",
    content: "Remember the cobalt orchid deployment plan",
    at: "2026-12-10T00:00:00.000Z",
  }) + "\n");
  const searchResponse = await fetch(`${base}/api/conversations/search?q=cobalt%20orchid`, { headers: { Cookie: cookie } });
  assert.equal(searchResponse.status, 200);
  const searchResult = await searchResponse.json();
  assert.ok(searchResult.results.length > 0, "search should return a matching transcript entry");
  assert.equal(searchResult.results[0].conversationId, conversation.id);
  assert.match(searchResult.results[0].snippet, /cobalt orchid/);
  const overlongSearch = await fetch(`${base}/api/conversations/search?q=${"x".repeat(201)}`, { headers: { Cookie: cookie } });
  assert.equal(overlongSearch.status, 400);
  const restored = await fetch(`${base}/api/history?conversationId=${encodeURIComponent(conversation.id)}`, { headers: { Cookie: cookie } });
  assert.equal(restored.status, 200);
  const restoredHistory = await restored.json();
  assert.equal(restoredHistory.messages.length, 1);
  assert.match(restoredHistory.messages[0].content, /cobalt orchid/);
  const unknownConversation = await fetch(`${base}/api/history?conversationId=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`, { headers: { Cookie: cookie } });
  assert.equal(unknownConversation.status, 404);

  const mediaChat = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Create cinematic lion images", conversationId: conversation.id }),
  });
  assert.equal(mediaChat.status, 200);
  const mediaChatBody = await mediaChat.text();
  assert.match(mediaChatBody, /event: routing[\s\S]*?"category":"media_generation"/);
  assert.match(mediaChatBody, /event: media_intent[\s\S]*?"kind":"image"/);
  assert.match(mediaChatBody, /RUNWAYML_API_SECRET/);
  assert.match(mediaChatBody, /SIA_MEDIA_PROVIDER=runway/);
  assert.match(mediaChatBody, /may charge credits/);

  const directMediaChat = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Make me lion pictures" }),
  });
  assert.equal(directMediaChat.status, 200);
  const directMediaResult = await directMediaChat.json();
  assert.equal(directMediaResult.mediaIntent.kind, "image");
  assert.equal(directMediaResult.mediaIntent.action, "generate");
  assert.equal(directMediaResult.routing.category, "media_generation");
  assert.match(directMediaResult.answer, /SIA Media Studio/);

  const consensusMediaChat = await fetch(`${base}/api/chat/consensus`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "GENERATE IMAGE OF LION" }),
  });
  assert.equal(consensusMediaChat.status, 200);
  const consensusMediaResult = await consensusMediaChat.json();
  assert.equal(consensusMediaResult.mediaIntent.kind, "image");
  assert.equal(consensusMediaResult.routing.category, "media_generation");

  await t.test("invalid voice scope or blank transcript fails before routing or saving", async () => {
    for (const body of [{ text: "Create lion videos", sessionId: "bad scope" }, { text: "   " }]) {
      const response = await fetch(base + "/api/voice-command", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Sia-Password": "test-only-password" },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400);
    }
  });

  const voiceMediaChat = await fetch(`${base}/api/voice-command`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Sia-Password": "test-only-password" },
    body: JSON.stringify({ text: "Create lion videos", sessionId: "media-voice-test" }),
  });
  assert.equal(voiceMediaChat.status, 200);
  const voiceMediaResult = await voiceMediaChat.json();
  assert.equal(voiceMediaResult.mediaIntent.kind, "video");
  assert.equal(voiceMediaResult.routing.category, "media_generation");
  const voiceUnavailable = await fetch(base + "/api/voice-command", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Sia-Password": "test-only-password" },
    body: JSON.stringify({ text: "Tell me a short story about a blue cat", sessionId: "voice-provider-test" }),
  });
  assert.equal(voiceUnavailable.status, 503);
  assert.equal((await voiceUnavailable.json()).code, "AI_PROVIDER_NOT_CONFIGURED");

  const excessiveChatRequests = [];
  for (let i = 0; i < 61; i += 1) {
    excessiveChatRequests.push(await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.10" },
      body: "{}",
    }));
  }
  assert.equal(
    excessiveChatRequests.slice(0, 60).every((response) => response.status === 400),
    true,
    JSON.stringify(excessiveChatRequests.map((response) => response.status)),
  );
  assert.equal(excessiveChatRequests[60].status, 429);

  const limitedTts = await fetch(`${base}/api/tts`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.10" },
    body: JSON.stringify({ text: "This request must be limited before contacting the provider." }),
  });
  assert.equal(limitedTts.status, 429);
  const limitedFileProcessing = await fetch(`${base}/api/files/process`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.10" },
    body: JSON.stringify({ name: "should-not-parse.txt", type: "text/plain", textContent: "rate-limited" }),
  });
  assert.equal(limitedFileProcessing.status, 429);

  const failedLogins = [];
  for (let i = 0; i < 11; i += 1) {
    failedLogins.push(await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.11" },
      body: JSON.stringify({ password: "incorrect-test-password" }),
    }));
  }
  assert.equal(failedLogins.slice(0, 10).every((response) => response.status === 401), true);
  assert.equal(failedLogins[10].status, 429);
});
