const { WebSocketServer } = require("ws");
const { createHmac, randomBytes, randomUUID, timingSafeEqual } = require("crypto");
const { SCREEN_CAPTURE_FOR_ANALYSIS_ACTION, PC_DICTATION_ACTION, PC_DICTATION_PREPARE, disconnectPending } = require("./companionProtocol");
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

function ownerCredential(ownerId, pairingId) {
  const secret = process.env.SESSION_SECRET || `sia-fallback-${process.env.SIA_PASSWORD || ""}`;
  const context = pairingId ? `sia-desktop-credential-v2:${ownerId}:${pairingId}` : `sia-desktop-credential-v1:${ownerId}`;
  return createHmac("sha256", secret).update(context).digest("hex");
}

function createPairing(sessionId, ownerId = null, pairingId = randomUUID()) {
  if (!sessionId) throw new Error("No SIA session is available.");
  for (const [token, pair] of pairs) {
    if (pair.expires <= Date.now() || (pair.sessionId === sessionId && pair.ownerId === ownerId)) pairs.delete(token);
  }
  for (const [pairedSessionId, credential] of credentials) {
    if (credential.expires <= Date.now() && !clients.has(pairedSessionId)) credentials.delete(pairedSessionId);
  }
  const token = randomBytes(32).toString("hex");
  pairs.set(token, { sessionId, ownerId, pairingId, expires: Date.now() + PAIR_TTL_MS });
  return token;
}

function registerSessionOwner(sessionId, ownerId) {
  if (sessionId && ownerId) sessionOwners.set(sessionId, ownerId);
}

function attach(server, { pairingStore, expectedOwner } = {}) {
  const wss = new WebSocketServer({ noServer: true });
  const switching = new Set();
  const activePairings = new Map();
  server.on("upgrade", async (req, socket, head) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname !== "/ws/desktop") return;
    // A client can close immediately on a rejected or delayed handshake.
    socket.once("error", () => socket.destroy());
    const token = url.searchParams.get("pairToken");
    const sessionId = url.searchParams.get("sessionId");
    const ownerId = url.searchParams.get("ownerId") || null;
    const pair = pairs.get(token);
    const authorization = req.headers.authorization || "";
    const presentedCredential = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    const reject = (status = "401 Unauthorized") => {
      if (!socket.destroyed) socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
    };
    if (!sessionId || (expectedOwner !== undefined && ownerId !== expectedOwner)) return reject();
    const key = ownerId ? "owner:" + ownerId : "session:" + sessionId;
    const isInitialPair = Boolean(pair && pair.expires >= Date.now() && pair.sessionId === sessionId && pair.ownerId === ownerId);
    if (!isInitialPair && !presentedCredential) return reject();
    if (switching.has(key)) return reject("503 Service Unavailable");
    if (ownerId && !isInitialPair && pairingStore && !activePairings.has(ownerId)) {
      try {
        const current = await pairingStore.read();
        if (socket.destroyed) return;
        if (switching.has(key)) return reject("503 Service Unavailable");
        if (!activePairings.has(ownerId)) activePairings.set(ownerId, current);
      } catch { return reject("503 Service Unavailable"); }
    }
    const pairingId = isInitialPair ? pair.pairingId : activePairings.get(ownerId);
    const storedCredential = ownerId ? { credential: ownerCredential(ownerId, pairingId), expires: Date.now() + RECONNECT_TTL_MS } : credentials.get(sessionId);
    const isReconnect = Boolean(
      storedCredential && storedCredential.expires >= Date.now() &&
      safeEqual(presentedCredential, storedCredential.credential)
    );
    if (!isInitialPair && !isReconnect) return reject();
    if (isInitialPair) pairs.delete(token);
    wss.handleUpgrade(req, socket, head, async (ws) => {
      ws.on("error", () => ws.terminate());
      if (isInitialPair && ownerId) {
        switching.add(key);
        try {
          if (pairingStore) await pairingStore.save(pairingId);
          activePairings.set(ownerId, pairingId);
          // Older, unconsumed commands must never switch the target back.
          for (const [otherToken, other] of pairs) {
            if (other.ownerId === ownerId) pairs.delete(otherToken);
          }
        } catch {
          ws.close(1013, "Could not save pairing. Request a new command.");
          return;
        } finally {
          switching.delete(key);
        }
      }
      const credential = isInitialPair && !ownerId ? newCredential(sessionId) : storedCredential.credential;
      const registry = ownerId ? ownerClients : clients;
      const registryKey = ownerId || sessionId;
      const previous = registry.get(registryKey);
      if (previous) {
        disconnectPending(pending, previous, "Desktop companion");
        previous.close(4001, "New desktop companion connected");
      }
      if (ws.readyState !== 1) {
        registry.delete(registryKey);
        return;
      }
      const name = req.headers["x-sia-device-name"];
      ws.deviceName = typeof name === "string" && /^[a-z0-9_. -]{1,63}$/i.test(name) ? name.trim() : "";
      ws.pairingId = pairingId || null;
      ws.connectionId = randomUUID();
      ws.canPrepareDictation = req.headers["x-sia-dictation-prepare"] === "1";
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

function connectionStatus(sessionId, ownerId = null) {
  const ws = resolveClient(sessionId, ownerId);
  if (ws?.readyState !== 1) return { connected: false };
  return { connected: true, pairingId: ws.pairingId, deviceName: ws.deviceName || null };
}

// The ID binds the following upload to the very same connection. It never
// grants access by itself. Older companions only accept the PCM command.
async function prepareDictation(sessionId, ownerId) {
  const ws = resolveClient(sessionId, ownerId);
  if (ws?.readyState !== 1) throw new Error("Your local SIA Desktop Companion is not connected.");
  if (ws.canPrepareDictation) {
    ws.preparingSpeech ??= sendCommand(sessionId, PC_DICTATION_PREPARE, {}, ownerId)
      .finally(() => { ws.preparingSpeech = null; });
    const result = await ws.preparingSpeech;
    if (result?.unavailable === true) return { unavailable: true };
    if (result?.ready !== true) throw new Error("Windows speech recognizer did not start.");
  }
  return { connectionId: ws.connectionId };
}

function commandTimeoutMs(action) {
  if (action === "local_model_infer") return 125_000;
  if (action === PC_DICTATION_PREPARE) return 95_000;
  if (action === PC_DICTATION_ACTION) return 55_000;
  if (action === "open_app" || action === "open_url" || action === "list_running_apps") return 60_000;
  if (action === "window_control" || action === "lock_workstation") return 45_000;
  if (action === "ui_read_screen") return 40_000;
  // A cold Windows PowerShell session can take its 60-second startup window
  // before the screenshot handler gets its own 20 seconds to capture.
  if (action === "take_screenshot") return 90_000;
  if (action === SCREEN_CAPTURE_FOR_ANALYSIS_ACTION) return 45_000;
  if (action === "set_volume" || action === "adjust_volume") return 60_000;
  return 20_000;
}

function sendCommand(sessionId, action, params = {}, ownerId = null, expectedConnection) {
  const ws = resolveClient(sessionId, ownerId);
  if (!ws || ws.readyState !== 1) return Promise.reject(new Error("Your local SIA Desktop Companion is not connected."));
  if (expectedConnection !== undefined && expectedConnection !== ws.connectionId) {
    return Promise.reject(new Error("Desktop connection changed before dictation."));
  }
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timeout = commandTimeoutMs(action);
    const timer = setTimeout(() => { pending.delete(id); reject(new Error("Local desktop companion timed out.")); }, timeout);
    pending.set(id, { sessionId, socket: ws, resolve, reject, timer });
    ws.send(JSON.stringify({ id, action, params }));
  });
}
module.exports = { attach, createPairing, isConnected, connectionStatus, registerSessionOwner, sendCommand, commandTimeoutMs, waitForReconnect, prepareDictation };
