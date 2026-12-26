const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const os = require("node:os");
const { createHmac, randomUUID } = require("node:crypto");
const WebSocket = require("ws");
const bridge = require("../server/deviceControl/desktopBridge");
const { createDesktopPairingStore } = require("../server/deviceControl/desktopPairingStore");

async function serve(t, pairingStore, owner) {
  const server = http.createServer();
  bridge.attach(server, { pairingStore, expectedOwner: owner });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const sockets = [];
  async function stop() {
    for (const socket of sockets) if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(stop);
  function connect(name, { ticket, credential, session = "test" }) {
    const url = new URL("ws://127.0.0.1:" + server.address().port + "/ws/desktop");
    url.searchParams.set("sessionId", session);
    url.searchParams.set("ownerId", owner);
    if (ticket) url.searchParams.set("pairToken", ticket);
    const headers = { "X-SIA-Device-Name": name };
    if (credential) headers.Authorization = "Bearer " + credential;
    const ws = new WebSocket(url, { headers, handshakeTimeout: 2500 });
    sockets.push(ws);
    const calls = [];
    return new Promise((resolve, reject) => {
      ws.once("error", reject);
      ws.once("close", code => reject(new Error("Closed " + code)));
      ws.on("message", raw => {
        const frame = JSON.parse(raw);
        if (frame.type === "desktop_companion_credential") {
          resolve({ ws, credential: frame.credential, calls });
          return;
        }
        calls.push(frame.action);
        ws.send(JSON.stringify({ id: frame.id, ok: true, result: { name } }));
      });
    });
  }
  return { connect, stop };
}

test("switching computers revokes the old pairing and survives a server restart", { timeout: 15000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sia-target-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const createStore = () => createDesktopPairingStore({ directory, connectionString: "" });
  const owner = randomUUID();
  const gateway = await serve(t, createStore(), owner);
  const secret = process.env.SESSION_SECRET || "sia-fallback-" + (process.env.SIA_PASSWORD || "");
  const legacy = createHmac("sha256", secret).update("sia-desktop-credential-v1:" + owner).digest("hex");
  const original = await gateway.connect("Old-PC", { credential: legacy });
  const first = await gateway.connect("First-PC", { ticket: bridge.createPairing("test", owner) });
  assert.notEqual(first.credential, original.credential);
  const superseded = bridge.createPairing("test", owner);
  const otherBrowser = bridge.createPairing("browser2", owner);
  const pairingId = randomUUID();
  const ticket = bridge.createPairing("test", owner, pairingId);
  await assert.rejects(gateway.connect("Old-Code", { ticket: superseded }), /401/);
  assert.equal(bridge.connectionStatus("test", owner).deviceName, "First-PC");
  const probe = () => bridge.sendCommand("other-session", "get_system_info", {}, owner);
  assert.deepEqual(await probe(), { name: "First-PC" });
  const replaced = once(first.ws, "close");
  const second = await gateway.connect("Second-PC", { ticket });
  assert.equal((await replaced)[0], 4001);
  assert.notEqual(first.credential, second.credential);
  assert.deepEqual(bridge.connectionStatus("test", owner), { connected: true, pairingId, deviceName: "Second-PC" });
  await assert.rejects(gateway.connect("Old-PC", { credential: legacy }), /401/);
  await assert.rejects(gateway.connect("First-PC", { credential: first.credential }), /401/);
  await assert.rejects(gateway.connect("Other", { session: "browser2", ticket: otherBrowser }), /401/);
  await assert.rejects(gateway.connect("Replay", { ticket }), /401/);
  assert.deepEqual(await probe(), { name: "Second-PC" });
  assert.deepEqual(first.calls, ["get_system_info"]);
  assert.deepEqual(second.calls, ["get_system_info"]);
  await gateway.stop();
  assert.equal(await createStore().read(), pairingId);
  const restarted = await serve(t, createStore(), owner);
  await assert.rejects(restarted.connect("First-PC", { credential: first.credential }), /401/);
  await restarted.connect("Second-PC", { credential: second.credential });
  assert.deepEqual(await probe(), { name: "Second-PC" });
});

test("switching fails without displacing a working PC when saving fails", { timeout: 10000 }, async t => {
  const owner = randomUUID();
  let saved = false;
  const store = { async save() { if (saved) throw new Error("offline"); saved = true; } };
  const app = await serve(t, store, owner);
  await app.connect("Current", { ticket: bridge.createPairing("test", owner) });
  await assert.rejects(app.connect("New", { ticket: bridge.createPairing("test", owner) }), /1013/);
  assert.equal(bridge.connectionStatus("test", owner).deviceName, "Current");
  assert.deepEqual(await bridge.sendCommand("test", "get_system_info", {}, owner), { name: "Current" });
});

test("a pairing store outage cannot silently restore a legacy PC", { timeout: 10000 }, async t => {
  const owner = randomUUID();
  const app = await serve(t, { async read() { throw new Error("offline"); } }, owner);
  await assert.rejects(app.connect("Unknown", { credential: "invalid" }), /503/);
  assert.equal(bridge.isConnected("test", owner), false);
});

test("the database pairing store retries an interrupted setup and stores only an identifier", async () => {
  let attempts = 0;
  let row;
  function createClient() {
    return { async query(sql, args) {
      if (sql.startsWith("CREATE")) {
        if (!attempts++) throw new Error("offline");
        return [];
      }
      if (sql.startsWith("SELECT")) return row ? [row] : [];
      assert.match(sql, /^INSERT INTO sia_desktop_pairing/);
      assert.equal(args.length, 1);
      row = { pairing_id: args[0] };
    } };
  }
  const store = createDesktopPairingStore({ connectionString: "test", createClient });
  await assert.rejects(store.read(), /offline/);
  assert.equal(await store.read(), null);
  await assert.rejects(store.save("invalid"), /Invalid/);
  const id = randomUUID();
  await store.save(id);
  assert.equal(await store.read(), id);
  row = { pairing_id: "damaged" };
  await assert.rejects(store.read(), /Invalid/);
});
