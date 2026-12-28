const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const test = require("node:test");
const WebSocket = require("ws");
const mobileBridge = require("../server/deviceControl/mobileBridge");

const PAIR_TOKEN = "android-bridge-test-token";

async function setup(t) {
  const previousToken = process.env.ANDROID_PAIR_TOKEN;
  process.env.ANDROID_PAIR_TOKEN = PAIR_TOKEN;
  const server = http.createServer();
  const webSocketServer = mobileBridge.attach(server);
  const clients = new Set();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `ws://127.0.0.1:${server.address().port}/ws/mobile`;

  t.after(async () => {
    const closeClients = [...clients].map((client) => new Promise((resolve) => {
      if (client.readyState === WebSocket.CLOSED) return resolve();
      client.once("close", resolve);
      client.terminate();
    }));
    await Promise.all(closeClients);
    await new Promise((resolve) => webSocketServer.close(resolve));
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    if (previousToken === undefined) delete process.env.ANDROID_PAIR_TOKEN;
    else process.env.ANDROID_PAIR_TOKEN = previousToken;
  });

  function connect(sessionId, token = PAIR_TOKEN, authorization) {
    const url = new URL(baseUrl);
    url.searchParams.set("sessionId", sessionId);
    if (token !== null) url.searchParams.set("token", token);
    const socket = new WebSocket(url, { headers: authorization ? { Authorization: authorization } : {} });
    clients.add(socket);
    return socket;
  }

  return { connect, clients };
}

function nextMessage(socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for Android command")), 2000);
    socket.once("message", (raw) => {
      clearTimeout(timer);
      resolve(JSON.parse(raw.toString()));
    });
  });
}

test("Android bridge authenticates the pairing token and validates session ids", async (t) => {
  const { connect } = await setup(t);
  const rejectedSession = `bad_${Date.now()}`;
  const rejected = connect(rejectedSession, "wrong-token");
  const status = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for auth rejection")), 2000);
    rejected.on("unexpected-response", (_request, response) => {
      clearTimeout(timer);
      resolve(response.statusCode);
    });
    rejected.on("open", () => {
      clearTimeout(timer);
      resolve(101);
    });
    rejected.on("error", () => {});
  });
  assert.equal(status, 401);
  assert.equal(mobileBridge.isDeviceConnected(rejectedSession), false);

  const invalidSession = connect("bad session id");
  const invalidStatus = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for session rejection")), 2000);
    invalidSession.on("unexpected-response", (_request, response) => {
      clearTimeout(timer);
      resolve(response.statusCode);
    });
    invalidSession.on("open", () => {
      clearTimeout(timer);
      resolve(101);
    });
    invalidSession.on("error", () => {});
  });
  assert.equal(invalidStatus, 401);
});

test("Android pairing rejects empty configuration and never falls back from a bad header", async t => {
  const { connect } = await setup(t);
  for (const [expected, token, header] of [["", "", null], ["  ", "  ", null], [PAIR_TOKEN, PAIR_TOKEN, "Bearer wrong"]]) {
    process.env.ANDROID_PAIR_TOKEN = expected;
    const client = connect("test_pairing", token, header);
    const status = await new Promise(resolve => {
      client.once("open", () => resolve(101));
      client.once("error", () => {});
      client.once("unexpected-response", (_req, res) => { res.resume(); resolve(res.statusCode); });
    });
    assert.equal(status, 401);
  }
});

test("Android pairing accepts the header with no token in the URL", async t => {
  const { connect } = await setup(t);
  const client = connect("header_pairing", null, "Bearer " + PAIR_TOKEN);
  await once(client, "open");
  assert.equal(mobileBridge.isDeviceConnected("header_pairing"), true);
  const pending = mobileBridge.sendCommand("header_pairing", "read_screen");
  const { id } = await nextMessage(client);
  client.send(JSON.stringify({ id, ok: true }));
  await assert.rejects(pending, /no result/);
});

test("Android bridge sends commands and resolves only their matching connection response", async (t) => {
  const { connect } = await setup(t);
  const sessionId = `android_${Date.now()}`;
  const oldPhone = connect(sessionId);
  await once(oldPhone, "open");
  const phone = connect(sessionId);
  await once(phone, "open");
  assert.equal(mobileBridge.isDeviceConnected(sessionId), true);

  const commandPromise = mobileBridge.sendCommand(sessionId, "read_screen", { includeText: true });
  const command = await nextMessage(phone);
  assert.deepEqual({ type: command.type, params: command.params }, {
    type: "read_screen",
    params: { includeText: true },
  });

  oldPhone.send(JSON.stringify({ id: command.id, ok: true, result: { screen: "stale response" } }));
  let settled = false;
  commandPromise.finally(() => { settled = true; }).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(settled, false, "a superseded connection must not answer a command sent to the active phone");

  phone.send(JSON.stringify({ id: command.id, ok: true, result: { screen: "Home screen" } }));
  assert.deepEqual(await commandPromise, { screen: "Home screen" });
});

test("Android bridge rejects pending work immediately when its socket disconnects", async (t) => {
  const { connect } = await setup(t);
  const sessionId = `android_close_${Date.now()}`;
  const phone = connect(sessionId);
  await once(phone, "open");
  const command = mobileBridge.sendCommand(sessionId, "read_screen", {});
  await nextMessage(phone);

  const closed = once(phone, "close");
  phone.close();
  await assert.rejects(command, /disconnected before replying/);
  await closed;
  assert.equal(mobileBridge.isDeviceConnected(sessionId), false);
});

test("Android bridge rejects failed commands and invalid command arguments clearly", async (t) => {
  const { connect } = await setup(t);
  assert.equal(mobileBridge.isDeviceConnected("bad session"), false);
  await assert.rejects(mobileBridge.sendCommand("bad session", "read_screen", {}), /Invalid Android companion command/);

  const sessionId = `android_error_${Date.now()}`;
  const phone = connect(sessionId);
  await once(phone, "open");
  const command = mobileBridge.sendCommand(sessionId, "read_screen", {});
  const message = await nextMessage(phone);
  phone.send(JSON.stringify({ id: message.id, ok: false, error: "Accessibility service is disabled" }));
  await assert.rejects(command, /Accessibility service is disabled/);
  await assert.rejects(mobileBridge.sendCommand(sessionId, "bad type", {}), /Invalid Android companion command/);
  await assert.rejects(mobileBridge.sendCommand(sessionId, "read_screen", []), /Invalid Android companion command/);
});
