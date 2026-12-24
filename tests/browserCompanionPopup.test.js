const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function makeElement() {
  return {
    hidden: false,
    disabled: false,
    textContent: "",
    className: "",
    children: [],
    listeners: new Map(),
    replaceChildren(...children) { this.children = [...children]; },
    append(...children) { this.children.push(...children); },
    addEventListener(type, listener) { this.listeners.set(type, listener); },
  };
}

async function loadPopup(browser, activeTab = { id: 1, url: "https://example.com/" }) {
  const elements = new Map(["version", "status", "session", "copy", "reconnect", "site", "site-access"].map((id) => [id, makeElement()]));
  const calls = [];
  const api = {
    runtime: {
      getManifest() { return { version: "1.5.3" }; },
      async sendMessage(message) {
        calls.push(message.type);
        if (message.type === "SIA_STATUS") return { connected: false };
        if (message.type === "SIA_RECONNECT") return browser.reconnectResult;
        throw new Error(`Unexpected runtime message: ${message.type}`);
      },
    },
    tabs: {
      async query() { return activeTab ? [activeTab] : []; },
    },
    permissions: {
      async contains() { return true; },
      async remove() { return true; },
      async request() { return true; },
    },
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "browser-companion", browser.package, "popup.js"), "utf8");
  vm.runInNewContext(source, {
    browser: api,
    document: {
      getElementById(id) { return elements.get(id); },
      createElement(tagName) { return { tagName, textContent: "" }; },
    },
    navigator: { clipboard: { async writeText() {} } },
    URL,
    Promise,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { elements, calls };
}

for (const browser of [
  { name: "Edge", package: "edge" },
  { name: "Firefox", package: "firefox" },
]) {
  test(`${browser.name} companion popup automatically reconnects through an existing SIA tab`, async () => {
    const { elements, calls } = await loadPopup({
      ...browser,
      reconnectResult: { connected: true, sessionId: "existing-session" },
    });

    assert.deepEqual(calls, ["SIA_STATUS", "SIA_RECONNECT"]);
    assert.equal(elements.get("version").textContent, "Version 1.5.3");
    assert.equal(elements.get("status").textContent, "Connected to SIA.");
    assert.equal(elements.get("reconnect").hidden, true);
    assert.equal(elements.get("session").textContent, "Session ID for the Android companion:");
  });

  test(`${browser.name} companion popup leaves retry available when no SIA tab can reconnect`, async () => {
    const { elements, calls } = await loadPopup({
      ...browser,
      reconnectResult: { connected: false, error: "Open SIA in this browser and sign in before reconnecting." },
    }, null);

    assert.deepEqual(calls, ["SIA_STATUS", "SIA_RECONNECT"]);
    assert.equal(elements.get("version").textContent, "Version 1.5.3");
    assert.equal(elements.get("status").textContent, "Open SIA in this browser and sign in before reconnecting.");
    assert.equal(elements.get("reconnect").hidden, false);
  });
}
