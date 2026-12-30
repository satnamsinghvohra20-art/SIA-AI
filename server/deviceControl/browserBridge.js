const { WebSocketServer } = require("ws");
const { randomBytes, randomUUID } = require("crypto");
const { logStructuredEvent } = require("../structuredLogger");
const { disconnectPending } = require("./companionProtocol");

const pairings = new Map();
const devices = new Map();
const pending = new Map();
const connecting = new Map();
const COMMAND_TIMEOUT_MS = 60_000;
const CONTACT_LOOKUP_TIMEOUT_MS = 18_000;

// A tab waking up can submit a request while the extension is still pairing.
// Only wait for that same browser session, and never queue/replay an action.
function expectConnection(sessionId) {
  if (isConnected(sessionId) || connecting.has(sessionId)) return;
  let settle;
  const ready = new Promise(resolve => { settle = resolve; });
  const timer = setTimeout(() => finish(false), 4000);
  timer.unref();
  function finish(connected) {
    clearTimeout(timer);
    connecting.delete(sessionId);
    settle(connected);
  }
  connecting.set(sessionId, { ready, finish });
}

function waitForPairing(sessionId) {
  return connecting.get(sessionId)?.ready ?? Promise.resolve(isConnected(sessionId));
}

function createPairing(sessionId) {
  if (!sessionId) throw new Error("No SIA session is available.");
  for (const [token, ticket] of pairings) {
    if (ticket.expiresAt <= Date.now()) pairings.delete(token);
  }
  const pairToken = randomBytes(24).toString("hex");
  pairings.set(pairToken, { sessionId, expiresAt: Date.now() + 60_000 });
  expectConnection(sessionId);
  return pairToken;
}

function attach(server) {
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname !== "/ws/browser") return;
    const pairToken = url.searchParams.get("pairToken");
    const sessionId = url.searchParams.get("sessionId");
    const pairing = pairings.get(pairToken);
    pairings.delete(pairToken);
    if (!pairing || pairing.expiresAt < Date.now() || pairing.sessionId !== sessionId) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const previous = devices.get(sessionId);
      if (previous && previous !== ws) {
        disconnectPending(pending, previous, "Browser companion");
        previous.close(4001, "New SIA browser connection");
      }
      devices.set(sessionId, ws);
      connecting.get(sessionId)?.finish(true);
      logStructuredEvent("browser_companion.connection", { action: "connect", status: "connected" });
      let alive = true;
      ws.on("pong", () => { alive = true; });
      const heartbeat = setInterval(() => {
        if (ws.readyState !== ws.OPEN) return;
        if (!alive) return ws.terminate();
        alive = false;
        ws.ping();
        ws.send(JSON.stringify({ type: "ping" }));
      }, 20_000);
      ws.on("message", (raw) => {
        let msg;
        try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
        if (!msg?.id) return;
        const waiter = pending.get(msg.id);
        if (!waiter || waiter.socket !== ws) return;
        clearTimeout(waiter.timer);
        pending.delete(msg.id);
        if (msg.ok && waiter.type === "SIA_OPEN_URL") {
          ws.navigationId = msg.result?.navigationId === msg.id ? msg.id : null;
        }
        if (msg.ok) waiter.resolve(msg.result || {});
        else waiter.reject(new Error(msg.error || "Browser companion reported an error."));
      });
      ws.on("close", () => {
        clearInterval(heartbeat);
        disconnectPending(pending, ws, "Browser companion");
        if (devices.get(sessionId) === ws) {
          devices.delete(sessionId);
          expectConnection(sessionId);
        }
        logStructuredEvent("browser_companion.connection", { action: "disconnect", status: "disconnected" });
      });
      ws.on("error", (err) => logStructuredEvent("browser_companion.connection", { action: "websocket", status: "failed", code: err?.code || "BROWSER_SOCKET_FAILED" }));
    });
  });
  return wss;
}

function isConnected(sessionId) {
  const ws = devices.get(sessionId);
  return Boolean(ws && ws.readyState === ws.OPEN);
}

function sendCommand(sessionId, type, params = {}) {
  const ws = devices.get(sessionId);
  if (!ws || ws.readyState !== ws.OPEN) {
    return Promise.reject(new Error("SIA's browser companion is not connected to this chat. Open SIA in a browser with the SIA Companion enabled."));
  }
  if (type === "SIA_DEVICE_ACTION" && params.navigationId && params.navigationId !== ws.navigationId) {
    return Promise.reject(new Error("The browser connection or page changed. This step did not run."));
  }
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timeoutMs = type === "resolve_whatsapp_contact" ? CONTACT_LOOKUP_TIMEOUT_MS : COMMAND_TIMEOUT_MS;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error("SIA Companion timed out while performing the browser action."));
    }, timeoutMs);
    pending.set(id, { socket: ws, type, resolve, reject, timer: timeout });
    ws.send(JSON.stringify({ id, type, params }));
  });
}

module.exports = { attach, createPairing, isConnected, waitForPairing, sendCommand };

