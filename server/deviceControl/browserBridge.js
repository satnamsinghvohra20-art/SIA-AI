const { WebSocketServer } = require("ws");
const { randomBytes, randomUUID } = require("crypto");
const { logStructuredEvent } = require("../structuredLogger");

const pairings = new Map();
const devices = new Map();
const pending = new Map();
const COMMAND_TIMEOUT_MS = 60_000;

function createPairing(sessionId) {
  if (!sessionId) throw new Error("No SIA session is available.");
  const pairToken = randomBytes(24).toString("hex");
  pairings.set(pairToken, { sessionId, expiresAt: Date.now() + 60_000 });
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
      if (previous && previous !== ws) previous.close(4001, "New SIA browser connection");
      devices.set(sessionId, ws);
      logStructuredEvent("browser_companion.connection", { action: "connect", status: "connected" });
      const heartbeat = setInterval(() => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "ping" }));
      }, 20_000);
      ws.on("message", (raw) => {
        let msg;
        try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
        if (!msg.id) return;
        const waiter = pending.get(msg.id);
        if (!waiter || waiter.sessionId !== sessionId) return;
        clearTimeout(waiter.timeout);
        pending.delete(msg.id);
        if (msg.ok) waiter.resolve(msg.result || {});
        else waiter.reject(new Error(msg.error || "Edge companion reported an error."));
      });
      ws.on("close", () => {
        clearInterval(heartbeat);
        if (devices.get(sessionId) === ws) devices.delete(sessionId);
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
    return Promise.reject(new Error("SIA Edge Companion is not connected. Open SIA in Edge with the companion enabled, or pair the Android companion."));
  }
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error("SIA Companion timed out while performing the browser action."));
    }, COMMAND_TIMEOUT_MS);
    pending.set(id, { sessionId, resolve, reject, timeout });
    ws.send(JSON.stringify({ id, type, params }));
  });
}

module.exports = { attach, createPairing, isConnected, sendCommand };

