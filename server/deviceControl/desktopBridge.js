const { WebSocketServer } = require("ws");
const { createHmac, randomBytes, randomUUID, timingSafeEqual } = require("crypto");
const { SCREEN_CAPTURE_FOR_ANALYSIS_ACTION, PC_DICTATION_ACTION, disconnectPending } = require("./companionProtocol");
const pairs = new Map();
const clients = new Map();
const ownerClients = new Map();
const sessionOwners = new Map();
const pending = new Map();
const credentials = new Map();
const reconnects = new Map();

// Only wait for a recently disconnected companion, never for first pairing.
// Resolve before dispatch so no command with an uncertain outcome is retried.
function beginReconnect(key) {
  let finish;
  const ready = new Promise(resolve => { finish = resolve; });
  const timer = setTimeout(() => settle(false), 4000);
  timer.unref();
  function settle(connected) {
    clearTimeout(timer);
    reconnects.delete(key);
    finish(connected);
  }
  reconnects.set(key, { ready, settle });
}

async function waitForReconnect(sessionId, ownerId) {
  const owner = ownerId || sessionOwners.get(sessionId);
  const gap = reconnects.get(owner ? "owner:" + owner : "session:" + sessionId);
  if (!gap) return false;
  return await gap.ready && isConnected(sessionId, ownerId);
}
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

function ownerCredential(ownerId) {
  const secret = process.env.SESSION_SECRET || `sia-fallback-${process.env.SIA_PASSWORD || ""}`;
  return createHmac("sha256", secret).update(`sia-desktop-credential-v1:${ownerId}`).digest("hex");
}

function createPairing(sessionId, ownerId = null) {
  if (!sessionId) throw new Error("No SIA session is available.");
  for (const [token, pair] of pairs) {
    if (pair.expires <= Date.now()) pairs.delete(token);
  }
  for (const [pairedSessionId, credential] of credentials) {
    if (credential.expires <= Date.now() && !clients.has(pairedSessionId)) credentials.delete(pairedSessionId);
  }
  const token = randomBytes(32).toString("hex");
  pairs.set(token, { sessionId, ownerId, expires: Date.now() + PAIR_TTL_MS });
  return token;
}

function registerSessionOwner(sessionId, ownerId) {
  if (sessionId && ownerId) sessionOwners.set(sessionId, ownerId);
}

function attach(server) {
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname !== "/ws/desktop") return;
    const token = url.searchParams.get("pairToken");
    const sessionId = url.searchParams.get("sessionId");
    const ownerId = url.searchParams.get("ownerId") || null;
    const pair = pairs.get(token);
    const authorization = req.headers.authorization || "";
    const presentedCredential = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    const storedCredential = ownerId ? { credential: ownerCredential(ownerId), expires: Date.now() + RECONNECT_TTL_MS } : credentials.get(sessionId);
    const isInitialPair = Boolean(pair && pair.expires >= Date.now() && pair.sessionId === sessionId && pair.ownerId === ownerId);
    const isReconnect = Boolean(
      storedCredential && storedCredential.expires >= Date.now() &&
      safeEqual(presentedCredential, storedCredential.credential)
    );
    if (!isInitialPair && !isReconnect) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return;
    }
    if (isInitialPair) pairs.delete(token);
    const credential = isInitialPair
      ? (ownerId ? ownerCredential(ownerId) : newCredential(sessionId))
      : storedCredential.credential;
    wss.handleUpgrade(req, socket, head, (ws) => {
      const registry = ownerId ? ownerClients : clients;
      const registryKey = ownerId || sessionId;
      const key = ownerId ? "owner:" + ownerId : "session:" + sessionId;
      const previous = registry.get(registryKey);
      if (previous) {
        disconnectPending(pending, previous, "Desktop companion");
        previous.close(4001, "New desktop companion connected");
      }
      registry.set(registryKey, ws);
      reconnects.get(key)?.settle(isReconnect && !isInitialPair);
      if (ownerId) sessionOwners.set(sessionId, ownerId);
      ws.send(JSON.stringify({ type: "desktop_companion_credential", credential }));
      ws.on("message", (raw) => {
        let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
        const waiter = pending.get(msg?.id);
        if (!waiter || waiter.socket !== ws) return;
        clearTimeout(waiter.timer); pending.delete(msg.id);
        msg.ok ? waiter.resolve(msg.result) : waiter.reject(new Error(msg.error || "Desktop action failed."));
      });
      ws.on("error", () => ws.terminate());
      ws.on("close", (code) => {
        disconnectPending(pending, ws, "Desktop companion");
        if (registry.get(registryKey) === ws) {
          registry.delete(registryKey);
          if (code === 1006 || code === 1012 || code === 1013) beginReconnect(key);
        }
      });
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of new Set([...clients.values(), ...ownerClients.values()])) {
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
  server.once("close", () => clearInterval(heartbeat));
}

function resolveClient(sessionId, ownerId = null) {
  const effectiveOwnerId = ownerId || sessionOwners.get(sessionId);
  return effectiveOwnerId ? ownerClients.get(effectiveOwnerId) : clients.get(sessionId);
}

function isConnected(sessionId, ownerId = null) { return resolveClient(sessionId, ownerId)?.readyState === 1; }
function commandTimeoutMs(action) {
  if (action === "local_model_infer") return 125_000;
  if (action === PC_DICTATION_ACTION) return 35_000;
  if (action === "open_app" || action === "open_url" || action === "list_running_apps") return 60_000;
  if (action === "window_control" || action === "lock_workstation") return 45_000;
  if (action === "ui_read_screen") return 40_000;
  if (action === SCREEN_CAPTURE_FOR_ANALYSIS_ACTION) return 45_000;
  if (action === "set_volume" || action === "adjust_volume") return 60_000;
  return 20_000;
}

function sendCommand(sessionId, action, params = {}, ownerId = null) {
  const ws = resolveClient(sessionId, ownerId);
  if (!ws || ws.readyState !== 1) return Promise.reject(new Error("Your local SIA Desktop Companion is not connected."));
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timeout = commandTimeoutMs(action);
    const timer = setTimeout(() => { pending.delete(id); reject(new Error("Local desktop companion timed out.")); }, timeout);
    pending.set(id, { sessionId, socket: ws, resolve, reject, timer });
    ws.send(JSON.stringify({ id, action, params }));
  });
}
module.exports = { attach, createPairing, isConnected, registerSessionOwner, sendCommand, commandTimeoutMs, waitForReconnect };
