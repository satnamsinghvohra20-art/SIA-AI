const { WebSocketServer } = require("ws");
const { randomUUID, timingSafeEqual } = require("crypto");
const { logStructuredEvent } = require("../structuredLogger");

/**
 * MOBILE BRIDGE
 * -------------
 * The Android companion app (see /android-companion) opens a WebSocket
 * connection here and authenticates with ANDROID_PAIR_TOKEN. Once
 * connected, the server can send it commands (tap/swipe/type/read-screen/
 * open-app) and get results back — same shape as the desktop handlers,
 * just executed on the phone via its Accessibility Service instead of on
 * this machine.
 *
 * One device per session is expected for a personal setup. If you pair
 * more than one phone, the newest connection for a given sessionId wins.
 */

const devicesBySession = new Map(); // sessionId -> ws
const pending = new Map(); // commandId -> { resolve, reject, timeout }

const COMMAND_TIMEOUT_MS = 15_000;

function validSessionId(sessionId) {
  return typeof sessionId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(sessionId);
}

function safeTokenMatch(expected, provided) {
  if (typeof expected !== "string" || !expected.trim() || typeof provided !== "string" || !provided.trim()) return false;
  const expectedBytes = Buffer.from(expected);
  const providedBytes = Buffer.from(provided);
  return expectedBytes.length === providedBytes.length && timingSafeEqual(expectedBytes, providedBytes);
}

function rejectPendingForSocket(ws, message) {
  for (const [id, waiter] of pending) {
    if (waiter.socket !== ws) continue;
    clearTimeout(waiter.timeout);
    pending.delete(id);
    waiter.reject(new Error(message));
  }
}

function attach(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname !== "/ws/mobile") return; // not ours, let other handlers deal with it

    // Older installed apps send the token in the query. An invalid header
    // must never be silently replaced with credentials from another source.
    const header = req.headers.authorization;
    const token = header === undefined ? url.searchParams.get("token") : /^Bearer (.+)$/i.exec(header)?.[1];
    const sessionId = url.searchParams.get("sessionId");
    const expected = process.env.ANDROID_PAIR_TOKEN;

    if (!safeTokenMatch(expected, token) || !validSessionId(sessionId)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      devicesBySession.set(sessionId, ws);
      logStructuredEvent("mobile_companion.connection", { action: "connect", status: "connected" });

      ws.on("message", (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (!msg || typeof msg !== "object" || Array.isArray(msg) || typeof msg.id !== "string") return;
        const waiter = pending.get(msg.id);
        if (!waiter || waiter.socket !== ws) return;
        clearTimeout(waiter.timeout);
        pending.delete(msg.id);
        if (msg.ok === true && msg.result == null) waiter.reject(new Error("Android companion returned no result. Check the phone before retrying."));
        else if (msg.ok === true) waiter.resolve(msg.result);
        else waiter.reject(new Error(typeof msg.error === "string" && msg.error.trim()
          ? msg.error.trim().slice(0, 500)
          : "Android companion reported that the command failed."));
      });

      ws.on("close", () => {
        if (devicesBySession.get(sessionId) === ws) devicesBySession.delete(sessionId);
        rejectPendingForSocket(ws, "Android companion disconnected before replying.");
        logStructuredEvent("mobile_companion.connection", { action: "disconnect", status: "disconnected" });
      });

      ws.on("error", () => rejectPendingForSocket(ws, "Android companion connection failed before replying."));
    });
  });

  return wss;
}

function isDeviceConnected(sessionId) {
  if (!validSessionId(sessionId)) return false;
  const ws = devicesBySession.get(sessionId);
  return Boolean(ws && ws.readyState === ws.OPEN);
}

function sendCommand(sessionId, type, params = {}) {
  if (!validSessionId(sessionId) || typeof type !== "string" || !/^[a-z_]{1,64}$/.test(type)
    || !params || typeof params !== "object" || Array.isArray(params)) {
    return Promise.reject(new Error("Invalid Android companion command."));
  }
  const ws = devicesBySession.get(sessionId);
  if (!ws || ws.readyState !== ws.OPEN) {
    return Promise.reject(
      new Error("No Android companion app connected for this session. Open the Sia Companion app on your phone first.")
    );
  }

  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Phone did not respond to "${type}" within ${COMMAND_TIMEOUT_MS / 1000}s`));
    }, COMMAND_TIMEOUT_MS);

    pending.set(id, { socket: ws, resolve, reject, timeout });
    const failSend = () => {
      const waiter = pending.get(id);
      if (!waiter || waiter.socket !== ws) return;
      clearTimeout(waiter.timeout);
      pending.delete(id);
      waiter.reject(new Error("Could not send the command to the Android companion."));
    };
    try {
      ws.send(JSON.stringify({ id, type, params }), (error) => {
        if (error) failSend();
      });
    } catch {
      failSend();
    }
  });
}

module.exports = { attach, sendCommand, isDeviceConnected };
