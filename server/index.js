const path = require("path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const siaIdentity = require("./siaIdentity");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const { getPersistenceStatus } = require("./dataDirectory");
const memoryPersistence = require("./memoryPersistence");
const { createMemoryInitialization, requiresMemoryPersistence } = require("./memoryInitialization");
const ensureMemoryInitialized = createMemoryInitialization({ initialize: () => memoryPersistence.initialize() });
ensureMemoryInitialized().catch(() => {});
const express = require("express");
const cookieParser = require("cookie-parser");
const rateLimit = require("express-rate-limit");
const { createNeonRateLimitStore } = require("./neonRateLimitStore");
const { createFallbackRateLimitStore } = require("./fallbackRateLimitStore");
const { route } = require("./router");
const { classify } = require("./classifier");
const { MODEL_REGISTRY, getModelForCategory, getModelRegistryAvailability } = require("./modelRegistry");
const brain = require("./memory/brainStore");
const conversations = require("./conversationStore");
const knowledgeGraph = require("./memory/knowledgeGraph");
const { sessionMiddleware } = require("./session");
const auth = require("./auth");
const deviceAgent = require("./deviceControl/agentLoop");
const deviceTasks = require("./deviceControl/taskStore");
const { ACTIONS } = require("./deviceControl/actionRegistry");
const mobileBridge = require("./deviceControl/mobileBridge");
const browserBridge = require("./deviceControl/browserBridge");
const desktopBridge = require("./deviceControl/desktopBridge");
const { createDesktopPairingStore } = require("./deviceControl/desktopPairingStore");
const { createAccountsRouter } = require("./accounts/router");
const { createOwnerRouter } = require("./accounts/owner");
const {
  callOpenRouter,
  streamOpenRouterCompletion,
  isFreeTierAccount,
  refreshAccountTier,
  getModelHealthReport,
  getSpendBudgetStatus,
} = require("./openrouterClient");
const { runCouncilConsensus, runSuperBlend, getCouncilConfig } = require("./consensusEngine");
const { processUploadedFile, validateProcessedFiles, formatMultimodalMessage } = require("./fileHandler");
const { buildRequest: buildWorkflowRequest } = require("../client/workflows");
const mcpClient = require("./plugins/mcpClient");
const { getModelByIdSync, matchBestModelFrom300, getAllModels, getLiveModelIds, getModelCatalogSummary } = require("./modelsCatalog");
const { semanticCache } = require("./semanticCache");
const { instantAnswer } = require("./instantAnswers");
const { validateChatMessage } = require("./chatValidation");
const { getChatError } = require("./chatErrors");
const { goalPlanner } = require("./goalPlanner");
const { ambientSentinel } = require("./ambientSentinel");
const { getServerCpuTelemetry } = require("./serverTelemetry");
const { tryFastDispatch, isPcStatusRequest } = require("./fastDispatcher");
const { parseWhatsAppMessageRequest, resolveWhatsAppMessageRequest, clearWhatsAppClarification } = require("./whatsappIntent");
const { prepareWhatsAppSubmission, whatsAppRouting } = require("./whatsappSubmission");
const { actionResultSucceeded } = require("./deviceControl/resultStatus");
const { isAutomaticRoutingRequest, shouldAttemptFastDispatch } = require("./routingPolicy");
const { transcribeAudio, summarizeTranscriptionFailures, needsPcTranscriptReview } = require("./voice/transcription");
const { MAX_DICTATION_BYTES, PC_DICTATION_ACTION } = require("./deviceControl/companionProtocol");
const { synthesizeSpeech } = require("./voice/speechSynthesis");
const { createMediaProvider, MediaProviderError } = require("./mediaProvider");
const { prepareMediaIntent } = require("./mediaIntent");
const { dispatchDeviceMediaIntent } = require("./deviceControl/mediaDispatch");
const { buildSpreadsheetDashboard } = require("./spreadsheetDashboard");
const { createRequestLogger } = require("./requestLogger");
const { logModelCompletion } = require("./modelTelemetry");
const { logStructuredEvent } = require("./structuredLogger");

// Large JSON uploads are parsed on their authenticated routes, after the
// shared API auth middleware. The small global parser handles login and
// ordinary metadata requests without buffering large anonymous request bodies.
const LARGE_JSON_API_PATHS = new Set([
  "/api/media/generate",
  "/api/files/process",
  "/api/chat",
  "/api/chat/stream",
  "/api/chat/consensus",
]);
const LARGE_JSON_BODY_LIMIT = "50mb";

if (process.env.NODE_ENV === "production" && !process.env.SIA_PASSWORD) {
  throw new Error("SIA_PASSWORD must be configured before SIA can start in production.");
}

// Keep the older multi-user test harness restricted to explicit local runs.
const localAccounts = process.argv.includes("--local-accounts");
if (localAccounts && process.env.HOST !== "127.0.0.1") {
  throw new Error("Local account development requires HOST=127.0.0.1.");
}
const app = express();
// Railway places one trusted reverse proxy in front of the app.
app.set("trust proxy", 1);
app.use(createRequestLogger());
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
app.use(cookieParser());
app.use(express.json({
  limit: "1mb",
  // A custom type callback replaces Express's MIME check. Do not consume
  // microphone bytes here. Authenticated audio routes read their own bodies.
  type: (req) => !LARGE_JSON_API_PATHS.has(req.path) && Boolean(req.is("application/json", "application/*+json")),
}));
app.use(express.urlencoded({ limit: "100kb", extended: true }));
const clientDirectory = path.join(__dirname, "..", "client");
const clientVersion = require("node:fs").readFileSync(path.join(clientDirectory, "index.html"), "utf8")
  .match(/<script src="app\.js\?v=([\d.]+)"/)?.[1];
// Only scripts and styles are public static assets. Route documents through
// the session check even on a direct link, before any workspace HTML is sent.
const assets = express.static(clientDirectory, { index: false, redirect: false });
app.use((req, res, next) => {
  return /^\/[\w.-]+\.(?:css|js)$/.test(req.path) ? assets(req, res, next) : next();
});

// ElevenLabs Premade Free Tier Voices
const ELEVENLABS_VOICES = {
  alice: { id: "Xb7hH8MSUJpSbSDYk0k2", name: "Alice (British, Confident)" },
  george: { id: "JBFqnCBsd6RMkjVDRZzb", name: "George (Warm, Storyteller)" },
  sarah: { id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah (Soft & Natural)" },
  charlie: { id: "IKne3meq5aSn9XLyUdCD", name: "Charlie (Casual & Friendly)" },
  daniel: { id: "onwK4e9ZLuTAKqWW03F9", name: "Daniel (Deep & Authoritative)" },
  charlotte: { id: "XB0fDUnXU5powFXDhCwa", name: "Charlotte (Gentle & Calm)" },
  liam: { id: "TX3LPaxmHKxFdv7VOQHJ", name: "Liam (Young & Energetic)" },
};

// Bound public workloads and protect the shared-password login from brute force.
const sharedRateLimitStorageReady = Boolean(
  (process.env.NEON_DATABASE_URL || process.env.DATABASE_URL) &&
  (process.env.SESSION_SECRET || process.env.SIA_PASSWORD),
);
function sharedRateLimitStore(namespace) {
  return sharedRateLimitStorageReady
    ? createNeonRateLimitStore({ tableName: "sia_request_rate_limits", namespace })
    : undefined;
}
const chatRateLimitStore = sharedRateLimitStore("chat");
const deviceRateLimitStore = sharedRateLimitStore("device");
const mediaRateLimitStore = sharedRateLimitStore("media");
const mediaStatusRateLimitStore = sharedRateLimitStore("media-status");

const chatLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  ...(chatRateLimitStore ? { store: chatRateLimitStore } : {}),
  message: { error: "Too many requests — slow down and try again in a few minutes." },
});

const deviceLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  ...(deviceRateLimitStore ? { store: deviceRateLimitStore } : {}),
  message: { error: "Too many device-control requests — slow down and try again in a few minutes." },
});

// Readiness is a status check for a socket on this process. It must not
// consume the owner's budget for sending commands or running chat.
const speechReadinessLimiter = rateLimit({
  windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false,
  message: { error: "Too many Windows speech checks. Wait a minute and try again." },
});

const mediaLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 12,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  ...(mediaRateLimitStore ? { store: mediaRateLimitStore } : {}),
  message: { error: "Media generation is limited to 12 requests per hour for this SIA server." },
});

const mediaStatusLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 150,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  ...(mediaStatusRateLimitStore ? { store: mediaStatusRateLimitStore } : {}),
  message: { error: "This media task has reached its status-check limit. Wait and retry." },
});

const loginRateLimitStore = sharedRateLimitStorageReady
  ? createFallbackRateLimitStore(
    createNeonRateLimitStore(),
    new rateLimit.MemoryStore(),
    (error) => logStructuredEvent("rate_limit.store", { action: "login_fallback", status: "local", code: error?.code || "RATE_LIMIT_STORE_UNAVAILABLE" }),
  )
  : undefined;
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  passOnStoreError: false,
  ...(loginRateLimitStore ? { store: loginRateLimitStore } : {}),
  message: { error: "Too many login attempts — try again later." },
});

app.use(sessionMiddleware);

// Only the Google sign-in router is mounted on the hosted app.
const signupStore = sharedRateLimitStore("member-signup");
const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false,
  ...(signupStore ? { store: signupStore } : {}),
  message: { error: "Too many sign-up attempts. Try again in an hour." },
});
const accountsRouter = localAccounts
  ? createAccountsRouter({ loginLimiter, signupLimiter, chatLimiter, answer: callOpenRouter })
  : createOwnerRouter({ loginLimiter, chatLimiter, answer: async options => {
      // An invited browser does not call the owner's model-health endpoint.
      // Refresh the cached free quota here so it can recover after a reset.
      await refreshAccountTier(false, { waitForRefresh:true });
      return callOpenRouter(options);
    } });
const requireWorkspace = localAccounts ? auth.requireAuth : accountsRouter.requireOwner;
app.use("/api/accounts", accountsRouter);

app.get(["/", "/index.html", "/login.html", "/google.html", "/member.html", "/accounts.html"], async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  res.vary("Cookie");
  res.set("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  res.set("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'");
  res.set("Referrer-Policy", "strict-origin-when-cross-origin");
  const send = file => res.sendFile(file, { root: clientDirectory, cacheControl: false });
  if (!localAccounts) {
    if (req.path !== "/" && req.path !== "/index.html") return res.redirect("/");
    try {
      if (await accountsRouter.signedIn(req)) return send("index.html");
      if (await accountsRouter.hasInvite(req)) return send("member.html");
      return send("owner-login.html");
    }
    catch { return res.status(503).send("SIA could not verify access. Please reload in a moment."); }
  }
  if (!auth.authEnabled()) return send("index.html"); // local development only
  if (auth.isOwner(req)) {
    if (req.path === "/accounts.html") return send("accounts.html");
    if (req.path === "/" || req.path === "/index.html") return send("index.html");
    return res.redirect("/");
  }
  try {
    if (await accountsRouter.hasMember(req)) {
      return req.path === "/member.html" ? send("member.html") : res.redirect("/member.html");
    }
  } catch {
    // Keep the independent owner sign-in available if member storage is down.
    return send("login.html");
  }
  if (req.path === "/google.html") return res.redirect("/login.html");
  if (req.path === "/accounts.html") return res.redirect("/login.html?next=accounts");
  if (req.path === "/member.html") return res.redirect("/login.html");
  return send("login.html");
});

// Public Endpoints (Accessible without auth)
app.post("/api/login", loginLimiter, (req, res) => {
  if (!localAccounts) return res.status(403).json({ error: "Password sign-in is disabled." });
  const { password } = req.body || {};
  if (!auth.checkPassword(password)) {
    return res.status(401).json({ error: "Incorrect password" });
  }
  auth.issueAuthCookie(res, req.body?.rememberDevice);
  res.json({ ok: true });
});

app.post("/api/logout", (req, res, next) => {
  if (!localAccounts && (!req.is("application/json") || (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin"))) {
    return res.sendStatus(403);
  }
  next();
}, accountsRouter.logout);

app.get("/api/auth-status", (req, res) => {
  res.json({ authRequired: !localAccounts || auth.authEnabled() });
});

// Public liveness probe for Railway/Render. Keep this before API auth so the
// platform can check the process without receiving an SIA login cookie.
app.get("/api/health", (_req, res) => {
  res.set("Cache-Control", "no-store");
  if (clientVersion) res.set("X-SIA-Client-Version", clientVersion);
  const health = {
    status: "healthy",
    persistence: memoryPersistence.getStatus() === "connected" ? "configured" : getPersistenceStatus(),
    memoryDatabase: memoryPersistence.getStatus(),
    processMemoryMB: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
    ...getServerCpuTelemetry(),
  };
  if (process.env.RAILWAY_GIT_COMMIT_SHA) health.revision = process.env.RAILWAY_GIT_COMMIT_SHA;
  res.set("X-SIA-Sampled-At", String(Date.now()));
  res.json(health);
});

// A configured remote memory database is the durable source of truth. Do not
// serve authenticated data routes until its initial restore has completed.
app.use(async (req, res, next) => {
  if (!requiresMemoryPersistence(req.path)) return next();
  try {
    await ensureMemoryInitialized();
    next();
  } catch (error) {
    logStructuredEvent("memory.persistence", { requestId: req.requestId, action: "initialize", status: "failed", code: error?.code || "MEMORY_UNAVAILABLE" });
    res.status(503).json({ error: "SIA memory storage is temporarily unavailable. Please retry shortly." });
  }
});

// Keep task results separate from save status. Repeating an already executed
// action because history could not sync may cause an external side effect twice.
const taskResponsePaths = new Set([
  "/api/chat", "/api/chat/consensus", "/api/device/command", "/api/device/confirm",
  "/api/voice-command", "/api/voice-command/confirm",
]);
app.use((req, res, next) => {
  if (!requiresMemoryPersistence(req.path)) return next();
  const originalEnd = res.end.bind(res);
  let ending = false;
  res.end = (...args) => {
    if (ending) return originalEnd(...args);
    ending = true;
    memoryPersistence.flush().then(
      () => originalEnd(...args),
      (error) => {
        logStructuredEvent("memory.persistence", { requestId: req.requestId, action: "flush", status: "failed", code: error?.code || "MEMORY_FLUSH_FAILED" });
        if (!res.headersSent) {
          res.setHeader("X-SIA-Memory", "pending");
          if (!taskResponsePaths.has(req.path) && res.statusCode < 400) res.statusCode = 503;
        } else if (!res.destroyed && !res.writableEnded && req.path === "/api/chat/stream") {
          res.write('event: memory_pending\ndata: {"pending":true}\n\n');
        }
        originalEnd(...args);
      },
    );
    return res;
  };
  memoryPersistence.withWriteScope(next);
});

if (process.env.RAILWAY_SERVICE_ID && getPersistenceStatus() === "not_configured" && !process.env.NEON_DATABASE_URL) {
  logStructuredEvent("storage.configuration", { action: "railway_volume", status: "missing", code: "PERSISTENT_VOLUME_MISSING" });
}

// Model and voice configuration are for the signed-in workspace.
app.get("/api/models", requireWorkspace, async (req, res) => {
  try {
    const all = await getAllModels();
    res.json({
      categories: MODEL_REGISTRY,
      models: all,
      ...getModelCatalogSummary(all),
    });
  } catch (err) {
    logStructuredEvent("model_catalog", { action: "refresh", status: "unavailable", code: "MODEL_CATALOG_UNAVAILABLE" });
    res.json({
      categories: MODEL_REGISTRY,
      models: [],
      ...getModelCatalogSummary([]),
    });
  }
});

// Live model health, latency telemetry & account tier status
app.get("/api/models/health", requireWorkspace, async (req, res) => {
  await refreshAccountTier(false, { waitForRefresh: true });
  let liveModels = null;
  try { liveModels = await getLiveModelIds(); } catch (_) { /* Availability is unknown when the public catalog cannot be checked. */ }
  const modelAvailability = getModelRegistryAvailability(liveModels?.ids, liveModels?.checkedAt || null);
  let dailySpendBudget;
  try {
    dailySpendBudget = await getSpendBudgetStatus();
  } catch (_) {
    dailySpendBudget = { configured: Boolean(process.env.NEON_DATABASE_URL || process.env.DATABASE_URL), available: false };
  }
  res.json({ ok: true, ...getModelHealthReport(), dailySpendBudget, modelAvailability });
});

app.get("/api/tts/config", requireWorkspace, (req, res) => {
  res.json({
    hasElevenLabs: Boolean(process.env.ELEVENLABS_API_KEY),
    voices: ELEVENLABS_VOICES,
    defaultVoice: process.env.ELEVENLABS_VOICE_ID || "Xb7hH8MSUJpSbSDYk0k2",
  });
});

// Android app's own TTS) is responsible for the actual audio.
function requireVoiceUser(req, res, next) {
  if (!localAccounts) return requireWorkspace(req, res, next);
  if (!auth.checkPassword(req.headers["x-sia-password"])) {
    return res.status(401).json({ error: "Missing/incorrect X-Sia-Password header" });
  }
  next();
}
app.post("/api/voice-command", chatLimiter, requireVoiceUser, async (req, res) => {

  const { text, sessionId, forceModel } = req.body || {};
  if (!text || typeof text !== "string") {
    return res.status(400).json({ error: "text (string) is required" });
  }

  const sid = localAccounts ? (sessionId || process.env.VOICE_SESSION_ID || "voice-loop") : req.sessionId;
  const voiceMemoryId = localAccounts ? sid : req.memoryId;
  const ownerId = auth.getOwnerId();

  try {
    const mediaReply = await prepareMediaIntent(text, mediaProvider, ownerId);
    if (mediaReply) {
      await brain.appendTurn(voiceMemoryId, text, mediaReply.answer, { mediaIntent: mediaReply.intent });
      return res.json({
        ok: !mediaReply.error,
        reply: mediaReply.answer,
        answer: mediaReply.answer,
        mediaIntent: mediaReply.intent,
        routing: {
          category: "media_generation",
          classifiedBy: "sia_media_intent",
          model: "sia-media-studio",
          modelLabel: "🎨 SIA Media Studio",
          why: mediaReply.generated
            ? "Recognized and generated the requested free image."
            : "Recognized the media request and routed it to SIA Media Studio.",
        },
      });
    }

    // Device actions and external messages keep their execution and approval
    // routes even when a chat model is selected for ordinary replies.
    const whatsAppRequest = await resolveWhatsAppMessageRequest(text, sid);
    if (whatsAppRequest.recognized) {
      const submission = prepareWhatsAppSubmission(sid, req.body, text, whatsAppRequest);
      if (submission.duplicate) return res.status(409).json(submission.duplicate);
      const snapshot = await deviceAgent.startTask({ sessionId: sid, ownerId, instruction: text, requestId: req.requestId, ...submission });
      const awaitingConfirmation = snapshot.status === "awaiting_confirmation" && snapshot.pendingConfirmation;
      const answer = awaitingConfirmation
        ? "Review the WhatsApp recipient and message, then approve to send it."
        : snapshot.finalAnswer || (snapshot.status === "done"
          ? "The WhatsApp message was sent and verified."
          : "The WhatsApp message was not confirmed as sent.");
      await brain.appendMessage(voiceMemoryId, "user", text);
      if (!awaitingConfirmation) await brain.appendMessage(voiceMemoryId, "assistant", answer);
      return res.json({
        ok: snapshot.status === "done",
        awaitingConfirmation: Boolean(awaitingConfirmation),
        reply: answer,
        answer,
        steps: snapshot.log,
        taskId: snapshot.taskId,
        pendingConfirmation: snapshot.pendingConfirmation || null,
        routing: whatsAppRouting(submission),
      });
    }

    if (goalPlanner.isCompoundGoal(text)) {
      const report = await goalPlanner.executeDAG(goalPlanner.decompose(text), { sessionId: sid, ownerId });
      await brain.appendMessage(voiceMemoryId, "user", text);
      if (!report.awaitingConfirmation) await brain.appendMessage(voiceMemoryId, "assistant", report.summary);
      return res.json({
        ok: report.completed, answer: report.summary, reply: report.summary,
        steps: report.executedNodes, dag: report,
        awaitingConfirmation: Boolean(report.awaitingConfirmation),
        taskId: report.awaitingConfirmation?.taskId || null,
        pendingConfirmation: report.awaitingConfirmation?.pendingConfirmation || null,
        routing: { category: "autonomous_dag", classifiedBy: "goal_planner", modelLabel: "SIA task planner" },
      });
    }
    const fastResult = await tryFastDispatch(text, { sessionId: sid, ownerId, playbackHistory: playbackHistory(voiceMemoryId) });
    if (fastResult.matched) {
      await brain.appendTurn(voiceMemoryId, text, fastResult.answer, { extractKnowledge: false });
      return res.json({
        ok: fastResult.ok !== false,
        reply: fastResult.answer,
        answer: fastResult.answer,
        steps: fastResult.steps,
        routing: {
          category: "device_control",
          classifiedBy: "fast_dispatcher",
          modelLabel: "⚡ Direct Dispatcher",
          why: "Matched a supported device action and dispatched it through the connected companion.",
        },
      });
    }

    if (!forceModel && !fastResult.deferredForApproval) {
      const direct = instantAnswer(text, {
        timeZone: req.body.timeZone, history: () => brain.readHistory(voiceMemoryId, { limit: 2 }).messages,
      });
      if (direct) {
        await brain.appendTurn(voiceMemoryId, text, direct.answer, { extractKnowledge: false });
        return res.json({ ...direct, reply: direct.answer });
      }
    }
    const voiceClassification = fastResult.deferredForApproval
      ? { category: "device_control", method: "approval_guard" }
      : await classify(text);
    const isDeviceCommand = voiceClassification.category === "device_control";

    if (isDeviceCommand) {
      const snapshot = await deviceAgent.startTask({ sessionId: sid, ownerId, instruction: text, requestId: req.requestId });
      const awaitingConfirmation = snapshot.status === "awaiting_confirmation" && snapshot.pendingConfirmation;
      const answer = awaitingConfirmation
        ? "Review the requested action and its details, then approve to continue."
        : snapshot.finalAnswer || (snapshot.status === "done"
          ? "The device action completed successfully."
          : "The device action was not confirmed as complete.");
      await brain.appendMessage(voiceMemoryId, "user", text);
      if (!awaitingConfirmation) await brain.appendMessage(voiceMemoryId, "assistant", answer);
      return res.json({
        ok: snapshot.status === "done",
        awaitingConfirmation: Boolean(awaitingConfirmation),
        reply: answer,
        answer,
        steps: snapshot.log,
        taskId: snapshot.taskId,
        pendingConfirmation: snapshot.pendingConfirmation || null,
        routing: {
          category: "device_control",
          classifiedBy: voiceClassification.method,
          modelLabel: "Device Control · SIA agent",
          why: "Recognized a device task and routed it to the approval-aware device agent.",
        },
      });
    }
    const persistedHistory = brain.getContextForModel(voiceMemoryId, text);
    const result = await route({
      message: text,
      history: persistedHistory,
      forceModel,
      requestId: req.requestId,
      sessionId: sid,
      ownerId,
      classification: voiceClassification,
    });
    await brain.appendTurn(voiceMemoryId, text, result.answer);
    return res.json({ reply: result.answer, answer: result.answer, routing: result.routing });
  } catch (err) {
    logStructuredEvent("api.error", { requestId: req.requestId, action: "voice_command", status: "failed", code: err?.code || "VOICE_COMMAND_FAILED" });
    res.status(500).json({ error: "Something went wrong handling that voice command." });
  }
});

// Confirmations use the same identity check as the initial command.
app.post("/api/voice-command/confirm", chatLimiter, requireVoiceUser, async (req, res) => {

  const { taskId, confirmationId, approved, sessionId } = req.body || {};
  if (!taskId || typeof taskId !== "string" || !confirmationId || typeof confirmationId !== "string" || typeof approved !== "boolean") {
    return res.status(400).json({ error: "taskId, confirmationId, and approved (boolean) are required" });
  }
  const sid = localAccounts ? (sessionId || process.env.VOICE_SESSION_ID || "voice-loop") : req.sessionId;
  const voiceMemoryId = localAccounts ? sid : req.memoryId;
  if (typeof sid !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(sid)) {
    return res.status(400).json({ error: "sessionId contains unsupported characters" });
  }

  try {
    const snapshot = await deviceAgent.confirmPending({
      sessionId: sid,
      taskId,
      confirmationId,
      approved,
      requestId: req.requestId,
    });
    if (snapshot.error) return res.status(400).json(snapshot);

    const report = await goalPlanner.resumeAfterApproval(taskId, snapshot);
    if (report) {
      if (!report.awaitingConfirmation) await brain.appendMessage(voiceMemoryId, "assistant", report.summary);
      return res.json({
        ...snapshot, taskId: report.awaitingConfirmation?.taskId || taskId,
        status: report.awaitingConfirmation ? "awaiting_confirmation" : report.completed ? "done" : "error",
        ok: report.completed, reply: report.summary, finalAnswer: report.summary, dag: report,
        awaitingConfirmation: Boolean(report.awaitingConfirmation),
        pendingConfirmation: report.awaitingConfirmation?.pendingConfirmation || null,
      });
    }
    const awaitingConfirmation = snapshot.status === "awaiting_confirmation" && snapshot.pendingConfirmation;
    const reply = awaitingConfirmation
      ? "Review the next requested action and its details, then approve to continue."
      : snapshot.finalAnswer || (snapshot.status === "done"
        ? "The device action completed successfully."
        : "The device action was not confirmed as complete.");
    if (!awaitingConfirmation) await brain.appendMessage(voiceMemoryId, "assistant", reply);
    return res.json({
      ...snapshot,
      ok: snapshot.status === "done",
      reply,
      awaitingConfirmation: Boolean(awaitingConfirmation),
      pendingConfirmation: snapshot.pendingConfirmation || null,
    });
  } catch (err) {
    logStructuredEvent("api.error", { requestId: req.requestId, action: "voice_command_confirm", status: "failed", code: err?.code || "VOICE_CONFIRM_FAILED" });
    return res.status(500).json({ error: "Something went wrong resuming that voice task." });
  }
});

// All remaining endpoints require the same workspace identity.
app.use("/api", requireWorkspace, (req, _res, next) => {
  if (localAccounts) req.memoryId = req.sessionId;
  req.ownerId = auth.getOwnerId();
  desktopBridge.registerSessionOwner(req.sessionId, req.ownerId);
  next();
});

const mediaProvider = createMediaProvider();
app.get("/api/media/config", (req, res) => {
  res.set("Cache-Control", "no-store, private");
  res.json({
    configured: mediaProvider.configured,
    provider: mediaProvider.configured ? mediaProvider.providerName : null,
    freeMode: mediaProvider.freeMode,
    capabilities: mediaProvider.freeMode
      ? { imageGenerate: true, videoGenerate: false, edit: false }
      : { imageGenerate: true, videoGenerate: true, edit: true },
  });
});

app.post("/api/media/generate", mediaLimiter, express.json({ limit: LARGE_JSON_BODY_LIMIT }), async (req, res) => {
  try {
    const task = await mediaProvider.submit(req.body || {}, req.ownerId);
    return res.status(202).json({ ok: true, ...task });
  } catch (error) {
    if (error instanceof MediaProviderError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    logStructuredEvent("api.error", { requestId: req.requestId, action: "media_generate", status: "failed", code: error?.code || "MEDIA_GENERATION_FAILED" });
    return res.status(500).json({ error: "Could not start the media generation task." });
  }
});

app.get("/api/media/tasks/:taskId", mediaStatusLimiter, async (req, res) => {
  try {
    return res.json(await mediaProvider.status(req.params.taskId, req.ownerId));
  } catch (error) {
    if (error instanceof MediaProviderError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    logStructuredEvent("api.error", { requestId: req.requestId, action: "media_status", status: "failed", code: error?.code || "MEDIA_STATUS_FAILED" });
    return res.status(502).json({ error: "Could not check the media task status." });
  }
});

app.get("/api/media/tasks/:taskId/download", async (req, res) => {
  try {
    const output = await mediaProvider.download(req.params.taskId, req.ownerId);
    const contentType = output.headers.get("content-type") || "application/octet-stream";
    const extension = contentType.includes("video") ? "mp4" : contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";
    res.set({
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="sia-media-${req.params.taskId}.${extension}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    await pipeline(Readable.fromWeb(output.body), res);
  } catch (error) {
    if (error instanceof MediaProviderError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    if (!res.headersSent) return res.status(502).json({ error: "Could not download the generated media file." });
    res.destroy(error);
  }
});

const deletingChats = new Set();
// A disconnected browser is not evidence that a companion stopped working.
// Keep a chat busy until its result has been recorded, including work that
// continues after Device Control returns its initial task id.
const writingChats = new Set();
function withChatWork(handler) {
  return async (req, res) => {
    req.trackChatWork = true;
    req.chatReceivedAt = new Date().toISOString();
    try {
      await handler(req, res);
      if (req.backgroundWork) await req.backgroundWork;
    } finally {
      if (req.workScope) {
        if (res.destroyed && !res.writableFinished) {
          // A dropped stream may never reach the normal res.end flush.
          await memoryPersistence.flush().catch(error => {
            logStructuredEvent("memory.persistence", { requestId: req.requestId, action: "disconnect_flush", status: "failed", code: error?.code || "MEMORY_FLUSH_FAILED" });
          });
        }
        writingChats.delete(req.workScope);
      }
    }
  };
}

// Keep one status request open during the normal polling interval. A task
// completion wakes the panel immediately. Never start work from a status read.
const waitingPanels = new WeakMap();
const runningPanelTasks = new WeakSet();
function scheduleDeviceWork(req, task, run) {
  task.memoryId = req.memoryId;
  runningPanelTasks.add(task);
  req.backgroundWork = new Promise(resolve => setImmediate(resolve)).then(run)
    .finally(() => {
      runningPanelTasks.delete(task);
      waitingPanels.get(task)?.();
    });
}

function waitForPanelUpdate(task, res) {
  return new Promise(resolve => {
    const timer = setTimeout(finish, 650);
    function finish() {
      clearTimeout(timer);
      waitingPanels.delete(task);
      res.off("close", finish);
      resolve();
    }
    waitingPanels.set(task, finish);
    res.once("close", finish);
  });
}

// A quick task can finish during the first HTTP round trip. Return its
// original snapshot directly, or let the panel follow the same task ID.
async function initialDeviceSnapshot(req, task) {
  if (req.body.waitForResult === true && req.backgroundWork) {
    let timer;
    try {
      await Promise.race([
        req.backgroundWork,
        // A paired PC round trip and the two durable history saves often
        // outlast 350 ms. Return immediately on completion, keeping a short
        // upper bound for longer work that needs a progress panel.
        new Promise(resolve => { timer = setTimeout(resolve, 1200); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  return deviceAgent.getTaskSnapshot(req.sessionId, task.id);
}

function chatIndexUnavailable(res, error) {
  if (error?.code !== "CHAT_INDEX_UNAVAILABLE") return false;
  res.status(503).json({ code: error.code, error: error.message });
  return true;
}

function getConversationScope(req, res, conversationId) {
  try {
    const scope = conversations.resolveSessionId(req.memoryId, conversationId);
    if (deletingChats.has(scope)) {
      res.status(409).json({ error: "This chat is being deleted." });
      return null;
    }
    if (req.trackChatWork) {
      if (writingChats.has(scope)) {
        res.status(409).json({ code: "CHAT_BUSY", error: "SIA is still working in this chat. Wait for the result before starting another action." });
        return null;
      }
      req.workScope = scope;
      writingChats.add(scope);
    }
    return scope;
  } catch (error) {
    if (chatIndexUnavailable(res, error)) return null;
    const status = /not found/i.test(error.message) ? 404 : 400;
    res.status(status).json({ error: error.message });
    return null;
  }
}

function prepareResend(req, res, memorySessionId) {
  const { editedMessageId, message } = req.body;
  if (editedMessageId == null) return true;
  if (!brain.claimEditedMessage(memorySessionId, editedMessageId, message)) {
    res.status(409).json({ error: "This edit has already been sent or changed. Reload the chat before trying again." });
    return false;
  }
  req.editedMessageId = req.userMessageId = editedMessageId;
  return true;
}

function chatContext(req, memorySessionId, message) {
  return brain.getContextForModel(memorySessionId, message, {
    knowledgeSessionId: req.memoryId, excludeMessageId: req.editedMessageId,
  });
}

function chatMessageInfo(req) {
  return {
    userMessageId: req.userMessageId, userMessageAt: req.userMessageAt,
    assistantMessageId: req.assistantMessageId, assistantMessageAt: req.assistantMessageAt,
  };
}

async function appendConversationMessage(req, conversationId, memorySessionId, role, content, mediaIntent, extractKnowledge = true) {
  if (deletingChats.has(memorySessionId)) return;
  if (role === "user" && req.editedMessageId) return;
  // Some routes save both sides only after inference. Keep the receipt time
  // of the prompt separate from the time the answer actually finished.
  const state = await brain.appendMessage(memorySessionId, role, content, {
    mediaIntent, clientTurnId: req.body?.clientTurnId, extractKnowledge,
    knowledgeSessionId: req.memoryId, at: role === "user" ? req.chatReceivedAt : undefined,
  });
  const saved = state.recent_messages.at(-1);
  if (saved.mediaTaskId) mediaProvider.attachImageToChat(saved.mediaTaskId, req.ownerId, memorySessionId);
  if (role === "user") {
    req.userMessageId = saved.id;
    req.userMessageAt = saved.at;
  } else if (role === "assistant") {
    req.assistantMessageId = saved.id;
    req.assistantMessageAt = saved.at;
  }
  conversations.touch(req.memoryId, conversationId, role, content);
}

async function appendConversationTurn(req, conversationId, memorySessionId, text, answer, { mediaIntent, extractKnowledge = true } = {}) {
  if (deletingChats.has(memorySessionId)) return;
  if (req.editedMessageId) {
    // prepareResend already claimed the saved prompt.
    return appendConversationMessage(req, conversationId, memorySessionId, "assistant", answer, mediaIntent, extractKnowledge);
  }
  const state = await brain.appendTurn(memorySessionId, text, answer, {
    at: req.chatReceivedAt, clientTurnId: req.body?.clientTurnId,
    knowledgeSessionId: req.memoryId, mediaIntent, extractKnowledge,
  });
  const [prompt, reply] = state.recent_messages.slice(-2);
  req.userMessageId = prompt.id;
  req.userMessageAt = prompt.at;
  req.assistantMessageId = reply.id;
  req.assistantMessageAt = reply.at;
  if (reply.mediaTaskId) mediaProvider.attachImageToChat(reply.mediaTaskId, req.ownerId, memorySessionId);
  // A single touch after the reply also sets the title from the first prompt.
  conversations.touch(req.memoryId, conversationId, "user", text);
}

function playbackHistory(scope, currentPrompt = () => null) {
  if (!scope) return undefined;
  return () => {
    const id = currentPrompt();
    const messages = brain.readHistory(scope, { limit: 3 }).messages;
    if (id && messages.at(-1)?.id === id) messages.pop();
    return messages.slice(-2);
  };
}

async function directChatAnswer(req, conversationId, memorySessionId, text) {
  const direct = instantAnswer(text, {
    timeZone: req.body.timeZone,
    history: () => brain.readHistory(memorySessionId, { limit: 3 }).messages
      .filter(item => !req.editedMessageId || item.id !== req.editedMessageId),
  });
  if (!direct) return null;
  // Save every turn, but don't spend an extra AI call extracting profile
  // facts from an arithmetic answer, greeting or clock reading.
  await appendConversationTurn(req, conversationId, memorySessionId, text, direct.answer, { extractKnowledge: false });
  return direct;
}

async function persistDeviceTaskMessage(task, role, content, { extractKnowledge = true } = {}) {
  if (!task?.conversationId || !task.chatScope || !content || deletingChats.has(task.chatScope)) return;
  // The default chat is indexed by touch() after its first prompt. Only
  // that prompt may create it. A late reply must never revive a deleted chat.
  if (!conversations.hasConversation(task.memoryId, task.conversationId) &&
      !(role === "user" && task.conversationId === conversations.LEGACY_CONVERSATION_ID &&
        task.chatScope === task.memoryId && writingChats.has(task.chatScope))) return;
  // A failed storage flush can reach the error handler after the record was
  // appended locally. Never append the same side of this task a second time.
  if (task.chatMessageInfo?.[role + "MessageId"]) return;
  const state = await brain.appendMessage(task.chatScope, role, content, {
    knowledgeSessionId: task.memoryId, clientTurnId: task.clientTurnId, extractKnowledge,
  });
  const saved = state.recent_messages.at(-1);
  task.chatMessageInfo ??= {};
  task.chatMessageInfo[role + "MessageId"] = saved.id;
  task.chatMessageInfo[role + "MessageAt"] = saved.at;
  conversations.touch(task.memoryId, task.conversationId, role, content);
  await memoryPersistence.flush();
}

function appendGoalStepProgress(task, step, totalSteps) {
  if (!task.planProgressUpdates) task.planProgressUpdates = new Map();
  const detail = step.result?.answer || step.result?.error || "";
  const signature = `${step.status}\n${detail}`;
  if (task.planProgressUpdates.get(step.id) === signature) return;
  task.planProgressUpdates.set(step.id, signature);
  const status = step.status.replace(/_/g, " ");
  task.log.push({
    type: "progress",
    content: `Step ${step.id} of ${totalSteps}: ${step.title} — ${status}${detail ? `: ${detail}` : ""}`,
  });
}

function applyGoalPlanResult(task, report) {
  const awaiting = report?.awaitingConfirmation;
  task.finalAnswer = report?.summary || "SIA could not confirm the compound task result. Check the device before retrying.";
  if (awaiting?.taskId && awaiting.pendingConfirmation) {
    const childTask = deviceTasks.getTask(awaiting.taskId, task.sessionId);
    if (childTask) childTask.parentTaskId = task.id;
    task.status = "awaiting_confirmation";
    task.planChildTaskId = awaiting.taskId;
    task.pendingConfirmation = awaiting.pendingConfirmation;
    task.log.push({
      type: "confirmation_needed",
      action: awaiting.pendingConfirmation.action,
      params: awaiting.pendingConfirmation.params,
      note: "This plan is paused until you approve the action.",
    });
    return;
  }

  task.status = report?.completed === true ? "done" : "error";
  task.planChildTaskId = null;
  task.pendingConfirmation = null;
  task.log.push({ type: task.status === "done" ? "final" : "error", content: task.finalAnswer });
}

function markBackgroundTaskFailure(task, message) {
  if (task.status !== "running") return;
  task.status = "error";
  task.pendingConfirmation = null;
  task.finalAnswer = message;
  task.log.push({ type: "error", content: message });
}

app.get("/api/conversations", (req, res) => {
  try {
    res.set("Cache-Control", "no-store, private");
    const list = conversations.list(req.memoryId);
    const requested = req.get("X-SIA-Restore-Chat");
    if (!requested) return res.json({ conversations: list });
    // Resolve only IDs in this owner's list. A deleted chat falls back to
    // the same selection as the client, never to an arbitrary file path.
    const id = list.find(item => item.id === requested)?.id || list[0]?.id || "default";
    const scope = getConversationScope(req, res, id);
    if (!scope) return;
    res.json({ conversations: list, restored: { id, page: historyPage(req.sessionId, scope) } });
  } catch (error) {
    if (chatIndexUnavailable(res, error)) return;
    logStructuredEvent("api.error", { requestId: req.requestId, action: "conversation_list", status: "failed", code: error?.code || "CONVERSATION_LIST_FAILED" });
    res.status(500).json({ error: "Could not load chat history." });
  }
});

app.post("/api/conversations", (req, res) => {
  try {
    res.set("Cache-Control", "no-store, private");
    res.status(201).json({ conversation: conversations.create(req.memoryId) });
  } catch (error) {
    if (chatIndexUnavailable(res, error)) return;
    logStructuredEvent("api.error", { requestId: req.requestId, action: "conversation_create", status: "failed", code: error?.code || "CONVERSATION_CREATE_FAILED" });
    res.status(500).json({ error: "Could not create a new chat." });
  }
});

app.delete("/api/conversations/:conversationId", async (req, res) => {
  const id = req.params.conversationId;
  const scope = getConversationScope(req, res, id);
  if (!scope) return;
  if (req.body?.confirm !== true) return res.status(400).json({ error: "Confirm deletion of this chat." });
  if (writingChats.has(scope)) return res.status(409).json({ error: "Wait for the current reply to finish before deleting this chat." });
  deletingChats.add(scope);
  try {
    if (!conversations.list(req.memoryId).some(item => item.id === id)) {
      return res.status(404).json({ error: "Conversation not found." });
    }
    brain.eraseConversation(scope);
    mediaProvider.forgetChat(req.ownerId, scope);
    clearWhatsAppClarification(req.sessionId, scope);
    for (const id of deviceTasks.forgetChat(req.sessionId, scope)) goalPlanner.pendingPlans.delete(id);
    semanticCache.clearScope(scope);
    await memoryPersistence.flush();
    conversations.remove(req.memoryId, id);
    await memoryPersistence.flush();
    res.set("Cache-Control", "no-store, private");
    return res.json({ ok: true });
  } catch (error) {
    logStructuredEvent("api.error", { requestId: req.requestId, action: "delete_conversation", status: "failed", code: error?.code || "CHAT_DELETE_FAILED" });
    return res.status(500).json({ error: "SIA couldn't confirm deletion. Refresh Previous chats to check." });
  } finally {
    deletingChats.delete(scope);
  }
});

app.patch("/api/conversations/:conversationId", (req, res) => {
  const title = typeof req.body?.title === "string" ? req.body.title : "";
  try {
    const conversation = conversations.rename(req.memoryId, req.params.conversationId, title);
    res.set("Cache-Control", "no-store, private");
    return res.json({ conversation });
  } catch (error) {
    if (chatIndexUnavailable(res, error)) return;
    const status = /not found/i.test(error.message) ? 404 : 400;
    return res.status(status).json({ error: error.message || "Could not rename this chat." });
  }
});

app.post("/api/conversations/:conversationId/pin", (req, res) => {
  try {
    const conversation = conversations.setPinned(req.memoryId, req.params.conversationId, req.body?.pinned);
    res.set("Cache-Control", "no-store, private");
    return res.json({ conversation });
  } catch (error) {
    if (chatIndexUnavailable(res, error)) return;
    const status = /not found/i.test(error.message) ? 404 : 400;
    return res.status(status).json({ error: error.message || "Could not update the pinned chat." });
  }
});

app.get("/api/conversations/search", chatLimiter, (req, res) => {
  const query = String(req.query.q || "").trim();
  if (query.length > 200) return res.status(400).json({ error: "Search must be 200 characters or fewer." });
  res.set("Cache-Control", "no-store, private");
  if (!query) return res.json({ results: [] });
  try {
    const results = [];
    for (const conversation of conversations.list(req.memoryId)) {
      const scope = conversations.resolveSessionId(req.memoryId, conversation.id);
      for (const message of brain.searchHistory(scope, query, 10)) {
        results.push({
          conversationId: conversation.id,
          title: conversation.title || "Previous chat",
          pinned: Boolean(conversation.pinned),
          messageId: message.id,
          role: message.role,
          snippet: message.content,
          at: message.at,
          score: message.score,
        });
      }
    }
    results.sort((a, b) => b.score - a.score || String(b.at || "").localeCompare(String(a.at || "")));
    res.json({ results: results.slice(0, 50) });
  } catch (error) {
    logStructuredEvent("api.error", { requestId: req.requestId, action: "conversation_search", status: "failed", code: error?.code || "CONVERSATION_SEARCH_FAILED" });
    res.status(500).json({ error: "Could not search previous chats." });
  }
});
// Warm up Windows with an empty request. Keep the recording in the browser
// until the paired companion has loaded its grammar.
app.post("/api/voice/prepare-pc", speechReadinessLimiter, async (req, res) => {
  res.set("Cache-Control", "no-store, private");
  if (!desktopBridge.isConnected(req.sessionId, req.ownerId)
      && !await desktopBridge.waitForReconnect(req.sessionId, req.ownerId)) {
    return res.status(503).json({ error: "PC dictation needs a connection. Pair your Windows PC in Device Control." });
  }
  if (res.destroyed || req.aborted) return;
  try {
    const result = await desktopBridge.prepareDictation(req.sessionId, req.ownerId);
    if (result.unavailable) {
      return res.status(503).json({ error: "Windows dictation requires a paired PC with English speech installed." });
    }
    return res.json({ connectionId: result.connectionId });
  } catch (error) {
    if (error.message === "PC dictation is busy.") {
      return res.status(409).json({ error: "Windows is transcribing another request. Please try again when it finishes." });
    }
    return res.status(503).json({ error: "Windows speech was not ready. Check the PC connection and repeat your request. No audio was sent." });
  }
});

// An explicit PC-only route must never forward recordings to speech providers.
app.post("/api/voice/transcribe/pc", chatLimiter, express.raw({
  type: "application/octet-stream", limit: MAX_DICTATION_BYTES, inflate: false,
}), async (req, res) => {
  res.set("Cache-Control", "no-store, private");
  if (!Buffer.isBuffer(req.body) || !req.body.length || req.body.length % 2) {
    return res.status(400).json({ error: "The PC needs a complete 16 kHz mono recording." });
  }
  // Wait only for a recently lost, already trusted connection. Once the
  // recording is dispatched, a dropped response must never trigger a replay.
  if (!desktopBridge.isConnected(req.sessionId, req.ownerId)
      && !await desktopBridge.waitForReconnect(req.sessionId, req.ownerId)) {
    return res.status(503).json({ error: "PC dictation needs a connection. Pair your Windows PC in Device Control." });
  }
  if (res.destroyed || req.aborted) return;
  try {
    const result = await desktopBridge.sendCommand(req.sessionId, PC_DICTATION_ACTION,
      { pcm: req.body.toString("base64") }, req.ownerId, req.get("X-SIA-Dictation-Connection"));
    if (result?.unavailable) {
      return res.status(503).json({ error: "No English speech recognizer is installed on the paired PC." });
    }
    if (typeof result?.text !== "string" || !Number.isFinite(result.confidence) ||
        result.confidence < 0 || result.confidence > 1 || typeof result.review !== "boolean") {
      throw new Error("Missing recognition evidence");
    }
    const text = result.text.trim();
    if (!text) return res.status(422).json({ error: "Windows didn’t catch any English speech. Please repeat the full request." });
    return res.json({ text, needsReview: needsPcTranscriptReview(result), provider: "windows" });
  } catch (error) {
    // Send only known, fixed diagnostics. A PC error can contain private data.
    const fail = (status, code, message) => res.status(status).json({
      code, error: message + " No cloud transcription was attempted.",
    });
    switch (error?.message) {
      case "Desktop connection changed before dictation.":
        return fail(409, "PC_DICTATION_CHANGED", "The PC connection changed. No audio was forwarded to the PC. Please repeat the full request.");
      case "PC dictation is busy.":
        return fail(409, "PC_DICTATION_BUSY", "Windows is transcribing another recording. Wait for it to finish, then speak again.");
      case "Windows dictation is still starting.":
        return fail(503, "PC_DICTATION_STARTING", "Windows speech is still starting. This recording expired. Wait a moment, then speak again.");
      case "Windows could not transcribe that recording in time.":
      case "Local desktop companion timed out.":
        return fail(504, "PC_DICTATION_TIMEOUT", "The PC did not return a transcript in time. No task started. Check the PC connection and speak again.");
      case "Your local SIA Desktop Companion is not connected.":
      case "Desktop companion disconnected before confirming the action. Check the result before retrying.":
        return fail(503, "PC_DICTATION_DISCONNECTED", "The PC disconnected. Wait for Device Control to show PC connected, then speak again.");
      default:
        return fail(502, "PC_DICTATION_FAILED", "PC dictation failed. Check the Windows companion and retry.");
    }
  }
});

// Transcribe browser-recorded audio for the chat and Device Control microphones.
// The browser sends raw audio bytes; provider credentials remain on the server.
app.post("/api/voice/transcribe", chatLimiter, express.raw({
  type: (req) => String(req.headers["content-type"] || "").toLowerCase().startsWith("audio/"),
  limit: "20mb",
}), async (req, res) => {
  const mimeType = String(req.headers["content-type"] || "audio/webm").split(";")[0].trim().toLowerCase();
  // Match the browser's selected recognition language when available. Keep
  // this to a validated ISO-639-1 code; both providers otherwise auto-detect.
  const transcriptionLanguage = String(req.headers["x-sia-transcription-language"] || "").toLowerCase();
  const languageCode = /^[a-z]{2}$/.test(transcriptionLanguage) ? transcriptionLanguage : "";
  const extension = mimeType.includes("ogg") ? "ogg" : mimeType.includes("mp4") || mimeType.includes("m4a") ? "m4a" : mimeType.includes("wav") ? "wav" : "webm";
  const transcription = new AbortController();
  const cancel = () => transcription.abort();
  res.once("close", cancel);
  res.set("Cache-Control", "no-store, private");
  try {
    const result = await transcribeAudio({
      buffer: req.body,
      mimeType,
      extension,
      languageCode,
      signal: transcription.signal,
    });
    if (!result.ok) {
      if (result.failures?.length) logStructuredEvent("voice.transcription", {
        requestId: req.requestId,
        action: "provider_fallback",
        status: "unavailable",
        providerFailures: summarizeTranscriptionFailures(result.failures),
      });
      return res.status(result.status || 502).json({ error: result.error });
    }
    return res.json({ text: result.text });
  } catch (err) {
    if (transcription.signal.aborted) return;
    logStructuredEvent("api.error", { requestId: req.requestId, action: "voice_transcription", status: "failed", code: err?.code || "VOICE_TRANSCRIPTION_FAILED" });
    return res.status(502).json({ error: "SIA could not reach the speech transcription service. Try again." });
  } finally {
    res.off("close", cancel);
  }
});

// Creates a one-minute pairing token for the Edge companion, scoped to this authenticated SIA session.
app.get("/api/browser-companion/status", (req, res) => {
  res.setHeader("Cache-Control", "no-store, private");
  return res.json({ ok: true, connected: browserBridge.isConnected(req.sessionId) });
});

app.post("/api/browser-companion/pair", (req, res) => {
  try {
    const sessionId = req.sessionId;
    const pairToken = browserBridge.createPairing(sessionId);
    res.setHeader("Cache-Control", "no-store, private");
    res.setHeader("Pragma", "no-cache");
    return res.json({ ok: true, sessionId, pairToken });
  } catch (err) {
    logStructuredEvent("api.error", { requestId: req.requestId, action: "browser_pair", status: "failed", code: err?.code || "BROWSER_PAIR_FAILED" });
    return res.status(500).json({ error: "Unable to create an Edge companion pairing token." });
  }
});

app.post("/api/desktop-companion/pair", (req, res) => {
  try {
    const sessionId = req.sessionId;
    const ownerId = req.ownerId || null;
    const pairingId = require("node:crypto").randomUUID();
    const pairToken = desktopBridge.createPairing(sessionId, ownerId, pairingId);
    res.setHeader("Cache-Control", "no-store, private");
    const ownerArg = ownerId ? ` ${ownerId}` : "";
    return res.json({ ok: true, sessionId, pairToken, pairingId, command: `node scripts/runDesktopCompanion.js ${req.protocol}://${req.get("host")} ${sessionId} ${pairToken}${ownerArg}` });
  } catch (err) {
    return res.status(500).json({ error: "Unable to create a local desktop pairing token." });
  }
});

app.get("/api/desktop-companion/status", (req, res) => {
  res.setHeader("Cache-Control", "no-store, private");
  return res.json({ ok: true, ...desktopBridge.connectionStatus(req.sessionId, req.ownerId) });
});

// --- Real-Time SSE Token & Reasoning Streaming Endpoint ---
app.post("/api/chat/stream", chatLimiter, express.json({ limit: LARGE_JSON_BODY_LIMIT }), withChatWork(async (req, res) => {
  const requestStartedAt = Date.now();
  let targetModel = null;
  let categoryName = "general";
  let { message, files = [], forceCategory, forceModel, conversationId, workflow } = req.body || {};
  const formSend = workflow?.id === "customer_followup" && workflow.sendNow === true;
  if (workflow) {
    try {
      const request = buildWorkflowRequest(workflow.id, workflow.values, files);
      if (formSend && request.message !== message) {
        return res.status(400).json({ error: "The recipient or message changed. Open Customer follow-up and check the fields again. Nothing was sent." });
      }
      message = request.message;
      forceCategory = request.forceCategory;
      forceModel = null;
      workflow = request.workflow;
      req.body.message = message;
    } catch (error) { return res.status(400).json({ error: error.message }); }
  }
  const messageError = validateChatMessage(message, { required: false });
  if (messageError) return res.status(messageError.status).json({ error: messageError.error });
  if (!Array.isArray(files)) return res.status(400).json({ error: "files must be an array" });
  try {
    validateProcessedFiles(files);
  } catch (error) {
    return res.status(Number.isInteger(error.statusCode) ? error.statusCode : 400).json({ error: error.message });
  }
  if (!message && (!files || files.length === 0)) {
    return res.status(400).json({ error: "message or attached file is required" });
  }

  const sessionId = req.sessionId;
  const memorySessionId = getConversationScope(req, res, conversationId);
  if (!memorySessionId) return;
  const userText = message || "(analyzing attached file)";
  if (!prepareResend(req, res, memorySessionId)) return;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  const sendEvent = (event, data) => {
    if (res.destroyed || res.writableEnded) return;
    if ((event === "done" || event === "error") && req.userMessageId) data = { ...data, ...chatMessageInfo(req) };
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const streamController = new AbortController();
  let awaitingTextReply = false;
  res.on("close", () => {
    if (!res.writableEnded) streamController.abort();
  });

  try {
    const mediaReply = files.length || workflow ? null : await prepareMediaIntent(userText, mediaProvider, req.ownerId);
    if (mediaReply) {
      const answer = mediaReply.answer;
      await appendConversationTurn(req, conversationId, memorySessionId, userText, answer, { mediaIntent: mediaReply.intent });
      sendEvent("routing", {
        category: "media_generation",
        classifiedBy: "sia_media_intent",
        model: "sia-media-studio",
        modelLabel: "🎨 SIA Media Studio",
        why: mediaReply.generated
          ? "Recognized and generated the requested free image."
          : `Recognized a ${mediaReply.intent.action} ${mediaReply.intent.kind} request and routed it to the media controls.`,
      });
      sendEvent("media_intent", mediaReply.intent);
      sendEvent("token", { content: answer });
      sendEvent("done", { ok: !mediaReply.error, answer, mediaIntent: mediaReply.intent });
      return res.end();
    }

    // Keep the recipient and message together even with a model override.
    const directWhatsAppIntent = workflow?.id === "customer_followup"
      ? { recognized: true, to: workflow.values.recipient, message: workflow.values.message }
      : files.length === 0 ? parseWhatsAppMessageRequest(userText) : { recognized: false };
    const needsWhatsAppContactLookup = directWhatsAppIntent.recognized && directWhatsAppIntent.contactResolutionRequired;
    if (needsWhatsAppContactLookup) {
      sendEvent("routing", {
        category: "device_control",
        classifiedBy: "whatsapp_intent",
        model: "whatsapp-contact",
        modelLabel: "WhatsApp contact lookup",
        why: "Checking the recipient in the existing WhatsApp tab.",
      });
      sendEvent("token", { content: "Checking the contact in your existing WhatsApp tab…" });
    }
    const whatsAppRequest = workflow?.id === "customer_followup"
      ? directWhatsAppIntent
      : files.length ? { recognized: false } : await resolveWhatsAppMessageRequest(userText, sessionId, memorySessionId);
    if (files.length === 0 && whatsAppRequest.recognized) {
      const submission = prepareWhatsAppSubmission(sessionId, req.body, userText, whatsAppRequest, { formSend });
      if (submission.duplicate) {
        sendEvent("error", submission.duplicate);
        return res.end();
      }
      if (!needsWhatsAppContactLookup) sendEvent("routing", whatsAppRouting(submission));
      const snapshot = await deviceAgent.startTask({
        sessionId,
        chatScope: memorySessionId,
        ownerId: req.ownerId,
        instruction: userText,
        requestId: req.requestId,
        ...submission,
      });
      const awaitingApproval = snapshot.status === "awaiting_confirmation" && snapshot.pendingConfirmation;
      const answer = awaitingApproval
        ? `Review the WhatsApp recipient and message below, then approve to send it.`
        : snapshot.finalAnswer || "The WhatsApp task ended without a confirmed result.";
      if (awaitingApproval) {
        await appendConversationMessage(req, conversationId, memorySessionId, "user", userText);
      } else {
        await appendConversationTurn(req, conversationId, memorySessionId, userText, answer);
      }
      sendEvent("token", { content: answer });
      sendEvent("steps", {
        steps: snapshot.log,
        taskId: snapshot.taskId,
        pendingConfirmation: snapshot.pendingConfirmation,
      });
      sendEvent("done", {
        ok: snapshot.status === "done",
        answer,
        awaitingConfirmation: Boolean(awaitingApproval),
      });
      return res.end();
    }

    // 1. Autonomous Multi-Step Goal Planner (Auto-DAG)
    const automaticRoutingRequest = isAutomaticRoutingRequest({ forceModel, forceCategory });
    if (files.length === 0 && shouldAttemptFastDispatch({ forceModel, forceCategory })) {
      if (!workflow && goalPlanner.isCompoundGoal(userText)) {
        const dag = goalPlanner.decompose(userText);
        sendEvent("routing", {
          category: "autonomous_dag",
          classifiedBy: "goal_planner",
          model: "auto-dag-engine",
          modelLabel: "🌐 Autonomous Goal Planner (Auto-DAG)",
          why: `Decomposed multi-step goal into ${dag.totalSteps} sequential sub-tasks.`,
        });
        sendEvent("dag_init", dag);

        const executionReport = await goalPlanner.executeDAG(dag, {
          sessionId,
          chatScope: memorySessionId,
          ownerId: req.ownerId,
          onStepUpdate: (step) => sendEvent("dag_step", step),
        });

        if (executionReport.awaitingConfirmation) {
          await appendConversationMessage(req, conversationId, memorySessionId, "user", userText);
        } else {
          await appendConversationTurn(req, conversationId, memorySessionId, userText, executionReport.summary);
        }

        sendEvent("token", { content: executionReport.summary });
        if (executionReport.awaitingConfirmation) {
          sendEvent("steps", {
            steps: executionReport.awaitingConfirmation.pendingConfirmation ? [
              { type: "confirmation_needed", action: executionReport.awaitingConfirmation.pendingConfirmation.action, params: executionReport.awaitingConfirmation.pendingConfirmation.params },
            ] : [],
            taskId: executionReport.awaitingConfirmation.taskId,
            pendingConfirmation: executionReport.awaitingConfirmation.pendingConfirmation,
          });
        }
        sendEvent("dag_complete", executionReport);
        sendEvent("done", {
          ok: executionReport.completed,
          awaitingConfirmation: Boolean(executionReport.awaitingConfirmation),
          answer: executionReport.summary,
          dag: executionReport,
        });
        return res.end();
      }

      // 1B. Direct dispatch for supported safe actions
      const fastResult = await tryFastDispatch(userText, {
        sessionId, ownerId: req.ownerId,
        playbackHistory: !workflow && !req.editedMessageId && playbackHistory(memorySessionId),
        onPcWait: () => sendEvent("device_wait", { target: "pc" }),
      });
      if (fastResult.matched) {
        // One-off controls and status reports belong in the transcript.
        // Avoid a second model request to infer personal facts from them.
        await appendConversationTurn(req, conversationId, memorySessionId, userText, fastResult.answer, { extractKnowledge: false });

        sendEvent("routing", {
          category: "device_control",
          classifiedBy: "fast_dispatcher",
          model: "direct-dispatch",
          modelLabel: "⚡ Direct Dispatcher",
          why: "Matched a deterministic command and dispatched it directly; elapsed time varies by action and device.",
        });
        sendEvent("token", { content: fastResult.answer });
        sendEvent("steps", { steps: fastResult.steps });
        sendEvent("done", { ok: fastResult.ok !== false, answer: fastResult.answer });
        return res.end();
      }

      // Never let an old cached answer shadow a real device action.
      if (automaticRoutingRequest && !workflow && !fastResult.deferredForApproval) {
        const direct = await directChatAnswer(req, conversationId, memorySessionId, userText);
        if (direct) {
          sendEvent("routing", direct.routing);
          sendEvent("token", { content: direct.answer });
          sendEvent("done", { ok: true, answer: direct.answer, model: direct.routing.model });
          return res.end();
        }
        const cached = semanticCache.get(userText, { scope: memorySessionId });
        if (cached) {
          await appendConversationTurn(req, conversationId, memorySessionId, userText, cached.answer);

          sendEvent("routing", cached.routing || {
            category: "cached",
            classifiedBy: "semantic_lru_cache",
            model: "in-memory-lru",
            modelLabel: "⚡ In-Memory Semantic Cache",
            why: `Reused a prior answer (${cached.matchType} match); no model-provider request was made for this reply.`,
          });
          sendEvent("token", { content: cached.answer });
          sendEvent("steps", { steps: cached.steps || [] });
          sendEvent("done", { ok: true, answer: cached.answer, fromCache: true });
          return res.end();
        }
      }
    }

    // Dashboard requests over uploaded tables can be answered with exact,
    // deterministic calculations. This avoids an exhausted or slow model
    // provider and keeps ordinary spreadsheet questions on normal routing.
    if (!workflow && !forceModel && (!forceCategory || forceCategory === "data")) {
      const dashboardAnswer = buildSpreadsheetDashboard(userText, files);
      if (dashboardAnswer) {
        await appendConversationTurn(req, conversationId, memorySessionId, userText, dashboardAnswer);
        sendEvent("routing", {
          category: "data",
          classifiedBy: "deterministic_spreadsheet_dashboard",
          model: "sia-spreadsheet-dashboard",
          modelLabel: "📊 SIA Spreadsheet Dashboard",
          why: "Computed sales metrics directly from the attached table; no AI provider request was needed.",
        });
        sendEvent("token", { content: dashboardAnswer });
        sendEvent("done", { ok: true, answer: dashboardAnswer });
        return res.end();
      }
    }

    await refreshAccountTier();
    const freeTier = isFreeTierAccount();

    // 1D. Super-Blend Multi-Model Fusion when explicitly selected
    if (!forceModel && forceCategory === "super_blend") {
      sendEvent("routing", {
        category: "super_blend",
        classifiedBy: "multi_model_fusion",
        model: "multi-model-fusion",
        modelLabel: "⚡ Super-Blend Fusion (Multi-Model Synthesis)",
        why: "Running top specialized AI models in parallel and fusing their strongest outputs.",
      });
      const persistedHistory = chatContext(req, memorySessionId, userText);
      const blend = await runSuperBlend({
        message: userText,
        files,
        history: persistedHistory,
        requestId: req.requestId,
      });
      await appendConversationTurn(req, conversationId, memorySessionId, userText, blend.masterAnswer);
      if (blend.synthesisUnavailable) {
        sendEvent("routing", { category: "super_blend", modelLabel: "Super-Blend · Separate replies" });
      }
      sendEvent("token", { content: blend.masterAnswer });
      sendEvent("done", {
        ok: true,
        answer: blend.masterAnswer,
        perspectives: blend.perspectives,
        model: blend.synthesisModel,
      });
      return res.end();
    }

    // 2. Resolve Model and Category
    let modelLabel = null;
    let classifiedBy = "available_model_catalog";
    let why = "Auto-selected a model using task fit, available capabilities, account tier, and recent provider health; availability can still vary.";

    const hasImages = files.some((f) => f.kind === "image");
    const hasTabularFiles = files.some((f) => f.kind === "tabular");

    if (forceModel) {
      targetModel = forceModel;
      const catEntry = getModelByIdSync(forceModel);
      modelLabel = catEntry ? catEntry.name : forceModel;
      categoryName = catEntry?.category || "custom";
      classifiedBy = "user_override";
      why = `Manually selected model: ${modelLabel}`;
    } else if (hasImages) {
      const visionEntry = getModelForCategory("vision", { freeTier });
      targetModel = visionEntry.model;
      modelLabel = visionEntry.label;
      categoryName = "vision";
      classifiedBy = "multimodal_detector";
      why = `Attached image routed to ${visionEntry.label} for multimodal vision analysis.`;
    } else if (forceCategory && MODEL_REGISTRY[forceCategory] && forceCategory !== "device_control") {
      const entry = getModelForCategory(forceCategory, { freeTier });
      targetModel = entry.model;
      modelLabel = entry.label;
      categoryName = forceCategory;
      classifiedBy = "category_override";
      why = entry.why;
    } else if (hasTabularFiles) {
      const dataEntry = getModelForCategory("data", { freeTier });
      targetModel = dataEntry.model;
      modelLabel = dataEntry.label;
      categoryName = "data";
      classifiedBy = "tabular_attachment";
      why = `Attached CSV/TSV routed to ${dataEntry.label} for structured-data analysis.`;
    } else {
      const classification = forceCategory === "device_control"
        ? { category: "device_control", method: "user_override" }
        : await classify(userText);
      if (classification.category === "device_control") {
        const deviceEntry = getModelForCategory("device_control", { freeTier });
        // Device control execution
        sendEvent("routing", {
          category: "device_control",
          classifiedBy: classification.method,
          model: deviceEntry.model,
          modelLabel: `${deviceEntry.label} (device agent)`,
          why: "Instruction required real system/app actions — executing agent tool loop.",
        });

        const snapshot = await deviceAgent.startTask({
          sessionId,
          chatScope: memorySessionId,
          ownerId: req.ownerId,
          instruction: userText,
          shoppingWorkflow: workflow?.id === "shopping_compare" ? { product: workflow.values.product, market: workflow.values.market } : null,
          requestId: req.requestId,
          onStep: (entry) => {
            sendEvent("agent_step", entry);
          },
        });

        const awaitingApproval = snapshot.status === "awaiting_confirmation" && snapshot.pendingConfirmation;
        const taskReply = awaitingApproval
          ? `I need your approval to ${snapshot.pendingConfirmation.action.replace(/_/g, " ")} before I continue.`
          : snapshot.finalAnswer || "The task ended without a confirmed result.";
        if (awaitingApproval) {
          await appendConversationMessage(req, conversationId, memorySessionId, "user", userText);
        } else {
          await appendConversationTurn(req, conversationId, memorySessionId, userText, taskReply);
        }

        sendEvent("token", { content: taskReply });
        sendEvent("steps", {
          steps: snapshot.log,
          taskId: snapshot.taskId,
          pendingConfirmation: snapshot.pendingConfirmation,
        });
        sendEvent("done", {
          ok: snapshot.status === "done",
          answer: taskReply,
          awaitingConfirmation: Boolean(awaitingApproval),
        });
        return res.end();
      }

      const bestMatch = matchBestModelFrom300(userText, { freeTierOnly: freeTier });
      targetModel = bestMatch.model;
      modelLabel = bestMatch.modelLabel;
      categoryName = bestMatch.category;
      classifiedBy = "available_model_catalog";
      why = bestMatch.why;
    }

    sendEvent("routing", {
      category: categoryName,
      classifiedBy,
      model: targetModel,
      modelLabel,
      why,
    });

    const persistedHistory = chatContext(req, memorySessionId, userText);
    const multimodalUserContent = formatMultimodalMessage(userText, files);

    const messages = [
      { role: "system", content: siaIdentity.systemPrompt() },
      ...persistedHistory,
      { role: "user", content: multimodalUserContent },
    ];
    const localModelAvailable = desktopBridge.isConnected(req.sessionId, req.ownerId)
      && messages.every((item) => item.content === null || typeof item.content === "string");

    awaitingTextReply = true;
    const streamResult = await streamOpenRouterCompletion({
      model: targetModel,
      messages,
      strictModel: Boolean(forceModel),
      signal: streamController.signal,
      localFallback: localModelAvailable
        ? ({ messages: localMessages, max_tokens, temperature }) => desktopBridge.sendCommand(req.sessionId, "local_model_infer", {
          messages: localMessages,
          max_tokens,
          temperature,
        }, req.ownerId)
        : null,
      onChunk: ({ type, content, done, model }) => {
        // The final callback also contains the complete answer. Sending it
        // as a delta would speak it a second time before the UI reconciles.
        if (type === "token" && content) {
          sendEvent("token", { content });
        }
        if (done) {
          const localModel = typeof model === "string" && model.startsWith("ollama/");
          sendEvent("stream_done", {
            model,
            modelLabel: localModel ? `Local Ollama · ${model.slice("ollama/".length)}` : model,
          });
        }
      },
    });

    awaitingTextReply = false;
    logModelCompletion({
      requestId: req.requestId,
      category: categoryName,
      model: streamResult.model || targetModel,
      durationMs: Math.max(0, Date.now() - requestStartedAt),
      usage: streamResult.usage,
    });

    const finalAnswer = streamResult.answer || "";
    await appendConversationTurn(req, conversationId, memorySessionId, userText, finalAnswer);

    // Populate Semantic LRU Cache for repeat recall
    if (files.length === 0 && finalAnswer && isAutomaticRoutingRequest({ forceModel, forceCategory })) {
      semanticCache.set(userText, {
        answer: finalAnswer,
        routing: {
          category: categoryName,
          classifiedBy,
          model: streamResult.model || targetModel,
          modelLabel,
          why,
        },
      }, { scope: memorySessionId });
    }

    sendEvent("done", {
      ok: true,
      answer: finalAnswer,
      model: streamResult.model || targetModel,
    });
    res.end();
  } catch (err) {
    if (awaitingTextReply && (streamController.signal.aborted || ["INCOMPLETE_STREAM", "AI_RESPONSE_TRUNCATED", "AI_RESPONSE_FILTERED"].includes(err?.code))) {
      // Preserve the prompt and an explicit interruption, never partial tokens.
      const notice = streamController.signal.aborted
        ? "The chat disconnected before SIA finished this reply. Please retry."
        : getChatError(err).message;
      await appendConversationTurn(req, conversationId, memorySessionId, userText, notice);
    }
    if (streamController.signal.aborted) return;
    const chatError = getChatError(err);
    logModelCompletion({
      requestId: req.requestId,
      category: categoryName,
      model: targetModel,
      durationMs: Math.max(0, Date.now() - requestStartedAt),
      outcome: "error",
      errorCode: chatError.code,
    });
    sendEvent("error", { error: chatError.message, code: chatError.code });
    res.end();
  }
}));

// --- Council of AI Consensus Endpoint ---
app.post("/api/chat/consensus", chatLimiter, express.json({ limit: LARGE_JSON_BODY_LIMIT }), withChatWork(async (req, res) => {
  let { message, files = [], conversationId, workflow } = req.body || {};
  if (workflow) {
    try {
      const request = buildWorkflowRequest(workflow.id, workflow.values, files);
      if (request.action) return res.status(400).json({ error: "Start this action through the workflow's task route, not Council." });
      message = request.message;
      req.body.message = message;
    } catch (error) { return res.status(400).json({ error: error.message }); }
  }
  const messageError = validateChatMessage(message, { required: false });
  if (messageError) return res.status(messageError.status).json({ error: messageError.error });
  try { validateProcessedFiles(files); }
  catch (error) { return res.status(error.statusCode || 400).json({ error: error.message }); }
  if (!message?.trim() && !files.length) return res.status(400).json({ error: "message or attached file is required" });
  const userText = message || "Analyze the attached files.";

  const sessionId = req.sessionId;
  const memorySessionId = getConversationScope(req, res, conversationId);
  if (!memorySessionId) return;

  try {
    if (!prepareResend(req, res, memorySessionId)) return;
    const mediaReply = files.length ? null : await prepareMediaIntent(userText, mediaProvider, req.ownerId);
    if (mediaReply) {
      await appendConversationTurn(req, conversationId, memorySessionId, message, mediaReply.answer, { mediaIntent: mediaReply.intent });
      return res.json({
        ok: !mediaReply.error,
        answer: mediaReply.answer,
        ...chatMessageInfo(req),
        mediaIntent: mediaReply.intent,
        routing: {
          category: "media_generation",
          classifiedBy: "sia_media_intent",
          model: "sia-media-studio",
          modelLabel: "🎨 SIA Media Studio",
          why: mediaReply.generated
            ? "Recognized and generated the requested free image."
            : "Routed the media request to SIA Media Studio instead of the text model council.",
        },
      });
    }
    const persistedHistory = chatContext(req, memorySessionId, userText);
    const result = await runCouncilConsensus({ message: userText, files, history: persistedHistory, requestId: req.requestId });

    const attachmentNote = files.length ? "\n[Attached: " + files.map(file => file.name).join(", ") + "]" : "";
    await appendConversationTurn(req, conversationId, memorySessionId, userText + attachmentNote, result.masterAnswer);

    const modelNames = result.reportedModels.join(", ");
    res.json({
      ok: true,
      answer: result.masterAnswer,
      ...chatMessageInfo(req),
      perspectives: result.perspectives,
      ...(result.synthesisUnavailable ? { synthesisUnavailable: true } : {}),
      consensusCount: result.consensusCount,
      perspectiveCount: result.perspectiveCount,
      reportedModels: result.reportedModels,
      totalLatencyMs: result.totalLatencyMs,
      routing: {
        category: "consensus",
        model: result.synthesisModel,
        modelLabel: `🏛️ Council · ${result.perspectiveCount} ${result.perspectiveCount === 1 ? "reply" : "replies"} (${result.totalLatencyMs}ms)`,
        why: `Returned replies used these reported model identifiers: ${modelNames}. Fallbacks may share a model; routing identifiers do not establish independent underlying models.`,
      },
    });
  } catch (err) {
    logStructuredEvent("api.error", { requestId: req.requestId, action: "council_consensus", status: "failed", code: err?.code || "COUNCIL_FAILED" });
    res.status(502).json({ error: "SIA could not complete the multi-model response. Check the provider connection and try again." });
  }
}));

// --- Multimodal File Processing Endpoint ---
app.post("/api/files/process", chatLimiter, express.json({ limit: LARGE_JSON_BODY_LIMIT }), async (req, res) => {
  const { name, type, dataUrl, textContent } = req.body || {};
  if (!name) {
    return res.status(400).json({ error: "File name is required" });
  }

  try {
    const processed = await processUploadedFile({ name, type, dataUrl, textContent });
    if (processed.kind === "unsupported") {
      return res.status(415).json({ error: `Unsupported file type: ${name}` });
    }
    res.json({ ok: true, file: processed });
  } catch (err) {
    res.status(Number.isInteger(err.statusCode) ? err.statusCode : 500).json({ error: err.message });
  }
});

// --- Knowledge Graph Memory Endpoints ---
app.get("/api/memory/export", (req, res) => {
  try {
    const conversationBackups = conversations.list(req.memoryId).map((conversation) => {
      const memorySessionId = conversations.resolveSessionId(req.memoryId, conversation.id);
      return {
        conversation,
        state: brain.readState(memorySessionId, { forExport: true }),
        messages: brain.exportHistory(memorySessionId),
      };
    });
    const backup = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      sessionId: req.memoryId,
      knowledge: knowledgeGraph.readKnowledge(req.memoryId),
      conversations: conversationBackups,
    };
    if (!backup.knowledge || typeof backup.knowledge !== "object" || Array.isArray(backup.knowledge)) {
      throw new Error("Invalid knowledge file.");
    }
    const date = backup.exportedAt.slice(0, 10);
    res.set("Cache-Control", "no-store, private");
    res.set("Content-Type", "application/json; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="sia-memory-backup-${date}.json"`);
    res.send(JSON.stringify(backup, null, 2));
  } catch (error) {
    logStructuredEvent("api.error", { requestId: req.requestId, action: "memory_export", status: "failed", code: error?.code || "MEMORY_EXPORT_FAILED" });
    res.status(500).json({ error: "Could not create the SIA memory backup." });
  }
});

app.get("/api/memory/knowledge", (req, res) => {
  const scope = getConversationScope(req, res, req.query.conversationId);
  if (!scope) return;
  res.set("Cache-Control", "no-store, private");
  const knowledge = knowledgeGraph.readKnowledge(req.memoryId);
  res.json({ ok: true, knowledge, taskPlaybook: brain.getTaskPlaybook(scope) });
});

app.post("/api/memory/knowledge", (req, res) => {
  const { category, key, value } = req.body || {};
  if (!value) {
    return res.status(400).json({ error: "value is required" });
  }
  const updated = knowledgeGraph.addFact(req.memoryId, category, key, value);
  res.json({ ok: true, knowledge: updated });
});

app.delete("/api/memory/knowledge/:factId", (req, res) => {
  const updated = knowledgeGraph.deleteFact(req.memoryId, req.params.factId);
  res.json({ ok: true, knowledge: updated });
});

// --- MCP Server Management Endpoints ---
app.get("/api/mcp/servers", async (req, res) => {
  const config = mcpClient.getMcpConfig();
  const activeTools = await mcpClient.refreshActiveTools();
  res.json({
    ok: true,
    servers: (config.servers || []).map(mcpClient.publicServer),
    serverStatuses: mcpClient.getServerStatuses(),
    activeTools,
  });
});

app.post("/api/mcp/servers", async (req, res) => {
  const { server } = req.body || {};
  if (!server || !server.name) {
    return res.status(400).json({ error: "Valid server object is required" });
  }
  try {
    const config = mcpClient.getMcpConfig();
    const servers = [...(config.servers || [])];
    const existingIndex = servers.findIndex((item) => item.name === server.name);
    if (existingIndex >= 0) servers[existingIndex] = { ...servers[existingIndex], ...server };
    else servers.push(server);
    const saved = mcpClient.saveMcpConfig({ servers });
    const activeTools = await mcpClient.refreshActiveTools();
    return res.json({
      ok: true,
      config: { servers: saved.servers.map(mcpClient.publicServer) },
      serverStatuses: mcpClient.getServerStatuses(),
      activeTools,
      message: activeTools.length ? `Connected; discovered ${activeTools.length} MCP tool(s).` : "Saved, but no enabled MCP tools were discovered. Check the endpoint and credentials.",
    });
  } catch (error) {
    return res.status(400).json({ error: error.message || "Invalid MCP server configuration." });
  }
});

// Main chat endpoint (Legacy REST fallback)
app.post("/api/chat", chatLimiter, express.json({ limit: LARGE_JSON_BODY_LIMIT }), withChatWork(async (req, res) => {
  const { message, forceCategory, forceModel, conversationId } = req.body || {};
  const messageError = validateChatMessage(message);
  if (messageError) return res.status(messageError.status).json({ error: messageError.error });

  const sessionId = req.sessionId;
  const memorySessionId = getConversationScope(req, res, conversationId);
  if (!memorySessionId) return;

  try {
    if (!prepareResend(req, res, memorySessionId)) return;

    const mediaReply = await prepareMediaIntent(message, mediaProvider, req.ownerId);
    if (mediaReply) {
      await appendConversationTurn(req, conversationId, memorySessionId, message, mediaReply.answer, { mediaIntent: mediaReply.intent });
      return res.json({
        ok: !mediaReply.error,
        answer: mediaReply.answer,
        ...chatMessageInfo(req),
        mediaIntent: mediaReply.intent,
        routing: {
          category: "media_generation",
          classifiedBy: "sia_media_intent",
          model: "sia-media-studio",
          modelLabel: "🎨 SIA Media Studio",
          why: mediaReply.generated
            ? "Recognized and generated the requested free image."
            : "Recognized the media request and routed it to the media controls.",
        },
      });
    }

    // 1. Try goal planning and deterministic dispatch before model inference.
    const automaticRoutingRequest = isAutomaticRoutingRequest({ forceModel, forceCategory });
    const whatsAppRequest = await resolveWhatsAppMessageRequest(message, sessionId, memorySessionId);
    if (whatsAppRequest.recognized) {
      const submission = prepareWhatsAppSubmission(sessionId, req.body, message, whatsAppRequest);
      if (submission.duplicate) return res.status(409).json(submission.duplicate);
      const snapshot = await deviceAgent.startTask({
        sessionId,
        chatScope: memorySessionId,
        ownerId: req.ownerId,
        instruction: message,
        requestId: req.requestId,
        ...submission,
      });
      const awaitingApproval = snapshot.status === "awaiting_confirmation" && snapshot.pendingConfirmation;
      const answer = awaitingApproval
        ? "Review the WhatsApp recipient and message below, then approve to send it."
        : snapshot.finalAnswer || "The WhatsApp task ended without a confirmed result.";
      if (awaitingApproval) {
        await appendConversationMessage(req, conversationId, memorySessionId, "user", message);
      } else {
        await appendConversationTurn(req, conversationId, memorySessionId, message, answer);
      }
      return res.json({
        answer,
        ...chatMessageInfo(req),
        awaitingConfirmation: Boolean(awaitingApproval),
        routing: whatsAppRouting(submission),
        steps: snapshot.log,
        taskId: snapshot.taskId,
        pendingConfirmation: snapshot.pendingConfirmation,
      });
    }
    if (shouldAttemptFastDispatch({ forceModel, forceCategory }) && goalPlanner.isCompoundGoal(message)) {
        const dag = goalPlanner.decompose(message);
        const executionReport = await goalPlanner.executeDAG(dag, { sessionId, ownerId: req.ownerId, chatScope: memorySessionId });
        if (executionReport.awaitingConfirmation) {
          await appendConversationMessage(req, conversationId, memorySessionId, "user", message);
        } else {
          await appendConversationTurn(req, conversationId, memorySessionId, message, executionReport.summary);
        }
        return res.json({
          ...chatMessageInfo(req),
          ok: executionReport.completed,
          awaitingConfirmation: Boolean(executionReport.awaitingConfirmation),
          answer: executionReport.summary,
          routing: {
            category: "autonomous_dag",
            classifiedBy: "goal_planner",
            model: "auto-dag-engine",
            modelLabel: "🌐 Autonomous Goal Planner (Auto-DAG)",
            why: `Decomposed multi-step goal into ${dag.totalSteps} sequential sub-tasks.`,
          },
          dag: executionReport,
          taskId: executionReport.awaitingConfirmation?.taskId || null,
          pendingConfirmation: executionReport.awaitingConfirmation?.pendingConfirmation || null,
        });
    }

    if (shouldAttemptFastDispatch({ forceModel, forceCategory })) {
      const fastResult = await tryFastDispatch(message, { sessionId, ownerId: req.ownerId,
        playbackHistory: !req.editedMessageId && playbackHistory(memorySessionId) });
      if (fastResult.matched) {
        await appendConversationTurn(req, conversationId, memorySessionId, message, fastResult.answer, { extractKnowledge: false });
        return res.json({
          ...chatMessageInfo(req),
          ok: fastResult.ok !== false,
          answer: fastResult.answer,
          routing: {
            category: "device_control",
            classifiedBy: "fast_dispatcher",
            model: "direct-dispatch",
          modelLabel: "⚡ Direct Dispatcher",
            why: "Matched a deterministic command and dispatched it directly; elapsed time varies by action and device.",
          },
          steps: fastResult.steps,
        });
      }
    }

    if (automaticRoutingRequest) {
      const direct = await directChatAnswer(req, conversationId, memorySessionId, message);
      if (direct) return res.json({ ...direct, ...chatMessageInfo(req) });
      const cached = semanticCache.get(message, { scope: memorySessionId });
      if (cached) {
        await appendConversationTurn(req, conversationId, memorySessionId, message, cached.answer);
        return res.json({ ...cached, cached: true, ...chatMessageInfo(req) });
      }
    }

    const autoClassification = await classify(message);
    const isDevice = autoClassification.category === "device_control";

    const classification = isDevice
      ? autoClassification
      : (forceCategory && forceCategory !== "auto" && forceCategory !== "auto_300")
        ? { category: forceCategory, method: "manual" }
        : autoClassification;

    let result;

    if (classification.category === "device_control") {
      // Direct device-control task execution
      const snapshot = await deviceAgent.startTask({ sessionId, ownerId: req.ownerId, instruction: message, requestId: req.requestId, chatScope: memorySessionId });
      const deviceEntry = getModelForCategory("device_control", { freeTier: isFreeTierAccount() });
      const awaitingConfirmation = snapshot.status === "awaiting_confirmation" && snapshot.pendingConfirmation;
      result = {
        ok: snapshot.status === "done",
        awaitingConfirmation: Boolean(awaitingConfirmation),
        answer: awaitingConfirmation
          ? `I need your approval to ${snapshot.pendingConfirmation.action.replace(/_/g, " ")} before I continue.`
          : snapshot.finalAnswer || (snapshot.status === "done"
          ? "The device action completed successfully."
          : "The device task ended without confirmed completion."),
        routing: {
          category: "device_control",
          classifiedBy: classification.method,
          model: deviceEntry.model,
          modelLabel: `${deviceEntry.label} (device agent)`,
          why: "Message required an actual device action, not just a reply — routed to the device-control agent loop.",
        },
        steps: snapshot.log,
        taskId: snapshot.taskId,
        pendingConfirmation: snapshot.pendingConfirmation || null,
      };
    } else {
      result = await route({
        message,
        history: chatContext(req, memorySessionId, message),
        classification,
        forceCategory: forceCategory || null,
        forceModel,
        requestId: req.requestId,
        sessionId: req.sessionId,
        ownerId: req.ownerId,
      });
    }

    if (result.awaitingConfirmation) {
      await appendConversationMessage(req, conversationId, memorySessionId, "user", message);
    } else {
      await appendConversationTurn(req, conversationId, memorySessionId, message, result.answer);
    }

    // Save to Semantic LRU Cache for future repeat recall
    if (isAutomaticRoutingRequest({ forceModel, forceCategory }) && !result.awaitingConfirmation) {
      semanticCache.set(message, result, { scope: memorySessionId });
    }

    res.json({ ...result, ...chatMessageInfo(req) });
  } catch (err) {
    logStructuredEvent("api.error", { requestId: req.requestId, action: "chat", status: "failed", code: err?.code || "CHAT_FAILED" });
    brain.logBlocker(memorySessionId, "Chat request failed; see sanitized server event.");
    const chatError = getChatError(err);
    res.status(chatError.status).json({ error: chatError.message, code: chatError.code });
  }
}));

// Restores this session's chat on page load
app.get("/api/history", (req, res) => {
  res.set("Cache-Control", "no-store, private");
  const memorySessionId = getConversationScope(req, res, req.query.conversationId);
  if (!memorySessionId) return;
  if (req.query.activity === "1") return res.json({ inProgress: writingChats.has(memorySessionId) });
  res.json(historyPage(req.sessionId, memorySessionId, req.query));
});

function historyPage(sessionId, memorySessionId, { before, limit } = {}) {
  const state = brain.readState(memorySessionId);
  const page = brain.readHistory(memorySessionId, { before, limit });
  const editableMessageIds = new Set(state.recent_messages.filter((message) => message.role === "user").map((message) => message.id));
  return {
    ...page,
    inProgress: writingChats.has(memorySessionId),
    pendingApprovals: before ? [] : deviceTasks.pendingForChat(sessionId, memorySessionId),
    messages: page.messages.map((message) => ({ ...message, editable: editableMessageIds.has(message.id) })),
    summary: state.chat_summary,
    current_task: state.current_task,
  };
}

app.post("/api/conversations/:conversationId/edit", withChatWork(async (req, res) => {
  const memorySessionId = getConversationScope(req, res, req.params.conversationId);
  if (!memorySessionId) return;
  const messageId = typeof req.body?.messageId === "string" ? req.body.messageId : "";
  const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
  if (!/^[a-f0-9-]{36}$/i.test(messageId)) return res.status(400).json({ error: "A valid message id is required." });
  if (!content || content.length > 120000) return res.status(400).json({ error: "The edited message must contain 1 to 120000 characters." });

  try {
    const { message, previousFirstPrompt } = brain.replaceRecentUserMessage(memorySessionId, messageId, content);
    clearWhatsAppClarification(req.sessionId, memorySessionId);
    for (const id of deviceTasks.forgetChat(req.sessionId, memorySessionId)) goalPlanner.pendingPlans.delete(id);
    semanticCache.clearScope(memorySessionId);
    conversations.touch(req.memoryId, req.params.conversationId, "user", content, { previousFirstPrompt });
    await memoryPersistence.flush();
    res.set("Cache-Control", "no-store, private");
    return res.json({ ok: true, message });
  } catch (error) {
    if (error.code === "RECENT_MESSAGE_NOT_EDITABLE") return res.status(409).json({ error: error.message });
    if (error.code === "MESSAGE_NOT_FOUND") return res.status(404).json({ error: error.message });
    logStructuredEvent("api.error", { requestId: req.requestId, action: "conversation_edit", status: "failed", code: error?.code || "CONVERSATION_EDIT_FAILED" });
    return res.status(500).json({ error: "Could not edit this chat message." });
  }
}));

app.delete("/api/memory/context", withChatWork(async (req, res) => {
  const memorySessionId = getConversationScope(req, res, req.query.conversationId);
  if (!memorySessionId) return;
  try {
    const state = await brain.forgetConversationContext(memorySessionId);
    clearWhatsAppClarification(req.sessionId, memorySessionId);
    semanticCache.clearScope(memorySessionId);
    await memoryPersistence.flush();
    res.set("Cache-Control", "no-store, private");
    res.json({ ok: true, forgottenBefore: state.memory_forget_before });
  } catch (error) {
    logStructuredEvent("api.error", { requestId: req.requestId, action: "forget_context", status: "failed", code: error?.code || "FORGET_CONTEXT_FAILED" });
    res.status(500).json({ error: "Could not clear this conversation's recalled context." });
  }
}));

// Brain state
app.get("/api/brain", (req, res) => {
  const scope = getConversationScope(req, res, req.query.conversationId);
  if (!scope) return;
  res.set("Cache-Control", "no-store, private");
  res.json(brain.readState(scope));
});

// --- Device Control ---
// Lists available actions so the client can show what Sia can do.
app.get("/api/device/actions", (req, res) => {
  const list = Object.entries(ACTIONS).map(([name, def]) => ({
    name,
    description: def.description,
    risk: def.risk,
  }));
  res.json({ actions: list });
});

// Starts a new device-control loop task from a natural-language instruction.
app.post("/api/device/command", deviceLimiter, withChatWork(async (req, res) => {
  const { instruction, background = false, conversationId } = req.body || {};
  if (!instruction || typeof instruction !== "string") {
    return res.status(400).json({ error: "instruction (string) is required" });
  }
  if (instruction.length > 2000) {
    return res.status(400).json({ error: "instruction is too long (max 2000 characters)" });
  }

  try {
    const conversationScope = conversationId
      ? getConversationScope(req, res, conversationId)
      : null;
    if (conversationId && !conversationScope) return;

    // Foreground callers need the same history and approval scope as the
    // background panel. Legacy commands without a chat stay ephemeral.
    const finishCommand = async (snapshot, { extractKnowledge = true } = {}) => {
      if (conversationScope) {
        const task = deviceTasks.getTask(snapshot.taskId, req.sessionId);
        if (task) task.conversationId = conversationId;
        if (snapshot.status !== "awaiting_confirmation" && snapshot.finalAnswer) {
          await appendConversationTurn(req, conversationId, conversationScope, instruction, snapshot.finalAnswer, {
            mediaIntent: snapshot.mediaIntent, extractKnowledge,
          });
        } else {
          await appendConversationMessage(req, conversationId, conversationScope, "user", instruction);
        }
        return res.json({ ...snapshot, conversationId, ...chatMessageInfo(req) });
      }
      return res.json(snapshot);
    };

    // Media requests typed or spoken from the Device Control panel must be
    // routed to Media Studio instead of being sent to the computer-action agent.
    const mediaSnapshot = await dispatchDeviceMediaIntent(instruction, {
      mediaProvider,
      ownerId: req.ownerId,
    });
    if (mediaSnapshot) {
      return await finishCommand(mediaSnapshot);
    }

    // Messaging is one user action even when the request contains
    // conjunctions that could otherwise make the goal planner split it.
    const whatsAppRequest = await resolveWhatsAppMessageRequest(instruction, req.sessionId, conversationScope);
    if (whatsAppRequest.recognized) {
      const submission = prepareWhatsAppSubmission(req.sessionId, req.body, instruction, whatsAppRequest);
      if (submission.duplicate) return res.status(409).json(submission.duplicate);
      if (background === true) {
        const chatScope = conversationScope;
        const task = deviceTasks.createTask(req.sessionId, instruction, req.ownerId);
        task.requestId = req.requestId;
        task.clientTurnId = req.body.clientTurnId;
        task.chatScope = chatScope;
        task.conversationId = conversationId || null;
        scheduleDeviceWork(req, task, async () => {
          try {
            if (conversationId) await persistDeviceTaskMessage(task, "user", instruction);
            await deviceAgent.startTask({
              sessionId: req.sessionId,
              chatScope,
              ownerId: req.ownerId,
              instruction,
              requestId: req.requestId,
              existingTask: task,
              ...submission,
            });
            if (task.status === "done" || task.status === "error") {
              await persistDeviceTaskMessage(task, "assistant", task.finalAnswer);
            }
          } catch {
            markBackgroundTaskFailure(task, "SIA could not prepare the WhatsApp task. Check the companion connection, then try again.");
            try { await persistDeviceTaskMessage(task, "assistant", task.finalAnswer); } catch { /* Keep the task failure visible. */ }
          }
        });
        return res.json(await initialDeviceSnapshot(req, task));
      }

      const snapshot = await deviceAgent.startTask({
        sessionId: req.sessionId,
        chatScope: conversationScope,
        ownerId: req.ownerId,
        instruction,
        requestId: req.requestId,
        ...submission,
      });
      return await finishCommand(snapshot);
    }

    const compound = goalPlanner.isCompoundGoal(instruction);
    if (background === true) {
      // Return one session-scoped task immediately for both simple commands
      // and multi-step plans. The panel polls this record while the companion,
      // model, or a later approval is still being handled.
      let chatScope = null;
      if (conversationId) {
        chatScope = conversationScope;
      }
      const task = deviceTasks.createTask(req.sessionId, instruction, req.ownerId);
      task.requestId = req.requestId;
      task.clientTurnId = req.body.clientTurnId;
      task.chatScope = chatScope;
      task.conversationId = conversationId || null;
      scheduleDeviceWork(req, task, async () => {
        try {
          const dispatch = () => tryFastDispatch(instruction, { sessionId: req.sessionId, ownerId: req.ownerId,
            playbackHistory: playbackHistory(chatScope, () => task.chatMessageInfo?.userMessageId) });
          const parallelRead = conversationId && !compound && isPcStatusRequest(instruction);
          let fastResult;
          if (parallelRead) {
            // Start the PC read before local file I/O. Keep the chat locked
            // until both complete. A failed save must never replay the read.
            const [read, save] = await Promise.allSettled([
              dispatch(), persistDeviceTaskMessage(task, "user", instruction),
            ]);
            if (save.status === "rejected") throw save.reason;
            if (read.status === "rejected") throw read.reason;
            fastResult = read.value;
          } else if (conversationId) {
            await persistDeviceTaskMessage(task, "user", instruction);
          }
          if (compound) {
            const plan = goalPlanner.decompose(instruction);
            const planResult = await goalPlanner.executeDAG(plan, {
              sessionId: req.sessionId,
              ownerId: req.ownerId,
              chatScope,
              onStepUpdate: (step) => appendGoalStepProgress(task, step, plan.totalSteps),
            });
            applyGoalPlanResult(task, planResult);
            if (task.status === "done" || task.status === "error") {
              await persistDeviceTaskMessage(task, "assistant", task.finalAnswer);
            }
            return;
          }

          if (!parallelRead) fastResult = await dispatch();
          if (fastResult?.matched) {
            const steps = (fastResult.steps || []).map((step) => {
              const rawResult = typeof step.result === "object" && step.result !== null
                ? step.result
                : { value: step.result };
              return {
                type: "action",
                action: step.action,
                params: step.params,
                result: { ...rawResult, ok: actionResultSucceeded(rawResult) },
              };
            });
            const overallOk = fastResult.ok !== false && steps.every((step) => step.result.ok);
            task.log.push(...steps);
            task.status = overallOk ? "done" : "error";
            task.finalAnswer = fastResult.answer || (overallOk ? "Command executed successfully, sir." : "Command encountered an error.");
            task.log.push({ type: overallOk ? "final" : "error", content: task.finalAnswer });
            await persistDeviceTaskMessage(task, "assistant", task.finalAnswer, { extractKnowledge: false });
            return;
          }

          await deviceAgent.startTask({
            sessionId: req.sessionId,
            chatScope,
            ownerId: req.ownerId,
            instruction,
            requestId: req.requestId,
            existingTask: task,
            background: false,
          });
          if (task.status === "done" || task.status === "error") {
            await persistDeviceTaskMessage(task, "assistant", task.finalAnswer);
          }
        } catch {
          if (task.status === "running") {
            markBackgroundTaskFailure(task, "SIA could not confirm whether the PC action completed. Check the PC before retrying.");
            try { await persistDeviceTaskMessage(task, "assistant", task.finalAnswer); } catch { /* Keep the verified device result visible in this task. */ }
          }
        }
      });
      return res.json(await initialDeviceSnapshot(req, task));
    }

    const fastResult = !compound && await tryFastDispatch(instruction, { sessionId: req.sessionId, ownerId: req.ownerId,
      playbackHistory: playbackHistory(conversationScope) });
    if (fastResult && fastResult.matched) {
      logStructuredEvent("device_command.dispatch", { requestId: req.requestId, action: "fast_dispatch", status: "matched" });
      const steps = (fastResult.steps || []).map((s) => {
        const rawRes = typeof s.result === "object" && s.result !== null ? s.result : { value: s.result };
        const stepOk = actionResultSucceeded(rawRes);
        return {
          type: "action",
          action: s.action,
          params: s.params,
          result: { ...rawRes, ok: stepOk },
        };
      });
      const overallOk = fastResult.ok !== false && steps.every((s) => s.result.ok);
      const snapshot = {
        taskId: `fast_${Date.now()}`,
        status: overallOk ? "done" : "error",
        finalAnswer: fastResult.answer || (overallOk ? "Command executed successfully, sir." : "Command encountered an error."),
        log: [
          ...steps,
          { type: overallOk ? "final" : "error", content: fastResult.answer || "Command executed." },
        ],
        pendingConfirmation: null,
      };
      return await finishCommand(snapshot, { extractKnowledge: false });
    }

    // 2. Autonomous Multi-Action Goal Planner (Auto-DAG)
    if (compound) {
      logStructuredEvent("device_command.dispatch", { requestId: req.requestId, action: "compound_goal", status: "matched" });
      const plan = goalPlanner.decompose(instruction);
      const planResult = await goalPlanner.executeDAG(plan, { sessionId: req.sessionId, ownerId: req.ownerId, chatScope: conversationScope });
      const steps = (planResult.executedNodes || []).map((n) => {
        const rawRes = typeof n.result === "object" && n.result !== null ? n.result : { value: n.result };
        if (rawRes.awaitingConfirmation && planResult.awaitingConfirmation?.pendingConfirmation) {
          return {
            type: "confirmation_needed",
            action: planResult.awaitingConfirmation.pendingConfirmation.action,
            params: planResult.awaitingConfirmation.pendingConfirmation.params,
            note: "This plan is paused until you approve the action.",
          };
        }
        const stepOk = actionResultSucceeded(rawRes);
        return {
          type: "action",
          action: n.action,
          params: n.params,
          result: { ...rawRes, ok: stepOk },
        };
      });
      const snapshot = {
        taskId: planResult.awaitingConfirmation?.taskId || plan.id || `dag_${Date.now()}`,
        status: planResult.awaitingConfirmation
          ? "awaiting_confirmation"
          : planResult.completed ? "done" : "error",
        finalAnswer: planResult.summary,
        log: [
          ...steps,
          planResult.awaitingConfirmation
            ? {
              type: "confirmation_needed",
              action: planResult.awaitingConfirmation.pendingConfirmation.action,
              params: planResult.awaitingConfirmation.pendingConfirmation.params,
              note: "This plan is paused until you approve the action.",
            }
            : { type: planResult.completed ? "final" : "error", content: planResult.summary },
        ],
        pendingConfirmation: planResult.awaitingConfirmation?.pendingConfirmation || null,
      };
      return await finishCommand(snapshot);
    }

    // 3. Fall back to LLM Tool Loop (with offline sovereign fallback)
    const snapshot = await deviceAgent.startTask({
      sessionId: req.sessionId,
      chatScope: conversationScope,
      ownerId: req.ownerId,
      instruction,
      requestId: req.requestId,
      background: background === true,
    });
    return await finishCommand(snapshot);
  } catch (err) {
    logStructuredEvent("api.error", { requestId: req.requestId, action: "device_command", status: "failed", code: err?.code || "DEVICE_COMMAND_FAILED" });
    res.status(500).json({ error: "Something went wrong starting that device task." });
  }
}));

// Approves or denies a risky action the loop is paused on, then resumes it.
app.post("/api/device/confirm", deviceLimiter, withChatWork(async (req, res) => {
  const { taskId, confirmationId, approved, conversationId } = req.body || {};
  if (!taskId || !confirmationId || typeof approved !== "boolean") {
    return res.status(400).json({ error: "taskId, confirmationId, and approved (boolean) are required" });
  }

  let reviewingPlan;
  try {
    const task = deviceTasks.getTask(taskId, req.sessionId);
    const chatId = conversationId || task?.conversationId || (task?.chatScope ? "default" : null);
    const memorySessionId = chatId ? getConversationScope(req, res, chatId) : null;
    if (chatId && !memorySessionId) return;

    if (task && (task.chatScope || null) !== memorySessionId) {
      return res.status(400).json({ error: "Open the original chat to review this action." });
    }
    if (task?.parentTaskId) {
      return res.status(400).json({ error: "Review the full task in the original chat." });
    }
    if (task?.planChildTaskId) {
      if (task.pendingConfirmation?.confirmationId !== confirmationId) {
        return res.status(400).json({ error: "Confirmation id doesn't match the pending action." });
      }
      const childTaskId = task.planChildTaskId;
      task.planChildTaskId = null;
      task.pendingConfirmation = null;
      task.status = "running";
      task.finalAnswer = approved ? "Approval received. Continuing the remaining steps…" : "Approval declined. Stopping the remaining steps…";
      task.log.push({ type: "progress", content: task.finalAnswer });
      scheduleDeviceWork(req, task, async () => {
        try {
          const confirmedTask = await deviceAgent.confirmPending({
            sessionId: req.sessionId,
            chatScope: memorySessionId,
            taskId: childTaskId,
            confirmationId,
            approved,
            requestId: req.requestId,
          });
          if (confirmedTask.error) throw new Error("The pending action could not be resumed.");
          const resumedPlan = await goalPlanner.resumeAfterApproval(childTaskId, confirmedTask);
          if (!resumedPlan) {
            markBackgroundTaskFailure(task, "The approved step finished, but SIA lost the remaining plan state. Check the device before retrying.");
          } else {
            for (const step of resumedPlan.steps || []) {
              if (step.status !== "pending") appendGoalStepProgress(task, step, resumedPlan.steps.length);
            }
            applyGoalPlanResult(task, resumedPlan);
          }
          if (task.status === "done" || task.status === "error") {
            await persistDeviceTaskMessage(task, "assistant", task.finalAnswer);
          }
        } catch {
          markBackgroundTaskFailure(task, "SIA could not resume the approved plan. Check the device before retrying.");
          try { await persistDeviceTaskMessage(task, "assistant", task.finalAnswer); } catch { /* Keep the failure visible in the task record. */ }
        }
      });
      return res.json(deviceAgent.getTaskSnapshot(req.sessionId, task.id));
    }

    // The current step can finish while later steps are still running. A
    // reconnecting browser must wait for the outcome of the entire plan.
    if (task?.pendingConfirmation?.confirmationId === confirmationId && goalPlanner.pendingPlans.has(taskId)) {
      reviewingPlan = task;
      task.reviewInProgress = true;
    }
    const confirmedTask = await deviceAgent.confirmPending({
      sessionId: req.sessionId,
      chatScope: memorySessionId,
      taskId,
      confirmationId,
      approved,
      requestId: req.requestId,
    });
    if (confirmedTask.error) return res.status(400).json(confirmedTask);
    const resumedPlan = await goalPlanner.resumeAfterApproval(taskId, confirmedTask);
    const result = resumedPlan
      ? {
        ...confirmedTask,
        taskId: resumedPlan.awaitingConfirmation?.taskId || taskId,
        status: resumedPlan.awaitingConfirmation
          ? "awaiting_confirmation"
          : resumedPlan.completed ? "done" : "error",
        finalAnswer: resumedPlan.summary,
        pendingConfirmation: resumedPlan.awaitingConfirmation?.pendingConfirmation || null,
        log: [
          ...(confirmedTask.log || []),
          ...(resumedPlan.awaitingConfirmation ? [{
            type: "confirmation_needed",
            action: resumedPlan.awaitingConfirmation.pendingConfirmation.action,
            params: resumedPlan.awaitingConfirmation.pendingConfirmation.params,
            note: "This plan is paused until you approve the next action.",
          }] : [{ type: resumedPlan.completed ? "final" : "error", content: resumedPlan.summary }]),
        ],
        dag: resumedPlan,
      }
      : confirmedTask;
    if (reviewingPlan) {
      if (result.taskId !== taskId) reviewingPlan.nextReviewTaskId = result.taskId;
      else if (resumedPlan && result.status !== "awaiting_confirmation") reviewingPlan.reviewOutcome = result;
    }
    if (chatId && result.status !== "awaiting_confirmation") {
      await appendConversationMessage(req, chatId, memorySessionId, "assistant", result.finalAnswer || "The task ended without a confirmed result.");
      const saved = { assistantMessageId: req.assistantMessageId, assistantMessageAt: req.assistantMessageAt };
      if (task) task.chatMessageInfo = { ...task.chatMessageInfo, ...saved };
      Object.assign(result, saved, { conversationId: chatId });
    }
    res.json(result);
  } catch (err) {
    logStructuredEvent("api.error", { requestId: req.requestId, action: "device_confirm", status: "failed", code: err?.code || "DEVICE_CONFIRM_FAILED" });
    res.status(500).json({ error: "Something went wrong resuming that device task." });
  } finally {
    if (reviewingPlan) {
      reviewingPlan.reviewInProgress = false;
      if (!reviewingPlan.reviewOutcome && !reviewingPlan.nextReviewTaskId && !reviewingPlan.pendingConfirmation) {
        const finalAnswer = "SIA could not verify the whole task. Check your device before retrying.";
        reviewingPlan.reviewOutcome = { taskId, status: "error", finalAnswer, log: [{ type: "error", content: finalAnswer }] };
      }
    }
  }
}));

// Fetches the current state of a device task (useful after a page reload).
app.get("/api/device/task/:taskId", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (req.query.review === "1") {
    const scope = getConversationScope(req, res, req.query.conversationId);
    if (!scope) return;
    const task = deviceTasks.getReviewTask(req.params.taskId, req.sessionId, scope);
    if (!task) return res.status(404).json({ error: "Task not found in this chat." });
    const snapshot = task.reviewInProgress
      ? { taskId: task.id, status: "running" }
      : task.reviewOutcome || deviceAgent.getTaskSnapshot(req.sessionId, task.id);
    if (!snapshot) return res.status(404).json({ error: "Task not found." });
    return res.json({ ...snapshot, reviewedFrom: req.params.taskId });
  }
  if (req.get("X-SIA-Wait-For-Update") === "1") {
    const task = deviceTasks.getTask(req.params.taskId, req.sessionId);
    if (task?.status === "running" && runningPanelTasks.has(task) && !waitingPanels.has(task)) {
      await waitForPanelUpdate(task, res);
      if (res.destroyed) return;
      res.set("X-SIA-Waited", "1");
    }
  }
  const snapshot = deviceAgent.getTaskSnapshot(req.sessionId, req.params.taskId);
  if (!snapshot) return res.status(404).json({ error: "Task not found." });
  res.json(snapshot);
});

// ElevenLabs TTS Proxy
app.post("/api/tts", chatLimiter, async (req, res) => {
  const { text, voiceId } = req.body || {};
  if (!text || typeof text !== "string") {
    return res.status(400).json({ error: "text is required" });
  }
  const selectedVoiceId = voiceId || process.env.ELEVENLABS_VOICE_ID || "Xb7hH8MSUJpSbSDYk0k2";
  const result = await synthesizeSpeech({ text, voiceId: selectedVoiceId });
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  res.set("Content-Type", "audio/mpeg");
  res.send(result.audio);
});

// Ambient Sentinel & Semantic Cache Telemetry Endpoints
app.get("/api/sentinel/status", (req, res) => {
  res.json({ ok: true, report: ambientSentinel.getHealthReport() });
});

app.get("/api/sentinel/briefing", (req, res) => {
  res.json({ ok: true, briefing: ambientSentinel.getBriefing() });
});

app.get("/api/cache/stats", (req, res) => {
  res.json({ ok: true, stats: semanticCache.getStats() });
});

app.get("/api/agent/metrics", (req, res) => {
  res.json({
    ok: true,
    modelsHealth: getModelHealthReport(),
    cache: semanticCache.getStats(),
    sentinel: ambientSentinel.getHealthReport(),
  });
});

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const httpServer = app.listen(PORT, HOST, () => {
  const actualPort = httpServer.address()?.port || Number(PORT);
  logStructuredEvent("server.lifecycle", { action: "startup", status: "online", port: actualPort });
  ambientSentinel.start();
  // Warm up account tier and the live OpenRouter catalog during startup.
  refreshAccountTier().then(() => getAllModels()).catch(() => {});

  if (!process.env.OPENROUTER_API_KEY) {
    logStructuredEvent("server.configuration", { action: "startup", status: "warning", code: "OPENROUTER_KEY_MISSING" });
  }
  if (!auth.authEnabled()) {
    logStructuredEvent("server.configuration", { action: "startup", status: "warning", code: "SIA_PASSWORD_MISSING" });
  }
  if (!process.env.ANDROID_PAIR_TOKEN) {
    logStructuredEvent("server.configuration", { action: "startup", status: "warning", code: "ANDROID_PAIR_TOKEN_MISSING" });
  }
});

// Android companion app connects here: ws://<host>:<port>/ws/mobile?token=...&sessionId=...
// Browser and Android companions share this server but use separate WebSocket paths.
browserBridge.attach(httpServer);
desktopBridge.attach(httpServer, { expectedOwner: auth.getOwnerId(), pairingStore: createDesktopPairingStore() });
mobileBridge.attach(httpServer);

// Graceful shutdown handling
function handleShutdown(signal) {
  logStructuredEvent("server.lifecycle", { action: "shutdown", status: "started", code: signal });
  httpServer.close(() => {
    logStructuredEvent("server.lifecycle", { action: "shutdown", status: "completed" });
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000);
}

process.on("SIGINT", () => handleShutdown("SIGINT"));
process.on("SIGTERM", () => handleShutdown("SIGTERM"));
