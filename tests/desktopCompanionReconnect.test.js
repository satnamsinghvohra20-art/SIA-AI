const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const desktopBridge = require("../server/deviceControl/desktopBridge");

function listen(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server.address().port);
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function waitFor(predicate, timeoutMs, message) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const check = async () => {
      if (await predicate()) return resolve();
      if (Date.now() - startedAt >= timeoutMs) return reject(new Error(message));
      setTimeout(() => { check().catch(reject); }, 25);
    };
    check();
  });
}

function createServer() {
  const server = http.createServer();
  const sockets = new Set();
  server.on("upgrade", (_request, socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  desktopBridge.attach(server);
  return { server, sockets };
}

async function stopServer(instance) {
  for (const socket of instance.sockets) socket.destroy();
  if (instance.server.listening) await close(instance.server);
}

test("desktop companion stays alive and reconnects after its server restarts", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-companion-reconnect-"));
  const statePath = path.join(tempDir, "desktop-companion.json");
  let serverInstance = createServer();
  const port = await listen(serverInstance.server);
  const sessionId = `reconnect-test-${Date.now()}`;
  const pairToken = desktopBridge.createPairing(sessionId);
  const child = spawn(process.execPath, [
    path.join(__dirname, "..", "desktop-companion", "agent.js"),
    `http://127.0.0.1:${port}`,
    sessionId,
    pairToken,
  ], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, SIA_DESKTOP_COMPANION_STATE_PATH: statePath },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.setEncoding("utf8").on("data", (value) => { output += value; });
  child.stderr.setEncoding("utf8").on("data", (value) => { output += value; });
  t.after(async () => {
    child.kill();
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
    await stopServer(serverInstance);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  await waitFor(async () => {
    try {
      const saved = JSON.parse(await fs.readFile(statePath, "utf8"));
      return Boolean(saved.credential);
    } catch { return false; }
  }, 15_000, "companion did not save its reconnect credential");
  await waitFor(() => output.includes("connected."), 15_000, "companion did not connect initially");

  const samePort = serverInstance.server.address().port;
  await stopServer(serverInstance);
  await waitFor(() => output.includes("disconnected"), 10_000, "companion did not detect the server disconnect");
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(child.exitCode, null, "companion process should stay alive while waiting to reconnect");

  // While a hosted deployment starts, its gateway can answer an upgrade
  // with HTTP 503 instead of refusing the TCP connection outright.
  const gateway = http.createServer((_req, res) => { res.writeHead(503); res.end(); });
  await listen(gateway, samePort);
  t.after(async () => { if (gateway.listening) await close(gateway); });
  await waitFor(() => (output.match(/disconnected/g) || []).length >= 3, 15_000, "temporary gateway response stalled reconnection");
  await close(gateway);
  serverInstance = createServer();
  await listen(serverInstance.server, samePort);
  await waitFor(() => desktopBridge.isConnected(sessionId) && output.match(/Companion connected\./g)?.length >= 2, 15_000, "companion did not reconnect after the server restarted");
  assert.equal(child.exitCode, null);
  const info = await desktopBridge.sendCommand(sessionId, "get_system_info");
  assert.equal(info.architecture, os.arch());
  assert.equal(info.hostname, os.hostname());
  assert.equal(info.totalMemMB, Math.round(os.totalmem() / 1024 / 1024));
});
