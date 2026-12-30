const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const WebSocket = require("ws");
const browserBridge = require("../server/deviceControl/browserBridge");

test("paired browser companion receives and returns tab commands", async (t) => {
  const server = http.createServer();
  browserBridge.attach(server);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  let client;
  t.after(async () => {
    if (client && client.readyState === WebSocket.OPEN) client.close();
    await new Promise((resolve) => server.close(resolve));
  });

  const sessionId = `test-${Date.now()}`;
  const pairToken = browserBridge.createPairing(sessionId);
  assert.equal(await browserBridge.waitForPairing("different-session"), false);
  const awaitingConnection = browserBridge.waitForPairing(sessionId);
  assert.equal(browserBridge.waitForPairing(sessionId), awaitingConnection);
  client = new WebSocket(
    `ws://127.0.0.1:${server.address().port}/ws/browser?sessionId=${sessionId}&pairToken=${pairToken}`
  );

  client.on("message", (raw) => {
    const command = JSON.parse(raw.toString());
    client.send(JSON.stringify({
      id: command.id,
      ok: true,
      result: { opened: true, reusedTab: true, url: command.params.url },
    }));
  });

  await new Promise((resolve, reject) => {
    client.once("open", resolve);
    client.once("error", reject);
  });
  assert.equal(browserBridge.isConnected(sessionId), true);
  assert.equal(await awaitingConnection, true);

  const result = await browserBridge.sendCommand(sessionId, "SIA_OPEN_URL", {
    url: "https://example.com/",
  });
  assert.deepEqual(result, { opened: true, reusedTab: true, url: "https://example.com/" });

  // A navigation reference is valid only on the socket that opened the
  // destination and until its next open. Older clients remain independent.
  client.removeAllListeners("message");
  const received = [];
  client.on("message", raw => {
    const command = JSON.parse(raw.toString());
    if (!command.id) return;
    received.push(command.type);
    const result = command.type === "SIA_OPEN_URL" ? { navigationId: command.id } : { title: "Page title" };
    client.send(JSON.stringify({ id: command.id, ok: true, result }));
  });
  const open = () => browserBridge.sendCommand(sessionId, "SIA_OPEN_URL", { url: "https://example.org/" });
  const { navigationId } = await open();
  const read = () => browserBridge.sendCommand(sessionId, "SIA_DEVICE_ACTION", {
    navigationId, action: "ui_read_screen", params: { titleOnly: true },
  });
  assert.equal((await read()).title, "Page title");
  await open();
  await assert.rejects(read(), /connection or page changed/);
  assert.deepEqual(received, ["SIA_OPEN_URL", "SIA_DEVICE_ACTION", "SIA_OPEN_URL"]);
});
