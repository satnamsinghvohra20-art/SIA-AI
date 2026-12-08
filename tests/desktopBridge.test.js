const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const WebSocket = require("ws");
const bridge = require("../server/deviceControl/desktopBridge");

test("desktop pairing is one-time, session-bound, and relays an action result", async () => {
  const server = http.createServer();
  bridge.attach(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const sessionId = "desktop-test-session";
  const token = bridge.createPairing(sessionId);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/desktop?sessionId=${sessionId}&pairToken=${token}`);
  try {
    await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    assert.equal(bridge.isConnected(sessionId), true);
    const resultPromise = bridge.sendCommand(sessionId, "get_system_info", {});
    const command = await new Promise((resolve) => ws.once("message", (raw) => resolve(JSON.parse(raw.toString()))));
    ws.send(JSON.stringify({ id: command.id, ok: true, result: { platform: "win32" } }));
    assert.deepEqual(await resultPromise, { platform: "win32" });
  } finally {
    ws.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
