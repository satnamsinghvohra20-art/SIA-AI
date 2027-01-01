const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..", "browser-companion");

function createBackgroundHarness({ tabs, browser = "edge", timeoutMs = 10000, autoOpen = true }) {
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
      if (!autoOpen) return;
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
        if (message.type === "SIA_SESSION_CONNECTION_STATUS") {
          return { connected: false, sessionId: message.sessionId };
        }
        throw new Error("Unexpected tab message.");
      },
      async create() { createdTabs += 1; throw new Error("Reconnect must not create a tab."); },
      async update() { throw new Error("Reconnect must not navigate a tab."); },
    },
    permissions: { async contains() { return true; } },
  };

  const background = fs.readFileSync(path.join(root, browser, "background.js"), "utf8");
  const timer = (fn, ms) => setTimeout(fn, ms === 10000 ? timeoutMs : ms);
  vm.runInNewContext(background, { browser: api, WebSocket: FakeWebSocket, URL, setTimeout: timer, clearTimeout, Promise, Map, Date, Math, console });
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

function createBrowserActionHarness(browserName, initialTabs, { missingWhatsAppScript = false, numberMatches = true, occupied = false, whatsappScriptVersion = "1.5.12", whatsappDraft = false, checkResult, pageScript, siteAllowed = true } = {}) {
  const tabs = initialTabs.map((tab) => ({ ...tab }));
  let focusedWindow = tabs.find(t => t.active)?.windowId;
  const focused = [];
  const sockets = [];
  const websocketMessages = [];
  const tabMessages = [];
  const createdUrls = [];
  const scriptInjections = [];
  const updatedTabs = [];
  const updatedListeners = new Set();
  const reloaded = [];
  let onInstalled;
  let whatsappContentReady = !missingWhatsAppScript;
  let loadedWhatsAppScriptVersion = whatsappScriptVersion;
  let backgroundListener;
  let nextTabId = Math.max(0, ...tabs.map((tab) => tab.id || 0)) + 1;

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
      const handlers = this.listeners.get(type) || [];
      handlers.push({ listener, once: Boolean(options.once) });
      this.listeners.set(type, handlers);
    }
    async emit(type, event = {}) {
      const handlers = this.listeners.get(type) || [];
      for (const handler of [...handlers]) {
        await handler.listener(event);
        if (handler.once) this.listeners.set(type, (this.listeners.get(type) || []).filter((item) => item !== handler));
      }
    }
    send(data) { websocketMessages.push(JSON.parse(data)); }
  }

  const api = {
    runtime: {
      onInstalled: { addListener(fn) { onInstalled = fn; } },
      onMessage: { addListener(listener) { backgroundListener = listener; } },
      getManifest() { return { version: "1.5.12" }; },
    },
    windows: {
      async update(id, update) {
        assert.equal(update.focused, true);
        focused.push(id);
        focusedWindow = id;
      },
    },
    tabs: {
      async query(options = {}) {
        let result = tabs;
        if (options.active) result = result.filter((tab) => tab.active);
        if (options.lastFocusedWindow) result = result.filter(t => t.windowId === focusedWindow);
        if (options.url) {
          const patterns = Array.isArray(options.url) ? options.url : [options.url];
          result = result.filter((tab) => patterns.some((pattern) => {
            const prefix = String(pattern).replace(/\*.*$/, "");
            return String(tab.url || "").startsWith(prefix);
          }));
        }
        return result;
      },
      async update(tabId, changes) {
        const tab = tabs.find((item) => item.id === tabId);
        if (!tab) throw new Error(`Unknown tab ${tabId}`);
        const oldUrl = tab.url;
        Object.assign(tab, changes);
        if (changes.url && tab.slowUpdate) tab.url = oldUrl;
        if (changes.active) {
          for (const item of tabs) if (item.windowId === tab.windowId) item.active = item.id === tabId;
        }
        updatedTabs.push({ tabId, changes: { ...changes } });
        if (changes.url && !tab.slowUpdate) {
          tab.status = "complete";
          for (const listener of [...updatedListeners]) listener(tabId, { status: "complete" }, { ...tab });
        }
        return { ...tab };
      },
      async create({ url, active }) {
        const tab = { id: nextTabId++, url, active: Boolean(active), status: "complete" };
        if (active) for (const item of tabs) item.active = false;
        tabs.push(tab);
        createdUrls.push(url);
        return { ...tab };
      },
      async get(tabId) {
        const tab = tabs.find((item) => item.id === tabId);
        if (!tab) throw new Error(`Unknown tab ${tabId}`);
        return { ...tab };
      },
      async sendMessage(tabId, message) {
        tabMessages.push({ tabId, message });
        if (message.type === "SIA_WA_READY") {
          if (!whatsappContentReady) throw new Error("Could not establish connection. Receiving end does not exist.");
          return { ready: true, version: loadedWhatsAppScriptVersion };
        }
        if (message.type === "SIA_WA_CHECK_NUMBER") return checkResult || {
          matches: numberMatches, occupied: occupied || whatsappDraft, canNavigate: !numberMatches && message.select === true,
        };
        if (message.type === "SIA_WA_SEND") return { sent: true, verified: true };
        if (message.type === "SIA_PAGE_ACTION") return { ok: true, title: "Page in " + tabId };
        if (message.type === "SIA_WA_RESOLVE_CONTACT") return { contact: "Anuj Singh", ambiguous: false, matches: ["Anuj Singh"] };
        throw new Error(`Unexpected tab message ${message.type}`);
      },
      reload: async id => { reloaded.push(id); loadedWhatsAppScriptVersion = "1.5.12"; },
      onUpdated: {
        addListener(listener) { updatedListeners.add(listener); },
        removeListener(listener) { updatedListeners.delete(listener); },
      },
    },
    scripting: {
      async executeScript(details) {
        scriptInjections.push(details);
        if (pageScript && details.func) return [{ result: await pageScript(details, tabs) }];
        if (details.func) return [{ result: whatsappDraft }];
        if (details.files?.includes("whatsapp-content.js")) {
          whatsappContentReady = true;
          loadedWhatsAppScriptVersion = api.runtime.getManifest().version;
        }
      },
    },
    permissions: { async contains() { return siteAllowed; } },
  };

  const script = fs.readFileSync(path.join(root, browserName, "background.js"), "utf8");
  vm.runInNewContext(script, {
    browser: api,
    WebSocket: FakeWebSocket,
    URL,
    setTimeout,
    clearTimeout,
    Promise,
    Map,
    Set,
    Date,
    Math,
    console,
  });

  return {
    tabs,
    focused,
    completeUpdate(tab) {
      tab.status = "complete";
      for (const listener of [...updatedListeners]) listener(tab.id, { status: "complete" }, { ...tab });
    },
    tabMessages,
    createdUrls,
    scriptInjections,
    reloaded,
    install: reason => onInstalled({ reason }),
    updatedTabs,
    async connect() {
      return new Promise((resolve, reject) => {
        const keepOpen = backgroundListener({
          type: "SIA_PAIR",
          origin: "https://sia-production-b745073e.up.railway.app",
          sessionId: `action-session-${browserName}`,
          pairToken: "test-pair-token",
        }, {}, resolve);
        if (keepOpen !== true) reject(new Error("The companion did not start its connection."));
      });
    },
    async command(message) {
      const activeSocket = sockets.at(-1);
      if (!activeSocket) throw new Error("No test WebSocket was captured.");
      const previousCount = websocketMessages.length;
      await activeSocket.emit("message", { data: JSON.stringify(message) });
      const response = websocketMessages[previousCount];
      if (!response) throw new Error("The browser companion did not respond to the command.");
      return response;
    },
  };
}

for (const browser of ["edge", "firefox"]) {
  test(browser + " reuses YouTube, rejects ads, and requires measurable playback of the requested video", async () => {
    const url = "https://www.youtube.com/results?search_query=mountain%20demo%2042";
    const command = { id: "play", type: "SIA_OPEN_URL", params: { url, playVideo: true } };
    for (const scenario of ["playing", "new", "wrong", "ad", "stalled", "blocked", "changed", "changedQuery", "inactive", "denied"]) {
      let elapsed = 0, starts = 0;
      const tab = { id: 8, active: true, status: "complete", url: "https://www.youtube.com/" };
      const harness = createBrowserActionHarness(browser, scenario === "new" ? [] : [tab], {
        siteAllowed: scenario !== "denied",
        async pageScript({ func, args, target }, tabs) {
          const current = tabs.find(item => item.id === target.tabId);
          if (current.url === url) current.url = url.replaceAll("%20", "+");
          const link = (id, title) => ({
            href: "https://www.youtube.com/watch?v=" + id, textContent: title, getClientRects: () => [1],
            closest: selector => selector === "ytd-video-renderer" ? { querySelector: () => ({ textContent: "Demo" }) } : null,
          });
          const video = {
            paused: true, readyState: 4, get currentTime() { return scenario === "stalled" ? 0 : elapsed / 1000; },
            async play() {
              starts++;
              if (scenario === "blocked") throw new Error("Autoplay blocked");
              this.paused = false;
            },
          };
          const document = {
            querySelectorAll: () => [link("wrong123456", "Mountain 420"), link("fixture1234", scenario === "wrong" ? "River 42" : "Mountain 42")],
            getElementById: () => ({ matches: () => scenario === "ad", querySelector: () => video }),
          };
          const result = await vm.runInNewContext("(" + func.toString() + ")(...args)", {
            args, URL, document, location: { href: current.url }, Date: { now: () => elapsed },
            setTimeout(fn, delay) { elapsed += delay; fn(); },
          });
          if (scenario === "changed") current.url = "https://example.com/";
          if (scenario === "changedQuery") current.url = url.replace("42", "43");
          if (scenario === "inactive") current.active = false;
          return result;
        },
      });
      await harness.connect();
      const reply = await harness.command(command);
      assert.equal(reply.ok, ["playing", "new"].includes(scenario), scenario + " " + JSON.stringify(reply));
      assert.equal(harness.createdUrls.length, Number(scenario === "new"));
      assert.equal(harness.reloaded.length, 0);
      assert.ok(starts <= 1);
      if (reply.ok) {
        assert.equal(reply.result.videoId, "fixture1234");
        assert.equal(reply.result.advancedSeconds, 0.25);
        assert.equal(starts, 1);
      }
      if (scenario === "denied") assert.equal(harness.scriptInjections.length, 0);
      if (["denied", "ad", "wrong", "changed", "changedQuery", "inactive"].includes(scenario)) assert.equal(starts, 0);
    }
  });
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
  const matchingState = await harness.send({ type: "SIA_SESSION_CONNECTION_STATUS", sessionId: "live-session" });
  assert.equal(matchingState.connected, true);
  assert.equal(matchingState.sessionId, "live-session");
  const otherState = await harness.send({ type: "SIA_SESSION_CONNECTION_STATUS", sessionId: "another-session" });
  assert.equal(otherState.connected, false);
  assert.equal(otherState.sessionId, "another-session");
});

for (const browser of ["edge", "firefox"]) {
  const origin = "https://sia-production-b745073e.up.railway.app";
  const pairing = { type: "SIA_PAIR", origin, sessionId: "same-session", pairToken: "one-time" };
  test(browser + " concurrent tabs share a single opening socket per session", async () => {
    const h = createBackgroundHarness({ browser, tabs: [] });
    const responses = await Promise.all([h.send(pairing), h.send({ ...pairing, pairToken: "another-token" })]);
    assert.equal(responses.every(r => r.ok), true);
    assert.equal(h.sockets.length, 1);
    assert.equal((await h.send({ ...pairing, sessionId: "second-session" })).ok, true);
    assert.equal(h.sockets.length, 2);
  });

  test(browser + " expired handshakes are closed and can never answer late instructions", async () => {
    const h = createBackgroundHarness({ browser, tabs: [], autoOpen: false, timeoutMs: 15 });
    const result = await h.send(pairing);
    assert.match(result.error, /timed out/);
    const expired = h.sockets[0];
    assert.equal(expired.readyState, 3);
    const replacement = h.send({ ...pairing, pairToken: "renewed" });
    h.sockets[1].readyState = 1;
    h.sockets[1].emit("open");
    assert.equal((await replacement).ok, true);
    expired.readyState = 1;
    expired.emit("open");
    expired.emit("message", { data: JSON.stringify({ type: "ping" }) });
    expired.emit("close");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.socketMessages.length, 0);
    assert.equal(h.tabMessages.length, 0);
    assert.equal((await h.send({ type: "SIA_STATUS" })).sessionId, pairing.sessionId);
  });

  test(browser + " reconnect prefers a ready SIA tab and explains when every tab is asleep", async () => {
    const hidden = { id: 8, url: origin, status: "complete", discarded: true, sessionId: "sleeping" };
    const tabs = [hidden, { ...hidden, id: 9, discarded: false, frozen: true },
      { id: 10, url: origin, status: "complete", sessionId: "awake" }];
    const h = createBackgroundHarness({ browser, tabs });
    assert.equal((await h.send({ type: "SIA_RECONNECT" })).sessionId, "awake");
    assert.deepEqual(h.tabMessages.map(entry => entry.tabId), [10]);
    const sleeping = createBackgroundHarness({ browser, tabs: tabs.slice(0, 2) });
    const status = await sleeping.send({ type: "SIA_RECONNECT" });
    assert.equal(status.connected, false);
    assert.match(status.error, /switch to.*SIA tab/i);
    assert.equal(sleeping.createdTabs, 0);
    assert.equal(sleeping.tabMessages.length, 0);
  });
}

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

for (const browser of ["edge", "firefox"]) {
  for (const phase of ["fetch", "response body", "socket", "status"]) {
    test(browser + " recovers a stalled pairing " + phase + " without reloading or running tasks", async () => {
      const deadlines = new Map();
      let heartbeat, listener, stalled, requests = 0;
      const sent = [], retries = [];
      const tick = () => new Promise(resolve => setImmediate(resolve));
      const hold = signal => new Promise((resolve, reject) => {
        stalled = resolve;
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      const runtime = {
        onMessage: { addListener(fn) { listener = fn; } },
        sendMessage(message) {
          sent.push(message.type);
          if (message.type === "SIA_PAIR") {
            if (phase === "socket" && requests === 1) return hold();
            return Promise.resolve({ ok: true });
          }
          if (message.type === "SIA_SESSION_CONNECTION_STATUS") {
            if (phase === "status" && requests === 1) return hold();
            return Promise.resolve({ connected: true });
          }
          throw new Error("Unexpected command");
        },
      };
      vm.runInNewContext(fs.readFileSync(path.join(root, browser, "sia-content.js"), "utf8"), {
        browser: { runtime }, window: {}, console: { warn() {} },
        location: { origin: "https://sia-production-b745073e.up.railway.app" },
        AbortSignal: { timeout(ms) {
          const controller = new AbortController();
          deadlines.set(controller, ms);
          return controller.signal;
        } },
        async fetch(url, options) {
          assert.equal(url, "/api/browser-companion/pair");
          const index = ++requests;
          if (phase === "fetch" && index === 1) return hold(options.signal);
          return { ok: true, json: async () => {
            if (phase === "response body" && index === 1) return hold(options.signal);
            return {sessionId: "test-" + index, pairToken: "token-" + index};
          } };
        },
        setInterval(fn) { heartbeat = fn; return 1; },
        setTimeout(fn, ms) { retries.push({ fn, ms }); return retries.length; },
        clearTimeout() {},
      });
      await tick();
      if (phase === "status") { heartbeat(); await tick(); }
      assert.equal(typeof stalled, "function");
      assert.ok(deadlines.size, "an unanswered " + phase + " must have a deadline");
      for (const [controller, ms] of [...deadlines]) {
        assert.ok(ms > 0 && ms <= 15000);
        controller.abort();
      }
      await tick();
      if (phase !== "status") {
        assert.equal(retries.length, 1, "one automatic retry");
        assert.equal(retries[0].ms, 1000);
        retries[0].fn();
        await tick();
      }
      assert.equal(requests, 2);
      stalled({ok: true, connected: true});
      await tick();
      await heartbeat();
      const status = await new Promise(resolve => listener({type: "SIA_SESSION_STATUS"}, {}, resolve));
      assert.equal(status.sessionId, "test-2", "late completion cannot replace the recovered session");
      assert.equal(requests, 2);
      assert.equal(sent.filter(type => type === "SIA_PAIR").length, ["socket", "status"].includes(phase) ? 2 : 1);
      assert.ok(sent.every(type => ["SIA_PAIR", "SIA_SESSION_CONNECTION_STATUS"].includes(type)));
    });
  }
}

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
      AbortSignal,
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
      setInterval() { return 1; },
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

test("an invalidated companion stops its old timers instead of repeatedly pairing or refreshing", async () => {
  for (const browser of ["edge", "firefox"]) {
    for (const mode of ["id", "exception"]) {
      const script = fs.readFileSync(path.join(root, browser, "sia-content.js"), "utf8");
      let check, listener, requests = 0, stopped = 0, retries = 0;
      const runtime = {
        id: "fixture",
        onMessage: { addListener(fn) { listener = fn; } },
        async sendMessage(message) {
          if (message.type === "SIA_PAIR") return { ok: true };
          throw new Error("Extension context invalidated.");
        },
      };
      vm.runInNewContext(script, {
        AbortSignal,
        browser: { runtime }, window: {},
        location: { origin: "https://sia-production-b745073e.up.railway.app" },
        fetch: async () => {
          requests++;
          return { ok: true, json: async () => ({ sessionId: "fixture", pairToken: "dummy" }) };
        },
        console, setTimeout() { retries++; return 7; }, clearTimeout() {},
        setInterval(fn) { check = fn; return 42; },
        clearInterval(id) { assert.equal(id, 42); stopped++; },
      });
      await new Promise(resolve => setImmediate(resolve));
      if (mode === "id") runtime.id = undefined;
      assert.equal((await check()).retired, true);
      await check();
      assert.equal(listener({ type: "SIA_REPAIR" }, {}, assert.fail), false);
      assert.equal(stopped, 1);
      assert.equal(requests, 1);
      assert.equal(retries, 0);
    }
  }
});

test("focus recovery after sleep reconnects once, with no navigation or command replay", async () => {
  for (const browser of ["edge", "firefox"]) {
    const handlers = new Map();
    const calls = [];
    const listen = (name, fn) => handlers.set(name, fn);
    let paired = false;
    const document = { hidden: true, addEventListener: listen };
    const runtime = {
      onMessage: { addListener() {} },
      async sendMessage({ type }) {
        calls.push(type);
        if (type === "SIA_PAIR") { paired = true; return { ok: true }; }
        if (type === "SIA_SESSION_CONNECTION_STATUS") return { connected: paired };
        throw new Error("Unexpected action");
      },
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, browser, "sia-content.js"), "utf8"), {
      AbortSignal,
      browser: { runtime }, document, window: { addEventListener: listen },
      location: { origin: "https://sia-production-b745073e.up.railway.app" },
      fetch: async url => {
        assert.equal(url, "/api/browser-companion/pair");
        return { ok: true, async json() { return { sessionId: "one", pairToken: "token" }; } };
      },
      setInterval() { return 1; }, clearTimeout, setTimeout, console,
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ["SIA_PAIR"]);
    paired = false;
    await handlers.get("visibilitychange")();
    assert.equal(calls.length, 1);
    document.hidden = false;
    await Promise.all(["visibilitychange", "focus", "online", "pageshow"].map(name => handlers.get(name)()));
    assert.deepEqual(calls, ["SIA_PAIR", "SIA_SESSION_CONNECTION_STATUS", "SIA_PAIR"]);
    await handlers.get("focus")();
    assert.equal(calls.at(-1), "SIA_SESSION_CONNECTION_STATUS");
    assert.equal(calls.length, 4);
  }
});

test("Edge and Firefox content scripts re-pair when their session socket disappears", async () => {
  for (const browser of ["edge", "firefox"]) {
    const listeners = [];
    let fetchCount = 0;
    let pairCount = 0;
    let connected = true;
    let connectionCheck;
    const api = {
      runtime: {
        onMessage: { addListener(listener) { listeners.push(listener); } },
        async sendMessage(message) {
          if (message.type === "SIA_PAIR") {
            pairCount += 1;
            return { ok: true };
          }
          if (message.type === "SIA_SESSION_CONNECTION_STATUS") {
            return { connected, sessionId: message.sessionId };
          }
          throw new Error("Unexpected runtime message: " + message.type);
        },
      },
    };
    const script = fs.readFileSync(path.join(root, browser, "sia-content.js"), "utf8");
    vm.runInNewContext(script, {
      AbortSignal,
      browser: api,
      window: {},
      location: { origin: "https://sia-production-b745073e.up.railway.app" },
      fetch: async () => {
        fetchCount += 1;
        return { ok: true, async json() { return { sessionId: `session-${browser}-${fetchCount}`, pairToken: "one-time-token" }; } };
      },
      console,
      Promise,
      Math,
      clearTimeout,
      setTimeout,
      setInterval(callback, delay) { assert.equal(delay, 10_000); connectionCheck = callback; return 1; },
    });

    for (let i = 0; i < 10 && pairCount === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pairCount, 1, `${browser} should initially pair`);
    connected = false;
    await connectionCheck();
    assert.equal(pairCount, 2, `${browser} should establish a fresh session when its socket is lost`);
    assert.equal(fetchCount, 2, `${browser} should request a fresh one-time pairing token`);
  }
});

for (const browserName of ["edge", "firefox"]) {
  test(`${browserName} reuses a page in another window and keeps the next read on it`, async () => {
    const url = "https://example.org/library";
    for (const active of [true, false]) {
      const harness = createBrowserActionHarness(browserName, [
        { id: 1, windowId: 10, active: true, status: "complete", url: "https://other.example/" },
        { id: 2, windowId: 20, active, status: "complete", url },
      ]);
      await harness.connect();
      const opened = await harness.command({ id: "open", type: "SIA_OPEN_URL", params: { url } });
      assert.equal(opened.ok, true, opened.error);
      const read = await harness.command({ id: "read", type: "SIA_DEVICE_ACTION",
        params: { action: "ui_read_screen", navigationId: opened.result.navigationId, params: { titleOnly: true } } });
      assert.equal(read.result?.title, "Page in 2", read.error);
      assert.equal(harness.tabMessages[0].message.expectedUrl, url);
      assert.deepEqual(harness.focused, [20]);
      assert.deepEqual(harness.createdUrls, []);
      assert.deepEqual(harness.reloaded, []);
      assert.ok(harness.updatedTabs.every(t => !t.changes.url));
    }
  });

  test(`${browserName} checks permitted pages before confirming an open and stops on browser errors`, async () => {
    const url = "https://example.org/library";
    const harness = createBrowserActionHarness(browserName, [], {
      pageScript: details => {
        if (status === "offline") throw new Error("Frame with ID 0 is showing error page");
        const check = vm.runInNewContext("(" + details.func.toString() + ")", {
          location: { href: status === "changed" ? url + "/other" : url },
          document: { readyState: "complete", title: "Library" },
          performance: { getEntriesByType: type => type === "navigation" ? [{ responseStatus: status }] : [] },
        });
        return check(...details.args);
      },
    });
    await harness.connect();
    let status;
    const open = () => harness.command({ id: "open", type: "SIA_OPEN_URL", params: { url } });
    for (status of [401, 403, 404, 429, 500, 503, "offline"]) {
      const result = await open();
      assert.equal(result.ok, false, "must reject " + status);
      assert.match(result.error, status === "offline" ? /browser could not load/i : new RegExp("HTTP " + status));
      assert.doesNotMatch(result.error, /Frame with ID|Library/);
    }
    status = "changed";
    const changed = await open();
    assert.equal(changed.ok, false);
    assert.match(changed.error, /page changed/i);
    status = 200;
    const success = await open();
    assert.equal(success.ok, true, success.error);
    assert.doesNotMatch(JSON.stringify(success), /Library/);
    assert.deepEqual(harness.createdUrls, [url]);
    assert.deepEqual(harness.reloaded, []);
    const limited = createBrowserActionHarness(browserName, [], { siteAllowed: false });
    await limited.connect();
    const navigation = await limited.command({ id: "open", type: "SIA_OPEN_URL", params: { url } });
    assert.equal(navigation.ok, true, navigation.error);
    assert.deepEqual(limited.scriptInjections, []);
  });

  test(`${browserName} rechecks a YouTube search when its address changes during the load probe`, async () => {
    const url = "https://www.youtube.com/results?search_query=how%20rainbows%20form";
    const final = url.replaceAll("%20", "+");
    const run = async next => {
      let probes = 0;
      const harness = createBrowserActionHarness(browserName, [], {
        pageScript: (details, tabs) => {
          if (++probes === 1) {
            tabs[0].url = next;
            return "changed";
          }
          return true;
        },
      });
      await harness.connect();
      const opened = harness.command({ id: "search", type: "SIA_OPEN_URL", params: { url } });
      return { harness, opened, probes: () => probes };
    };
    const good = await run(url + "&themeRefresh=1");
    // A theme refresh can last longer than thirty 100 ms polls. It is
    // still the same search, within the normal page-load deadline.
    const settle = setTimeout(() => { good.harness.tabs[0].url = final; }, 3900);
    try {
      const response = await good.opened;
      assert.equal(response.ok, true, response.error);
      assert.equal(good.probes(), 2);
      const read = () => good.harness.command({ id: "read", type: "SIA_DEVICE_ACTION",
        params: {action: "ui_read_screen", params: {titleOnly: true}, navigationId: response.result.navigationId} });
      assert.equal((await read()).ok, true);
      assert.equal(good.harness.tabMessages[0].message.expectedUrl, final);
      good.harness.tabs[0].url = url;
      assert.equal((await read()).ok, false, "the verified page is pinned after opening");
      assert.equal(good.harness.tabMessages.length, 1);
      assert.deepEqual(good.harness.createdUrls, [url]);
      assert.deepEqual(good.harness.reloaded, []);
    } finally { clearTimeout(settle); }
    for (const changed of [final + "&sp=abc", final.replace("how+", "how%2B"), final + "#other",
      final.replace("form", "change"), "https://example.org/"]) {
      const attempt = await run(changed);
      const response = await attempt.opened;
      assert.equal(response.ok, false);
      assert.match(response.error, /page changed/);
      assert.equal(attempt.probes(), 1);
      assert.deepEqual(attempt.harness.tabMessages, []);
    }
  });

  test(`${browserName} reuses a YouTube search after spaces are normalized but preserves real query changes`, async () => {
    const base = "https://www.youtube.com/results?search_query=";
    const current = base + "classical+music";
    const harness = createBrowserActionHarness(browserName, [
      { id: 2, active: false, status: "complete", url: current },
    ]);
    await harness.connect();
    const open = query => harness.command({ id: "search", type: "SIA_OPEN_URL", params: { url: base + query } });
    const same = await open("classical%20music");
    assert.equal(same.ok, true, same.error);
    assert.equal(same.result.reusedTab, true);
    assert.equal(harness.updatedTabs.filter(update => update.changes.url).length, 0);
    assert.equal(harness.tabs[0].url, current);
    for (const query of ["classical%2Bmusic", "classical+music&sp=abc", "jazz"]) {
      assert.equal((await open(query)).ok, true);
      assert.equal(harness.updatedTabs.at(-1).changes.url, base + query);
    }
    assert.deepEqual(harness.createdUrls, []);
    assert.deepEqual(harness.reloaded, []);
  });

  test(`${browserName} reuses a tab without waiting for unrelated assets or accepting the previous page`, async () => {
    const oldUrl = "https://example.org/first";
    const url = "https://example.org/second";
    const harness = createBrowserActionHarness(browserName, [
      { id: 5, active: true, status: "complete", url: oldUrl, slowUpdate: true },
    ], { pageScript: details => details.args?.[0] === url });
    await harness.connect();
    const opening = harness.command({ id: "second", type: "SIA_OPEN_URL", params: { url } });
    await new Promise(resolve => setImmediate(resolve));
    const tab = harness.tabs[0];
    assert.equal(harness.updatedTabs[0].changes.url, url);
    assert.equal(tab.url, oldUrl);
    Object.assign(tab, { url, status: "loading" });
    const timer = setTimeout(() => harness.completeUpdate(tab), 3500);
    try {
      const opened = await opening;
      assert.equal(opened.ok, true, opened.error);
      assert.equal(tab.status, "loading");
      assert.equal(opened.result.reusedTab, true);
      const read = await harness.command({ id: "title", type: "SIA_DEVICE_ACTION",
        params: { action: "ui_read_screen", navigationId: opened.result.navigationId, params: { titleOnly: true } } });
      assert.equal(read.ok, true, read.error);
      assert.equal(harness.tabMessages[0].message.expectedUrl, url);
      assert.deepEqual(harness.createdUrls, []);
    } finally { clearTimeout(timer); }
  });

  test(`${browserName} only trusts a streaming title on a visible successful document with a body`, async () => {
    const url = "https://example.org/stream";
    let probe;
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url },
    ], { pageScript: details => {
      probe = ({ status = 200, title = "Catalogue", hidden = false, body = {}, href = url } = {}) =>
        vm.runInNewContext("(" + details.func.toString() + ")(expected)", {
          expected: url, location: { href }, document: { readyState: "loading", title, hidden, body },
          performance: { getEntriesByType: () => [{ responseStatus: status }] },
        });
      return probe();
    } });
    await harness.connect();
    const opened = await harness.command({ id: "stream", type: "SIA_OPEN_URL", params: { url } });
    assert.equal(opened.ok, true, opened.error);
    assert.equal(probe(), "streaming");
    assert.equal(probe({ status: 0 }), false);
    assert.equal(probe({ status: 302 }), false);
    assert.equal(probe({ hidden: true }), false);
    assert.equal(probe({ body: null }), false);
    assert.equal(probe({ title: " " }), false);
    assert.equal(probe({ title: "Client Challenge" }), "challenge");
    assert.equal(probe({ status: 403 }), 403);
    assert.equal(probe({ status: 503 }), 503);
    assert.equal(probe({ href: url + "/other" }), "changed");
  });

  test(`${browserName} binds a streaming page after its initial fragment and rejects later changes`, async () => {
    const url = "https://example.org/map";
    const tab = { id: 5, active: true, status: "loading", url };
    let probes = 0;
    const harness = createBrowserActionHarness(browserName, [tab], {
      pageScript: () => {
        if (++probes === 1) {
          setImmediate(() => { harness.tabs[0].url = url + "#initial"; });
          return "streaming";
        }
        return true;
      },
    });
    await harness.connect();
    const opened = await harness.command({ id: "map", type: "SIA_OPEN_URL", params: { url } });
    assert.equal(opened.ok, true, opened.error);
    const read = () => harness.command({ id: "title", type: "SIA_DEVICE_ACTION",
      params: { action: "ui_read_screen", navigationId: opened.result.navigationId, params: { titleOnly: true } } });
    assert.equal((await read()).ok, true);
    assert.equal(harness.tabMessages[0].message.expectedUrl, url + "#initial");
    harness.tabs[0].url = url + "#different";
    assert.match((await read()).error, /page changed/);
    assert.equal(harness.tabMessages.length, 1);
  });

  test(`${browserName} will not follow a different path, query or requested fragment while streaming`, async () => {
    const url = "https://example.org/catalogue";
    await Promise.all([[url, url + "/new"], [url, url + "?page=2"], [url + "#one", url + "#two"]]
      .map(async ([initial, replacement]) => {
        const harness = createBrowserActionHarness(browserName, [
          { id: 5, active: true, status: "loading", url: initial },
        ], { pageScript: () => {
          setImmediate(() => { harness.tabs[0].url = replacement; });
          return "streaming";
        } });
        await harness.connect();
        const opened = await harness.command({ id: "redirect", type: "SIA_OPEN_URL", params: { url: initial } });
        assert.equal(opened.ok, false);
        assert.match(opened.error, /page changed/);
        assert.equal(harness.tabMessages.length, 0);
      }));
  });

  test(`${browserName} reads an interactive title without waiting for slow page assets`, async () => {
    const url = "https://example.org/slow";
    let observed = 0;
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "loading", url },
    ], { pageScript: details => {
      observed++;
      assert.equal(details.injectImmediately, true);
      const probe = vm.runInNewContext("(" + details.func.toString() + ")", {
        location: { href: url }, document: { readyState: "interactive", title: "Page in 1", hidden: false },
      });
      assert.equal(probe("https://other.example/"), "changed");
      return probe(...details.args);
    } });
    await harness.connect();
    const fallback = setTimeout(() => { harness.tabs[0].status = "complete"; }, 3500);
    try {
      const opened = await harness.command({ id: "early", type: "SIA_OPEN_URL", params: { url } });
      assert.equal(opened.ok, true, opened.error);
      assert.equal(harness.tabs[0].status, "loading", "must not wait for every resource");
      assert.ok(observed);
      const read = () => harness.command({ id: "read", type: "SIA_DEVICE_ACTION",
        params: { action: "ui_read_screen", navigationId: opened.result.navigationId, params: { titleOnly: true } } });
      assert.equal((await read()).result?.title, "Page in 1");
      harness.tabs[0].pendingUrl = "https://other.example/";
      assert.equal((await read()).ok, false);
      assert.equal(harness.tabMessages.length, 1);
    } finally { clearTimeout(fallback); }
  });

  test(`${browserName} waits for a sleeping tab to wake without reloading or creating a tab`, async () => {
    const url = "https://example.org/paused";
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: false, discarded: true, status: "complete", url },
    ]);
    await harness.connect();
    const opening = harness.command({ id: "wake", type: "SIA_OPEN_URL", params: { url } });
    let finished = false;
    opening.then(() => { finished = true; });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(harness.tabs[0].active, true);
    assert.equal(finished, false);
    harness.tabs[0].discarded = false;
    assert.equal((await opening).ok, true);
    assert.equal(harness.updatedTabs.length, 1);
    assert.equal(harness.updatedTabs[0].changes.url, undefined);
    assert.deepEqual(harness.reloaded, []);
    assert.deepEqual(harness.createdUrls, []);
  });

  test(`${browserName} does not act on a different tab or a different page in the same tab`, async () => {
    const url = "https://example.org/library";
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url },
      { id: 2, active: false, status: "complete", url: "https://other.example/" },
    ]);
    await harness.connect();
    const opened = await harness.command({ id: "first-page", type: "SIA_OPEN_URL", params: { url } });
    const read = () => harness.command({ id: "read", type: "SIA_DEVICE_ACTION",
      params: { action: "ui_read_screen", navigationId: opened.result.navigationId, params: { titleOnly: true } } });
    harness.tabs[0].active = false;
    harness.tabs[1].active = true;
    assert.equal((await read()).ok, false);
    harness.tabs[1].active = false;
    harness.tabs[0].active = true;
    harness.tabs[0].url += "/another";
    assert.equal((await read()).ok, false);
    harness.tabs[0].url = url;
    await harness.command({ id: "another-plan", type: "SIA_OPEN_URL", params: { url } });
    const beforeStaleRead = harness.scriptInjections.length;
    assert.equal((await read()).ok, false);
    assert.equal(harness.scriptInjections.length, beforeStaleRead);
    assert.equal(harness.scriptInjections.some(d => d.files), false);
    assert.deepEqual(harness.tabMessages, []);
  });

  test(`${browserName} companion reuses an open tab for the requested website`, async () => {
    const targetUrl = "https://amazon.in/dp/example-item";
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url: "https://mail.google.com/mail/u/0/#inbox" },
      { id: 2, active: false, status: "complete", url: "https://www.amazon.in/" },
    ]);
    assert.equal((await harness.connect()).ok, true);

    const response = await harness.command({
      id: "reuse-existing-site",
      type: "SIA_OPEN_URL",
      params: { url: targetUrl },
    });

    assert.equal(response.ok, true, response.error);
    assert.equal(response.result.reusedTab, true);
    assert.equal(response.result.tabId, 2);
    assert.equal(harness.tabs.length, 2);
    assert.deepEqual(harness.createdUrls, []);
    assert.equal(harness.tabs.find((tab) => tab.id === 2).url, targetUrl);
  });

  test(`${browserName} companion opens a new tab only when the requested site is absent`, async () => {
    const targetUrl = "https://www.flipkart.com/search?q=phone";
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url: "https://mail.google.com/mail/u/0/#inbox" },
    ]);
    assert.equal((await harness.connect()).ok, true);

    const response = await harness.command({
      id: "open-missing-site",
      type: "SIA_OPEN_URL",
      params: { url: targetUrl },
    });

    assert.equal(response.ok, true, response.error);
    assert.equal(response.result.reusedTab, false);
    assert.equal(harness.tabs.length, 2);
    assert.deepEqual(harness.createdUrls, [targetUrl]);
  });

  test(`${browserName} reuses an exact open page and leaves a different active page on that site alone`, async () => {
    const url = "https://example.org/products/headphones";
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url: "https://example.org/cart" },
      { id: 2, status: "complete", url },
      { id: 3, status: "complete", url: "https://web.whatsapp.com/send?phone=919876543210" },
    ]);
    await harness.connect();
    const result = await harness.command({ id: "open", type: "SIA_OPEN_URL", params: { url } });
    assert.equal(result.result.tabId, 2);
    const existing = await harness.command({ id: "wa", type: "SIA_OPEN_URL", params: { url: "https://web.whatsapp.com/" } });
    assert.equal(existing.result.tabId, 3);
    assert.equal(existing.result.url, harness.tabs[2].url);
    assert.ok(harness.updatedTabs.every(item => !item.changes.url));
    assert.deepEqual(harness.createdUrls, []);
  });
  test(`${browserName} opening WhatsApp favors a live conversation over a sleeping homepage or marketing site`, async () => {
    const chat = "https://web.whatsapp.com/send?phone=919876543210";
    for (const reuseOnly of [false, true]) {
      const harness = createBrowserActionHarness(browserName, [
        { id: 1, active: true, status: "complete", url: "https://www.whatsapp.com/" },
        { id: 2, status: "complete", url: "https://web.whatsapp.com/", discarded: true },
        { id: 3, status: "complete", url: chat },
      ]);
      await harness.connect();
      const command = { type: "SIA_OPEN_URL", params: { url: "https://web.whatsapp.com/", reuseOnly } };
      const opened = await harness.command({ id: "open-chat", ...command });
      assert.equal(opened.result.tabId, 3);
      const again = await harness.command({ id: "open-again", ...command });
      assert.equal(again.result.tabId, 3);
      assert.equal(harness.tabs[2].url, chat);
      assert.equal(harness.updatedTabs.length, 1);
      assert.equal(harness.updatedTabs[0].changes.url, undefined);
      assert.deepEqual(harness.reloaded, []);
      assert.deepEqual(harness.createdUrls, []);
    }
  });
  test(`${browserName} prefers the ready WhatsApp chat over a discarded tab`, async () => {
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/" },
      { id: 2, status: "complete", url: "https://web.whatsapp.com/", discarded: true },
      { id: 3, status: "complete", url: "https://web.whatsapp.com/" },
    ]);
    await harness.connect();
    const result = await harness.command({ id: "active", type: "send_whatsapp", params: { to: "Example", message: "Fixture" } });
    assert.ok(result.ok);
    assert.ok(harness.tabMessages.every(m => m.tabId === 3));
    assert.ok(harness.updatedTabs.every(item => item.tabId !== 2 && !item.changes.url));
  });
  test(`${browserName} companion updates attach in place without refreshing chat tabs`, async () => {
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/" },
      { id: 2, status: "complete", url: "https://web.whatsapp.com/" },
      { id: 3, status: "complete", url: "https://unrelated.example/" },
      { id: 4, status: "complete", url: "https://web.whatsapp.com/", discarded: true },
    ]);
    await harness.install("update");
    await new Promise(r => setTimeout(r, 300));
    assert.deepEqual(harness.reloaded, []);
    assert.deepEqual(harness.createdUrls, []);
    assert.deepEqual(harness.updatedTabs, []);
    assert.deepEqual(harness.scriptInjections.map(d => [d.target.tabId, d.files[0]]),
      [[1, "sia-content.js"], [2, "whatsapp-content.js"]]);
  });
  test(`${browserName} direct phone numbers reuse the WhatsApp tab through the direct-chat route and leave drafts untouched`, async () => {
    for (const to of ["+919876543210", "+12125551234", "+447911123456", "+4915112345678"]) {
      const number = to.replace(/\D/g, "");
      for (const occupied of [false, true]) {
        const current = "https://web.whatsapp.com/";
        const harness = createBrowserActionHarness(browserName, [
          { id: 1, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/" },
          { id: 2, active: false, status: "complete", url: current },
        ], { numberMatches: false, occupied });
        await harness.connect();
        const result = await harness.command({ id: "switch", type: "send_whatsapp",
          params: { to, number, message: "Fixture only" } });
        assert.equal(result.ok, !occupied, to);
        assert.deepEqual(harness.createdUrls, [], to);
        const navigation = harness.updatedTabs.filter(item => item.changes.url);
        assert.equal(navigation.length, occupied ? 0 : 1, to);
        if (!occupied) {
          assert.equal(navigation[0].tabId, 2, to);
          assert.equal(navigation[0].changes.url, `https://web.whatsapp.com/send?phone=${number}`, to);
        }
        const sends = harness.tabMessages.filter(t => t.message.type === "SIA_WA_SEND");
        assert.equal(sends.length, occupied ? 0 : 1, to);
        if (!occupied) assert.equal(sends[0].message.params.number, number, to);
      }
    }
  });
  test(`${browserName} formats and Indian trunk prefixes always use the direct-number route`, async () => {
    for (const [to, number] of [
      ["+91 98765‑43210", "919876543210"],
      ["＋９１ ９８７６５ ４３２１０", "919876543210"],
      ["0091 98765 43210", "919876543210"],
      ["09876543210", "919876543210"],
      ["9876543210", "919876543210"],
    ]) {
      const harness = createBrowserActionHarness(browserName, [
        { id: 1, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/" },
        { id: 2, active: false, status: "complete", url: "https://web.whatsapp.com/" },
      ], { numberMatches: false });
      await harness.connect();
      const result = await harness.command({ id: "formatted-number", type: "send_whatsapp",
        params: { to, message: "Fixture only" } });
      assert.equal(result.ok, true, `${to}: ${result.error}`);
      assert.deepEqual(harness.createdUrls, []);
      assert.equal(harness.updatedTabs.some(item => item.changes.url === `https://web.whatsapp.com/send?phone=${number}`), true, to);
      assert.equal(harness.tabMessages.some(item => item.message.type === "SIA_WA_RESOLVE_CONTACT"), false, to);
    }
  });
  test(`${browserName} replaces a stale WhatsApp helper in place before direct-number routing`, async () => {
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/" },
      { id: 2, active: false, status: "complete", url: "https://web.whatsapp.com/" },
    ], { numberMatches: false, whatsappScriptVersion: "1.5.5" });
    await harness.connect();
    const result = await harness.command({ id: "stale-number-script", type: "send_whatsapp",
      params: { to: "+919876543210", message: "Fixture only" } });
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(harness.reloaded, []);
    assert.equal(harness.scriptInjections[0].files[0], "whatsapp-content.js");
    assert.deepEqual(harness.createdUrls, []);
    assert.equal(harness.updatedTabs.some(item => item.changes.url === "https://web.whatsapp.com/send?phone=919876543210"), true);
    assert.equal(harness.tabMessages.some(item => item.message.type === "SIA_WA_SEND"), true);
  });
  test(`${browserName} leaves a WhatsApp draft untouched when the page helper is stale`, async () => {
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/" },
      { id: 2, active: false, status: "complete", url: "https://web.whatsapp.com/" },
    ], { whatsappScriptVersion: "1.5.5", whatsappDraft: true });
    await harness.connect();
    const result = await harness.command({ id: "stale-number-script-draft", type: "send_whatsapp",
      params: { to: "+919876543210", message: "Fixture only" } });
    assert.equal(result.ok, false);
    assert.match(result.error, /draft.*left it untouched/i);
    assert.deepEqual(harness.reloaded, []);
    assert.equal(harness.tabMessages.some(item => item.message.type === "SIA_WA_SEND"), false);
  });
  test(`${browserName} rejects malformed phone-number lengths without opening or sending`, async () => {
    for (const to of ["+123456", "+1234567890123456"]) {
      const harness = createBrowserActionHarness(browserName, [
        { id: 1, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/" },
        { id: 2, active: false, status: "complete", url: "https://web.whatsapp.com/" },
      ]);
      await harness.connect();
      const result = await harness.command({ id: "invalid-number", type: "send_whatsapp",
        params: { to, message: "Fixture only" } });
      assert.equal(result.ok, false, to);
      assert.match(result.error, /7 to 15 digits/i, to);
      assert.deepEqual(harness.updatedTabs.filter(item => item.changes.url), [], to);
      assert.equal(harness.tabMessages.some(item => item.message.type === "SIA_WA_SEND"), false, to);
    }
  });
  test(`${browserName} explicit disambiguating numbers use the direct chat route instead of contact search`, async () => {
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/" },
      { id: 2, active: false, status: "complete", url: "https://web.whatsapp.com/" },
    ], { numberMatches: false });
    await harness.connect();
    const result = await harness.command({ id: "named-number", type: "send_whatsapp",
      params: { to: "Anuj Singh", number: "919876543210", message: "Fixture only" } });
    assert.equal(result.ok, true, result.error);
    const navigation = harness.updatedTabs.filter(item => item.changes.url);
    assert.equal(navigation.length, 1);
    assert.equal(navigation[0].changes.url, "https://web.whatsapp.com/send?phone=919876543210");
    const send = harness.tabMessages.find(item => item.message.type === "SIA_WA_SEND");
    assert.equal(send.message.params.number, "919876543210");
  });
  test(`${browserName} WhatsApp send reuses its existing tab and restores the prior active tab`, async () => {
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url: "https://mail.google.com/mail/u/0/#inbox" },
      { id: 2, active: false, status: "complete", url: "https://web.whatsapp.com/" },
    ]);
    assert.equal((await harness.connect()).ok, true);

    const response = await harness.command({
      id: "send-in-existing-whatsapp",
      type: "send_whatsapp",
      params: { to: "Anuj", message: "Hey bro." },
    });

    assert.equal(response.ok, true, response.error);
    assert.equal(response.result.reusedTab, true);
    assert.equal(response.result.createdNewTab, false);
    assert.equal(harness.tabs.length, 2);
    assert.deepEqual(harness.createdUrls, []);
    assert.deepEqual(harness.tabMessages.map(({ tabId, message }) => [tabId, message.type]), [[2, "SIA_WA_READY"], [2, "SIA_WA_SEND"]]);
    assert.equal(harness.tabs.find((tab) => tab.id === 1).active, true);
  });

  test(`${browserName} an already verified number keeps the open chat without navigating or sending twice`, async () => {
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/" },
      { id: 2, active: false, status: "complete", url: "https://web.whatsapp.com/" },
    ]);
    assert.equal((await harness.connect()).ok, true);
    const result = await harness.command({ id: "number", type: "send_whatsapp",
      params: { to: "+919876543210", number: "919876543210", message: "Fixture only" } });
    assert.ok(result.ok, result.error);
    assert.deepEqual(harness.createdUrls, []);
    assert.equal(harness.tabs.find(tab => tab.id === 2).url, "https://web.whatsapp.com/");
    assert.deepEqual(harness.tabMessages.map(({ message }) => message.type), ["SIA_WA_READY", "SIA_WA_CHECK_NUMBER", "SIA_WA_SEND"]);
    assert.equal(harness.tabMessages[1].message.select, true);
    assert.equal(harness.tabMessages[1].message.number, "919876543210");
    assert.deepEqual(harness.reloaded, []);
    assert.equal(harness.updatedTabs.some(item => item.changes.url), false);
  });
  test(browserName + " never navigates or sends after failed or incomplete number verification", async () => {
    for (const checkResult of [
      { matches: false, occupied: false },
      { matches: false, canNavigate: true },
      { error: "Contact info did not match", canNavigate: true, matches: false, occupied: false },
    ]) {
      const harness = createBrowserActionHarness(browserName, [
        { id: 1, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/" },
        { id: 2, active: false, status: "complete", url: "https://web.whatsapp.com/" },
      ], { checkResult });
      await harness.connect();
      const result = await harness.command({ id: "blocked", type: "send_whatsapp",
        params: { to: "+1 202 555 0123", message: "Fixture only" } });
      assert.equal(result.ok, false);
      assert.deepEqual(harness.reloaded, []);
      assert.deepEqual(harness.createdUrls, []);
      assert.equal(harness.updatedTabs.some(item => item.changes.url), false);
      assert.equal(harness.tabMessages.some(item => item.message.type === "SIA_WA_SEND"), false);
      assert.equal(harness.tabs.find(tab => tab.id === 1).active, true);
    }
  });
  test(`${browserName} contact lookup opens one missing WhatsApp tab and never sends`, async () => {
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/" },
    ]);
    assert.equal((await harness.connect()).ok, true);
    for (const id of ["lookup-first", "lookup-again"]) {
      const result = await harness.command({ id, type: "resolve_whatsapp_contact", params: { candidates: ["Anuj"] } });
      assert.equal(result.ok, true, result.error);
      assert.equal(result.result.available, true);
      assert.equal(harness.tabs.find(tab => tab.active).id, 1);
    }
    assert.deepEqual(harness.createdUrls, ["https://web.whatsapp.com/"]);
    assert.deepEqual(harness.tabMessages.map(entry => entry.message.type),
      ["SIA_WA_READY", "SIA_WA_RESOLVE_CONTACT", "SIA_WA_READY", "SIA_WA_RESOLVE_CONTACT"]);
  });

  test(`${browserName} WhatsApp contact lookup repairs a missing page script in the existing tab`, async () => {
    const harness = createBrowserActionHarness(browserName, [
      { id: 1, active: true, status: "complete", url: "https://sia-production-b745073e.up.railway.app/" },
      { id: 2, active: false, status: "complete", url: "https://web.whatsapp.com/" },
    ], { missingWhatsAppScript: true });
    assert.equal((await harness.connect()).ok, true);

    const response = await harness.command({
      id: "resolve-contact-in-existing-whatsapp",
      type: "resolve_whatsapp_contact",
      params: { candidates: ["Anuj Singh hello", "Anuj Singh"] },
    });

    assert.equal(response.ok, true, response.error);
    assert.deepEqual(response.result, { contact: "Anuj Singh", ambiguous: false, matches: ["Anuj Singh"], available: true });
    assert.equal(harness.tabs.length, 2);
    assert.deepEqual(harness.createdUrls, []);
    assert.deepEqual(JSON.parse(JSON.stringify(harness.scriptInjections.map((item) => [item.target.tabId, item.files]))), [[2, ["whatsapp-content.js"]]]);
    assert.deepEqual(harness.tabMessages.map(({ tabId, message }) => [tabId, message.type]), [
      [2, "SIA_WA_READY"],
      [2, "SIA_WA_READY"],
      [2, "SIA_WA_RESOLVE_CONTACT"],
    ]);
    assert.deepEqual(harness.updatedTabs, [
      { tabId: 2, changes: { active: true } },
      { tabId: 1, changes: { active: true } },
    ], "contact lookup should briefly foreground the existing WhatsApp tab, then restore SIA");
    assert.equal(harness.tabs.find((tab) => tab.id === 1).active, true);
  });
}
