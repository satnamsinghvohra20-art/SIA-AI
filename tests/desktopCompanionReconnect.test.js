const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const WebSocket = require("ws");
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
    env: { ...process.env, SIA_DESKTOP_COMPANION_STATE_PATH: statePath, SIA_DISABLE_DESKTOP_COMPANION_AUTOSTART: "1" },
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
  const disk = await desktopBridge.sendCommand(sessionId, "get_system_info", { includeStorage: true });
  const actual = await require("node:fs/promises").statfs(os.homedir());
  assert.equal(disk.diskTotalBytes, actual.blocks * actual.bsize);
  assert.ok(disk.diskFreeBytes >= 0 && disk.diskFreeBytes <= disk.diskTotalBytes);
});

test("desktop companion exits and closes local controls when replaced by a newer connection", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-companion-replaced-"));
  const statePath = path.join(tempDir, "desktop-companion.json");
  const serverInstance = createServer();
  const port = await listen(serverInstance.server);
  const sessionId = `replacement-test-${Date.now()}`;
  const ownerId = `replacement-owner-${Date.now()}`;
  const pairToken = desktopBridge.createPairing(sessionId, ownerId);
  const child = spawn(process.execPath, [
    "--require", require.resolve("./helpers/observeCompanionStartup.cjs"),
    path.join(__dirname, "..", "desktop-companion", "agent.js"),
    `http://127.0.0.1:${port}`,
    sessionId,
    pairToken,
    ownerId,
  ], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, SIA_DESKTOP_COMPANION_STATE_PATH: statePath, SIA_DISABLE_DESKTOP_COMPANION_AUTOSTART: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.setEncoding("utf8").on("data", (value) => { output += value; });
  child.stderr.setEncoding("utf8").on("data", (value) => { output += value; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    }
    await stopServer(serverInstance);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  await waitFor(async () => {
    try {
      const saved = JSON.parse(await fs.readFile(statePath, "utf8"));
      return Boolean(saved.credential);
    } catch { return false; }
  }, 15_000, "companion did not save its owner credential");
  await waitFor(() => output.includes("connected."), 15_000, "companion did not connect initially");
  await waitFor(() => output.includes("speech startup") &&
    (process.platform !== "win32" || output.includes("controls startup")), 60_000, "companion did not launch its helpers");
  assert.match(output, /speech startup after save, handlers deferred/);
  if (process.platform === "win32") assert.match(output, /controls startup after save, handlers deferred/);
  const saved = JSON.parse(await fs.readFile(statePath, "utf8"));

  const url = new URL(`/ws/desktop?sessionId=${encodeURIComponent(sessionId)}&ownerId=${encodeURIComponent(ownerId)}`, `ws://127.0.0.1:${port}`);
  const replacement = new WebSocket(url, { headers: { Authorization: `Bearer ${saved.credential}` } });
  t.after(() => { if (replacement.readyState === WebSocket.OPEN) replacement.close(); });
  const credentialPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("replacement connection did not receive its credential")), 3000);
    replacement.once("message", (raw) => {
      clearTimeout(timeout);
      resolve(JSON.parse(raw.toString()).credential);
    });
  });
  await new Promise((resolve, reject) => {
    replacement.once("open", resolve);
    replacement.once("error", reject);
  });
  assert.equal(await credentialPromise, saved.credential);
  await waitFor(() => output.includes("replaced this companion connection"), 5000, "old companion did not report replacement");
  await waitFor(() => child.exitCode !== null, 10_000, "replaced companion left its background process running");
  assert.equal(child.exitCode, 0);
  assert.match(output, /controls closed/);
  assert.match(output, /speech closed/);
});

test("desktop companion exits and closes local controls after its saved credential is rejected", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "sia-companion-rejected-"));
  const statePath = path.join(tempDir, "desktop-companion.json");
  const serverInstance = createServer();
  const port = await listen(serverInstance.server);
  const sessionId = `rejected-test-${Date.now()}`;
  await fs.writeFile(statePath, JSON.stringify({ origin: `http://127.0.0.1:${port}`, sessionId, credential: "invalid-test-credential" }));
  const child = spawn(process.execPath, [path.join(__dirname, "..", "desktop-companion", "agent.js")], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, SIA_DESKTOP_COMPANION_STATE_PATH: statePath, SIA_DISABLE_DESKTOP_COMPANION_AUTOSTART: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.setEncoding("utf8").on("data", (value) => { output += value; });
  child.stderr.setEncoding("utf8").on("data", (value) => { output += value; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    }
    await stopServer(serverInstance);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  await waitFor(() => output.includes("SIA rejected the companion credential"), 30_000, "companion did not report the rejected credential");
  await waitFor(() => child.exitCode !== null, 10_000, "rejected companion left its background process running");
  assert.equal(child.exitCode, 0);
});
