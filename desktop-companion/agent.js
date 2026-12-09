#!/usr/bin/env node
const fs = require("fs");
const os = require("os");
const path = require("path");
const WebSocket = require("ws");
const { ACTIONS } = require("../server/deviceControl/actionRegistry");

const [argOrigin, argSessionId, pairToken, argOwnerId] = process.argv.slice(2);
const stateDirectory = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, "SIA")
  : path.join(os.homedir(), ".config", "sia");
const statePath = process.env.SIA_DESKTOP_COMPANION_STATE_PATH || path.join(stateDirectory, "desktop-companion.json");
const allowed = new Set(["open_app", "open_url", "search_web", "close_app", "set_volume", "take_screenshot", "get_system_info", "media_control", "window_control", "clipboard_control", "set_brightness", "lock_workstation", "list_running_apps", "ui_click", "ui_type", "ui_press_key", "ui_scroll", "ui_read_screen", "read_file", "list_dir"]);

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
  console.error("After pairing once, run node desktop-companion/agent.js to reconnect with the saved credential.");
  process.exit(2);
}

const wsUrl = new URL("/ws/desktop", origin.replace(/^http/, "ws"));
wsUrl.searchParams.set("sessionId", sessionId);
if (ownerId) wsUrl.searchParams.set("ownerId", ownerId);
let activeSocket = null;
let reconnectTimer = null;
let reconnectDelay = 1000;
let stopped = false;

function saveCredential(nextCredential) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tempPath = `${statePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify({ origin, sessionId, ownerId, credential: nextCredential }), { mode: 0o600 });
  fs.renameSync(tempPath, statePath);
  credential = nextCredential;
}

function scheduleReconnect() {
  if (stopped || reconnectTimer) return;
  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
  reconnectTimer.unref?.();
}

function connect() {
  if (stopped) return;
  const url = new URL(wsUrl);
  const options = {};
  if (credential) {
    options.headers = { Authorization: `Bearer ${credential}` };
  } else {
    url.searchParams.set("pairToken", pairToken);
  }

  const ws = new WebSocket(url, options);
  activeSocket = ws;
  ws.on("open", () => {
    reconnectDelay = 1000;
    console.log("SIA Desktop Companion connected. It will reconnect after network interruptions.");
  });
  ws.on("message", async (raw) => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === "desktop_companion_credential" && typeof msg.credential === "string") {
      try { saveCredential(msg.credential); }
      catch (error) { console.error("Could not save the desktop reconnection credential:", error.message); }
      return;
    }
    if (!msg.id) return;
    try {
      if (!allowed.has(msg.action) || !ACTIONS[msg.action]) throw new Error("This desktop action is not supported by the local companion.");
      const result = await ACTIONS[msg.action].handler(msg.params || {}, {});
      if (result?.success === false || result?.ok === false || result?.error) throw new Error(result.error || "The local action failed.");
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: msg.id, ok: true, result }));
    } catch (error) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: msg.id, ok: false, error: error.message }));
    }
  });
  ws.on("unexpected-response", (_request, response) => {
    if (response.statusCode === 401) {
      stopped = true;
      console.error("SIA rejected the companion credential. Pair this PC again from the same SIA browser session.");
      response.destroy();
    }
  });
  ws.on("error", (error) => console.error("SIA desktop connection error:", error.message));
  ws.on("close", (code, reason) => {
    if (activeSocket === ws) activeSocket = null;
    if (code === 4001) {
      stopped = true;
      console.error(`SIA replaced this companion connection: ${reason.toString()}`);
      return;
    }
    console.error(`SIA desktop companion disconnected (${code}); reconnecting.`);
    scheduleReconnect();
  });
}

connect();
