const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..", "browser-companion");

function createBackgroundHarness({ tabs }) {
  const messageListeners = [];
  const sockets = [];
  const socketMessages = [];
  const tabMessages = [];
  let createdTabs = 0;

  class FakeWebSocket {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.listeners = new Map();
      sockets.push(this);
      setTimeout(() => {
        this.readyState = FakeWebSocket.OPEN;
        this.emit("open");
      }, 0);
    }
    addEventListener(type, listener, options = {}) {
      const listeners = this.listeners.get(type) || [];
      listeners.push({ listener, once: Boolean(options.once) });
      this.listeners.set(type, listeners);
    }
    emit(type, event = {}) {
      const listeners = this.listeners.get(type) || [];
      for (const entry of [...listeners]) {
        entry.listener(event);
        if (entry.once) this.listeners.set(type, (this.listeners.get(type) || []).filter((item) => item !== entry));
      }
    }
    send(data) { socketMessages.push(JSON.parse(data)); }
    close() {
      this.readyState = 3;
      this.emit("close");
    }
  }

  let backgroundListener;
  const api = {
    runtime: {
      onInstalled: { addListener() {} },
      onMessage: { addListener(listener) { messageListeners.push(listener); backgroundListener = listener; } },
    },
    tabs: {
      async query(options = {}) { return options.active ? tabs.filter((tab) => tab.active) : tabs; },
      async sendMessage(tabId, message) {
        tabMessages.push({ tabId, message });
        if (message.type === "SIA_REPAIR") {
          const target = tabs.find((tab) => tab.id === tabId);
          const pairMessage = {
            type: "SIA_PAIR",
            origin: new URL(target.url).origin,
            sessionId: target.sessionId,
            pairToken: `pair-${target.sessionId}`,
          };
          await new Promise((resolve) => backgroundListener(pairMessage, { tab: target }, resolve));
          return { ok: true, sessionId: target.sessionId };
        }
        if (message.type === "SIA_SESSION_STATUS") {
          return { sessionId: tabs.find((tab) => tab.id === tabId)?.sessionId || "" };
        }
        throw new Error("Unexpected tab message.");
      },
      async create() { createdTabs += 1; throw new Error("Reconnect must not create a tab."); },
      async update() { throw new Error("Reconnect must not navigate a tab."); },
    },
    permissions: { async contains() { return true; } },
  };

  const background = fs.readFileSync(path.join(root, "edge", "background.js"), "utf8");
  vm.runInNewContext(background, { browser: api, WebSocket: FakeWebSocket, URL, setTimeout, clearTimeout, Promise, Map, Date, Math, console });
  return {
    messageListeners,
    sockets,
    socketMessages,
    tabMessages,
    get createdTabs() { return createdTabs; },
    send(message) {
      return new Promise((resolve) => {
        const keepOpen = backgroundListener(message, { id: "popup" }, resolve);
        if (keepOpen !== true) resolve(undefined);
      });
    },
  };
}

test("browser companion popup can reconnect through an existing SIA tab without opening or navigating tabs", async () => {
  const harness = createBackgroundHarness({
    tabs: [{ id: 7, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/", sessionId: "live-session" }],
  });

  const result = await harness.send({ type: "SIA_RECONNECT" });

  assert.equal(result.connected, true, result.error);
  assert.equal(result.sessionId, "live-session");
  assert.equal(harness.createdTabs, 0);
  assert.deepEqual(harness.tabMessages.map((entry) => [entry.tabId, entry.message.type]), [[7, "SIA_REPAIR"]]);
  assert.equal(harness.sockets.length, 1);
});

test("browser companion answers server heartbeats on its WebSocket", async () => {
  const harness = createBackgroundHarness({
    tabs: [{ id: 7, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/", sessionId: "heartbeat-session" }],
  });

  const result = await harness.send({ type: "SIA_RECONNECT" });
  assert.equal(result.connected, true, result.error);
  harness.sockets[0].emit("message", { data: JSON.stringify({ type: "ping" }) });

  assert.deepEqual(harness.socketMessages, [{ type: "pong" }]);
});

test("browser companion reconnect explains when no SIA tab is open and does not create one", async () => {
  const harness = createBackgroundHarness({ tabs: [] });

  const result = await harness.send({ type: "SIA_RECONNECT" });

  assert.equal(result.connected, false);
  assert.match(result.error, /Open SIA in this browser and sign in/);
  assert.equal(harness.createdTabs, 0);
});

test("a dropped browser socket repairs the SIA tab that owns that session", async () => {
  const harness = createBackgroundHarness({
    tabs: [
      { id: 8, active: false, status: "complete", url: "https://sia-production-b745073e.up.railway.app/", sessionId: "other-session" },
      { id: 9, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/", sessionId: "matching-session" },
    ],
  });

  const initial = await harness.send({ type: "SIA_RECONNECT" });
  assert.equal(initial.connected, true);
  assert.equal(initial.sessionId, "matching-session");
  harness.sockets[0].close();

  const deadline = Date.now() + 1_000;
  while ((harness.sockets.length < 2 || harness.sockets[1].readyState !== 1) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  assert.equal(harness.sockets.length, 2, "the closed session should reconnect");
  const repairs = harness.tabMessages.filter((entry) => entry.message.type === "SIA_REPAIR");
  assert.deepEqual(repairs.map((entry) => entry.tabId), [9, 9]);
  assert.ok(harness.tabMessages.some((entry) => entry.tabId === 8 && entry.message.type === "SIA_SESSION_STATUS"));
});

test("Edge and Firefox content scripts return their paired session and share concurrent reconnects", async () => {
  for (const browser of ["edge", "firefox"]) {
    const listeners = [];
    let fetchCount = 0;
    let pairCount = 0;
    let finishFetch;
    const api = {
      runtime: {
        onMessage: { addListener(listener) { listeners.push(listener); } },
        async sendMessage(message) {
          if (message.type !== "SIA_PAIR") throw new Error("Unexpected runtime message.");
          pairCount += 1;
          return { ok: true };
        },
      },
    };
    const script = fs.readFileSync(path.join(root, browser, "sia-content.js"), "utf8");
    vm.runInNewContext(script, {
      browser: api,
      window: {},
      location: { origin: "https://sia-production-b745073e.up.railway.app" },
      fetch: async () => {
        fetchCount += 1;
        return new Promise((resolve) => {
          finishFetch = () => resolve({ ok: true, async json() { return { sessionId: `session-${browser}`, pairToken: "one-time-token" }; } });
        });
      },
      console,
      Promise,
      Math,
      clearTimeout,
      setTimeout,
    });

    const listener = listeners[0];
    const request = (message) => new Promise((resolve) => {
      const keepOpen = listener(message, {}, resolve);
      if (keepOpen !== true) resolve(undefined);
    });
    const [first, second] = await Promise.all([
      (async () => { const response = request({ type: "SIA_REPAIR" }); await Promise.resolve(); finishFetch(); return response; })(),
      request({ type: "SIA_REPAIR" }),
    ]);
    const status = await request({ type: "SIA_SESSION_STATUS" });

    assert.equal(first.ok, true, browser);
    assert.equal(second.ok, true, browser);
    assert.equal(first.sessionId, `session-${browser}`);
    assert.equal(second.sessionId, `session-${browser}`);
    assert.equal(status.sessionId, `session-${browser}`);
    assert.equal(fetchCount, 1, `${browser} should reuse the in-flight pairing request`);
    assert.equal(pairCount, 1, `${browser} should establish one socket connection`);
  }
});
