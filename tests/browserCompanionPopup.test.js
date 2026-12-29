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
  const elements = new Map(["version", "status", "session", "copy", "reconnect", "site", "site-access",
    "allow-all", "remove-all", "all-status", "access-message",
    "wa-phone", "wa-check", "wa-result", "wa-verify", "wa-find", "wa-text", "wa-receipts", "wa-summary"].map((id) => [id, makeElement()]));
  const calls = [];
  const api = {
    runtime: {
      getManifest() { return { version: "1.5.3", host_permissions: ["https://web.whatsapp.com/*"] }; },
      async sendMessage(message) {
        calls.push(message.type);
        if (message.type === "SIA_STATUS") return { connected: false };
        if (message.type === "SIA_RECONNECT") return browser.reconnectResult;
        throw new Error(`Unexpected runtime message: ${message.type}`);
      },
    },
    tabs: {
      async query() { return activeTab ? [activeTab] : []; },
      async sendMessage(id, message) {
        calls.push([id, message.type, message.number, message.select]);
        if (message.type === "SIA_WA_READY") return { ready: true, version: api.runtime.getManifest().version };
        if (message.type === "SIA_WA_CHECK_NUMBER") return { matches: true, source: "Contact info" };
        if (message.type === "SIA_WA_CHECK_NAME") return { matches: message.name === "Sam Lee", source: "chat title" };
        if (message.type === "SIA_WA_RECEIPTS") return { checked: 8, matching: 1, confirmed: 1, readable: 8 };
        throw new Error("Unexpected page request");
      },
    },
    permissions: browser.permissions || {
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
  test(browser.name + " grants both web schemes only on click and can revoke them without touching an individual grant", async () => {
    const granted = new Set(["https://example.com/*"]);
    const changes = [];
    const permissions = {
      async contains({ origins }) {
        return origins.every(origin => granted.has(origin) || granted.has(origin.split(":")[0] + "://*/*"));
      },
      async request({ origins }) {
        changes.push(["allow", ...origins]);
        for (const origin of origins) granted.add(origin);
        return true;
      },
      async remove({ origins }) {
        changes.push(["remove", ...origins]);
        for (const origin of origins) granted.delete(origin);
        return true;
      },
    };
    const { elements } = await loadPopup({ ...browser, permissions });
    const allow = elements.get("allow-all"), remove = elements.get("remove-all");
    assert.deepEqual(changes, []);
    assert.equal(allow.hidden, false);
    assert.equal(remove.hidden, true);
    assert.equal(elements.get("site-access").textContent, "Revoke access to this site");
    const pending = allow.onclick();
    // Browser permission requests must run in the original click handler.
    assert.deepEqual(changes, [["allow", "http://*/*", "https://*/*"]]);
    await Promise.all([pending, allow.onclick()]);
    assert.equal(allow.hidden, true);
    assert.equal(remove.hidden, false);
    assert.equal(elements.get("site-access").hidden, true);
    assert.match(elements.get("all-status").textContent, /All websites enabled/);
    const other = await loadPopup({ ...browser, permissions }, { url: "http://different.example/page" });
    assert.match(other.elements.get("site").textContent, /Allowed/);
    assert.equal(other.elements.get("allow-all").hidden, true);
    await remove.onclick();
    assert.deepEqual(changes, [["allow", "http://*/*", "https://*/*"], ["remove", "http://*/*", "https://*/*"]]);
    assert.equal(allow.hidden, false);
    assert.equal(remove.hidden, true);
    assert.equal(elements.get("site-access").hidden, false);
    assert.deepEqual([...granted], ["https://example.com/*"]);
  });

  test(browser.name + " denies, errors and partial approvals cannot display all-site success", async () => {
    const permissions = {
      async contains({ origins }) { return origins[0] === "https://*/*"; },
      async request() { return false; },
      async remove() { throw new Error("Denied"); },
    };
    const { elements } = await loadPopup({ ...browser, permissions }, { url: "edge://extensions/" });
    assert.equal(elements.get("site-access").hidden, true);
    assert.equal(elements.get("remove-all").hidden, false);
    assert.equal(elements.get("allow-all").hidden, false);
    await elements.get("allow-all").onclick();
    assert.match(elements.get("access-message").textContent, /declined/);
    await elements.get("remove-all").onclick();
    assert.match(elements.get("access-message").textContent, /could not change/);
    permissions.request = async () => true;
    await elements.get("allow-all").onclick();
    assert.match(elements.get("all-status").textContent, /HTTPS websites enabled only/);
    assert.equal(elements.get("allow-all").disabled, false);
    permissions.contains = async () => { throw new Error("unavailable"); };
    const unavailable = await loadPopup({ ...browser, permissions });
    assert.match(unavailable.elements.get("all-status").textContent, /Could not verify/);
    assert.equal(unavailable.elements.get("allow-all").hidden, true);
  });

  test(browser.name + " still supports granting a single origin and protects required integrations", async () => {
    const requests = [];
    const permissions = {
      async contains({ origins }) { return origins[0] === "https://web.whatsapp.com/*" || requests.includes(origins[0]); },
      async request({ origins }) { requests.push(...origins); return true; },
    };
    const { elements } = await loadPopup({ ...browser, permissions }, { url: "https://example.com/path?foo=bar" });
    await elements.get("site-access").onclick();
    assert.deepEqual(requests, ["https://example.com/*"]);
    assert.equal(elements.get("site-access").textContent, "Revoke access to this site");
    const required = await loadPopup({ ...browser, permissions }, { url: "https://web.whatsapp.com/" });
    assert.equal(required.elements.get("site-access").hidden, true);
    assert.match(required.elements.get("site").textContent, /Required/);
  });

  test(browser.name + " checks and finds numbers locally without a send command", async () => {
    const { elements, calls } = await loadPopup({ ...browser, reconnectResult: { connected: true } },
      { id: 23, url: "https://web.whatsapp.com/" });
    assert.equal(elements.get("wa-check").hidden, false);
    elements.get("wa-phone").value = "+1 (202) 555-0123";
    await elements.get("wa-verify").onclick();
    assert.match(elements.get("wa-result").textContent, /matched in Contact info/);
    await elements.get("wa-find").onclick();
    elements.get("wa-phone").value = "Sam Lee";
    await elements.get("wa-find").onclick();
    assert.match(elements.get("wa-result").textContent, /Name matched/);
    elements.get("wa-phone").value = "98765 43210";
    await elements.get("wa-verify").onclick();
    elements.get("wa-text").value = "Fixture only";
    await elements.get("wa-receipts").onclick();
    assert.match(elements.get("wa-summary").textContent, /8 outgoing checked. 1 matching. 1 with a sent/);
    assert.deepEqual(calls.slice(2), [
      [23, "SIA_WA_READY", undefined, undefined], [23, "SIA_WA_CHECK_NUMBER", "12025550123", false],
      [23, "SIA_WA_READY", undefined, undefined], [23, "SIA_WA_CHECK_NUMBER", "12025550123", true],
      [23, "SIA_WA_READY", undefined, undefined], [23, "SIA_WA_CHECK_NAME", undefined, true],
      [23, "SIA_WA_READY", undefined, undefined], [23, "SIA_WA_CHECK_NUMBER", "919876543210", false],
      [23, "SIA_WA_RECEIPTS", undefined, undefined],
    ]);
  });
  test(`${browser.name} companion popup automatically reconnects through an existing SIA tab`, async () => {
    const { elements, calls } = await loadPopup({
      ...browser,
      reconnectResult: { connected: true, sessionId: "existing-session" },
    });

    assert.deepEqual(calls, ["SIA_STATUS", "SIA_RECONNECT"]);
    assert.equal(elements.get("wa-check").hidden, true);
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
