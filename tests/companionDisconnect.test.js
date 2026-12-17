const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const WebSocket = require("ws");

for (const kind of ["browser", "desktop"]) {
  const bridge = require("../server/deviceControl/" + kind + "Bridge");
  test(kind + " replacement settles unconfirmed commands and never replays them", { timeout: 5000 }, async (t) => {
    const server = http.createServer();
    bridge.attach(server);
    const sockets = [];
    t.after(() => {
      for (const socket of sockets) socket.terminate();
      server.close();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const session = "disconnect-test-" + kind;
    async function connect() {
      const token = bridge.createPairing(session);
      const socket = new WebSocket("ws://127.0.0.1:" + server.address().port +
        "/ws/" + kind + "?sessionId=" + session + "&pairToken=" + token);
      sockets.push(socket);
      const received = [];
      const ready = once(socket, kind === "desktop" ? "message" : "open");
      socket.on("message", raw => {
        const payload = JSON.parse(raw);
        if (payload.id) received.push(payload);
      });
      await ready;
      return { socket, received };
    }
    const first = await connect();
    const delivered = once(first.socket, "message");
    const pending = assert.rejects(bridge.sendCommand(session, "unconfirmed"), /before confirming.*before retrying/);
    await delivered;
    assert.equal(first.received[0].type || first.received[0].action, "unconfirmed");
    const second = await connect();
    await pending;
    assert.equal(bridge.isConnected(session), true);
    const next = once(second.socket, "message");
    const reply = bridge.sendCommand(session, "fresh");
    await next;
    assert.deepEqual(second.received.map(item => item.type || item.action), ["fresh"]);
    second.socket.send(JSON.stringify({ id: second.received[0].id, ok: true, result: { confirmed: true } }));
    assert.deepEqual(await reply, { confirmed: true });
    const closing = assert.rejects(bridge.sendCommand(session, "last"), /disconnected before confirming/);
    second.socket.close();
    await closing;
  });
}
