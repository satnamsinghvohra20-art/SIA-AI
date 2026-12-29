#!/usr/bin/env node
const fs = require("fs");
const os = require("os");
const path = require("path");
const { setImmediate: nextTurn, setTimeout: delay } = require("node:timers/promises");
const WebSocket = require("ws");
const { SCREEN_CAPTURE_FOR_ANALYSIS_ACTION, PC_DICTATION_ACTION, PC_DICTATION_PREPARE } = require("../server/deviceControl/companionProtocol");
const { transcribePcm, warmDictation, prepareDictation, disconnectDictation, closeDictation } = require("./windowsDictation");
const { captureScreenForAnalysis } = require("./screenCapture");
const { installStartupAfterPairing } = require("./installStartupAfterPairing");
const { warm: warmWindowsControls, close: closeWindowsControls } = require("../server/deviceControl/powershellRunner");
const allowed = require("./actionPolicy");
const { createLocalOllamaInference } = require("./localModel");
const invokeLocalModel = createLocalOllamaInference();

const [argOrigin, argSessionId, pairToken, argOwnerId] = process.argv.slice(2);
const stateDirectory = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, "SIA")
  : path.join(os.homedir(), ".config", "sia");
const statePath = process.env.SIA_DESKTOP_COMPANION_STATE_PATH || path.join(stateDirectory, "desktop-companion.json");
function readSavedState() {
  try { return JSON.parse(fs.readFileSync(statePath, "utf8")); } catch { return null; }
}

let savedState = readSavedState();
const origin = argOrigin || savedState?.origin;
const sessionId = argSessionId || savedState?.sessionId;
const ownerId = argOwnerId || savedState?.ownerId || null;
let credential = pairToken ? null : savedState?.credential;

if (!origin || !sessionId || (!pairToken && !credential)) {
  console.error("Usage: node desktop-companion/agent.js <SIA_URL> <SESSION_ID> <ONE_TIME_PAIR_TOKEN>");
  console.error("After pairing once, run node scripts/startDesktopCompanion.js to reconnect with the saved credential and Windows system certificates.");
  process.exit(2);
}

const wsUrl = new URL("/ws/desktop", origin.replace(/^http/, "ws"));
wsUrl.searchParams.set("sessionId", sessionId);
if (ownerId) wsUrl.searchParams.set("ownerId", ownerId);
let activeSocket = null;
let reconnectTimer = null;
let reconnectDelay = 1000;
let stopped = false;

function stopAgent() {
  if (stopped) return;
  stopped = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (activeSocket && activeSocket.readyState !== WebSocket.CLOSED && activeSocket.readyState !== WebSocket.CLOSING) {
    activeSocket.terminate();
  }
  closeWindowsControls();
  closeDictation();
}

process.once("SIGINT", stopAgent);
process.once("SIGTERM", stopAgent);

function saveCredential(nextCredential) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tempPath = `${statePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify({ origin, sessionId, ownerId, credential: nextCredential }), { mode: 0o600 });
  fs.renameSync(tempPath, statePath);
  credential = nextCredential;
}

let startupConfigured = false;
async function setupReconnect() {
  if (startupConfigured || process.platform !== "win32" || process.env.SIA_DISABLE_DESKTOP_COMPANION_AUTOSTART === "1") return;
  // Don't start another installer on every transient socket interruption.
  startupConfigured = true;
  try {
    await installStartupAfterPairing();
    console.log("SIA Desktop Companion will reconnect after Windows sign-in.");
  } catch (error) {
    startupConfigured = false;
    console.error("Could not enable automatic reconnect after Windows sign-in:", error.message);
  }
}

function scheduleReconnect() {
  if (stopped || reconnectTimer) return;
  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

function connect() {
  if (stopped) return;
  const url = new URL(wsUrl);
  const options = { handshakeTimeout: 15_000, headers: {} };
  options.headers["X-SIA-Dictation-Prepare"] = "1";
  const deviceName = os.hostname();
  if (/^[a-z0-9_. -]{1,63}$/i.test(deviceName)) options.headers["X-SIA-Device-Name"] = deviceName;
  if (credential) {
    options.headers.Authorization = `Bearer ${credential}`;
  } else {
    url.searchParams.set("pairToken", pairToken);
  }

  const ws = new WebSocket(url, options);
  activeSocket = ws;
  let heartbeat;
  let waitingForPong = false;
  ws.on("pong", () => { waitingForPong = false; });
  ws.on("open", () => {
    reconnectDelay = 1000;
    // A laptop waking from sleep may still have a socket that appears open.
    // Test the transport, never repeat a device command to test connectivity.
    heartbeat = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (waitingForPong) return ws.terminate();
      waitingForPong = true;
      ws.ping();
    }, 15_000);
    heartbeat.unref();
  });
  ws.on("message", async (raw) => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === "desktop_companion_credential" && typeof msg.credential === "string") {
      if (stopped || activeSocket !== ws || ws.readyState !== WebSocket.OPEN) return;
      // Persist the pairing before launching any Windows helpers. A cold
      // shell or recognizer must not hold up the first reconnect credential.
      try {
        saveCredential(msg.credential);
      } catch (error) {
        console.error("The PC is connected, but SIA could not save the desktop reconnection credential:", error.message);
        return;
      }
      console.log("SIA Desktop Companion connected. It will reconnect after network interruptions.");
      // Windows process creation can block the socket loop on a cold PC.
      // Let a short-lived connection close before speculative helper startup.
      // Incoming actions still run immediately and can start helpers on demand.
      if (process.platform === "win32") await delay(500, undefined, { ref: false });
      if (stopped || activeSocket !== ws || ws.readyState !== WebSocket.OPEN) return;
      warmDictation();
      // Give socket events a turn between Windows process launches. A
      // superseded connection must not keep starting background work.
      await nextTurn();
      if (stopped || activeSocket !== ws || ws.readyState !== WebSocket.OPEN) return;
      if (process.platform === "win32") warmWindowsControls().catch(() => {});
      await nextTurn();
      if (!stopped && activeSocket === ws && ws.readyState === WebSocket.OPEN) await setupReconnect();
      return;
    }
    if (!msg.id) return;
    try {
      let result;
      if (msg.action === "local_model_infer") {
        result = await invokeLocalModel(msg.params || {});
      } else if (msg.action === PC_DICTATION_PREPARE) {
        result = await prepareDictation();
      } else if (msg.action === PC_DICTATION_ACTION) {
        result = await transcribePcm(msg.params?.pcm);
      } else if (msg.action === SCREEN_CAPTURE_FOR_ANALYSIS_ACTION) {
        if (!allowed.has("take_screenshot")) throw new Error("Screen capture is not enabled in this desktop companion.");
        const system = require("../server/deviceControl/handlers/system");
        const { getActiveWindowSummary } = require("../server/deviceControl/handlers/screenReader");
        result = await captureScreenForAnalysis({
          targetApp: msg.params?.targetApp,
          system,
          getActiveWindowSummary,
        });
      } else {
        if (!allowed.has(msg.action)) throw new Error("This desktop action is not supported by the local companion.");
        const { ACTIONS } = require("../server/deviceControl/actionRegistry");
        if (!ACTIONS[msg.action]) throw new Error("This desktop action is not supported by the local companion.");
        result = await ACTIONS[msg.action].handler(msg.params || {}, {
          platform: os.platform(),
          sessionId,
          ownerId,
          isDesktopCompanion: true,
        });
        if (result?.success === false || result?.ok === false || result?.error) throw new Error(result.error || "The local action failed.");
      }
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: msg.id, ok: true, result }));
    } catch (error) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: msg.id, ok: false, error: error.message }));
    }
  });
  ws.on("unexpected-response", (_request, response) => {
    if (response.statusCode === 401) {
      stopAgent();
      console.error("SIA rejected the companion credential. Pair this PC again from the same SIA browser session.");
    }
    // ws leaves the handshake pending when this listener handles an HTTP
    // response. Close it so temporary gateway errors trigger normal backoff.
    response.destroy();
    ws.terminate();
  });
  ws.on("error", (error) => console.error("SIA desktop connection error:", error.message));
  ws.on("close", (code, reason) => {
    clearInterval(heartbeat);
    if (activeSocket !== ws) return;
    activeSocket = null;
    if (stopped) return;
    if (code === 4001) {
      console.error(`SIA replaced this companion connection: ${reason.toString()}`);
      stopAgent();
      return;
    }
    disconnectDictation();
    console.error(`SIA desktop companion disconnected (${code}); reconnecting.`);
    scheduleReconnect();
  });
}

connect();
