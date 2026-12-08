const { WebSocketServer } = require("ws");
const { randomBytes, randomUUID } = require("crypto");
const pairs = new Map();
const clients = new Map();
const pending = new Map();

function createPairing(sessionId) {
  if (!sessionId) throw new Error("No SIA session is available.");
  const token = randomBytes(32).toString("hex");
  pairs.set(token, { sessionId, expires: Date.now() + 5 * 60_000 });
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
    pairs.delete(token);
    if (!pair || pair.expires < Date.now() || pair.sessionId !== sessionId) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.get(sessionId)?.close(4001, "New desktop companion connected");
      clients.set(sessionId, ws);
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
