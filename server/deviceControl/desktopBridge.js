const { WebSocketServer } = require("ws");
const { randomBytes, randomUUID, timingSafeEqual } = require("crypto");
const pairs = new Map();
const clients = new Map();
const pending = new Map();
const credentials = new Map();
const PAIR_TTL_MS = 5 * 60_000;
const RECONNECT_TTL_MS = 90 * 24 * 60 * 60_000;

function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function newCredential(sessionId) {
  const credential = randomBytes(32).toString("hex");
  credentials.set(sessionId, { credential, expires: Date.now() + RECONNECT_TTL_MS });
  return credential;
}

function createPairing(sessionId) {
  if (!sessionId) throw new Error("No SIA session is available.");
  for (const [token, pair] of pairs) {
    if (pair.expires <= Date.now()) pairs.delete(token);
  }
  for (const [pairedSessionId, credential] of credentials) {
    if (credential.expires <= Date.now() && !clients.has(pairedSessionId)) credentials.delete(pairedSessionId);
  }
  const token = randomBytes(32).toString("hex");
  pairs.set(token, { sessionId, expires: Date.now() + PAIR_TTL_MS });
  return token;
}

function attach(server) {
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname !== "/ws/desktop") return;
    const token = url.searchParams.get("pairToken");
    const sessionId = url.searchParams.get("sessionId");
    const pair = pairs.get(token);
    const authorization = req.headers.authorization || "";
    const presentedCredential = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    const storedCredential = credentials.get(sessionId);
    const isInitialPair = Boolean(pair && pair.expires >= Date.now() && pair.sessionId === sessionId);
    const isReconnect = Boolean(
      storedCredential && storedCredential.expires >= Date.now() &&
      safeEqual(presentedCredential, storedCredential.credential)
    );
    if (!isInitialPair && !isReconnect) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return;
    }
    if (isInitialPair) pairs.delete(token);
    const credential = isInitialPair ? newCredential(sessionId) : storedCredential.credential;
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.get(sessionId)?.close(4001, "New desktop companion connected");
      clients.set(sessionId, ws);
      ws.send(JSON.stringify({ type: "desktop_companion_credential", credential }));
      ws.on("message", (raw) => {
        let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
        const waiter = pending.get(msg.id);
        if (!waiter || waiter.sessionId !== sessionId) return;
        clearTimeout(waiter.timer); pending.delete(msg.id);
        msg.ok ? waiter.resolve(msg.result) : waiter.reject(new Error(msg.error || "Desktop action failed."));
      });
      ws.on("close", () => { if (clients.get(sessionId) === ws) clients.delete(sessionId); });
    });
  });

  const heartbeat = setInterval(() => {
    for (const [sessionId, ws] of clients) {
      if (ws.readyState !== 1) continue;
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.once("pong", () => { ws.isAlive = true; });
      ws.ping();
    }
  }, 25_000);
  heartbeat.unref?.();
}

function isConnected(sessionId) { return clients.get(sessionId)?.readyState === 1; }
function sendCommand(sessionId, action, params = {}) {
  const ws = clients.get(sessionId);
  if (!ws || ws.readyState !== 1) return Promise.reject(new Error("Your local SIA Desktop Companion is not connected."));
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error("Local desktop companion timed out.")); }, 20_000);
    pending.set(id, { sessionId, resolve, reject, timer });
    ws.send(JSON.stringify({ id, action, params }));
  });
}
module.exports = { attach, createPairing, isConnected, sendCommand };
