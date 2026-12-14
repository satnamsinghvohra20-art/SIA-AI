const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const appSource = fs.readFileSync(path.join(__dirname, "../client/app.js"), "utf8");
const functionStart = appSource.indexOf("async function refreshDesktopPairStatus()");
const functionEnd = appSource.indexOf("\nfunction startDesktopPairStatusPolling()", functionStart);
assert.notEqual(functionStart, -1, "desktop pairing status function should exist");
assert.notEqual(functionEnd, -1, "desktop pairing status function should have a clear boundary");
const refreshFunction = appSource.slice(functionStart, functionEnd);

async function refreshWith({ status = 200, connected = false, pending = false, fetchError = null } = {}) {
  const desktopPairStatus = {
    hidden: false,
    textContent: pending ? "Run the one-time pairing command" : "This PC is connected to this SIA session.",
    dataset: { pairCommandActive: pending ? "true" : "false" },
  };
  const desktopPairBtn = { textContent: "PC connected", disabled: true };
  const context = {
    desktopPairStatus,
    desktopPairBtn,
    fetch: async () => {
      if (fetchError) throw fetchError;
      return { ok: status >= 200 && status < 300, status, json: async () => ({ connected }) };
    },
  };
  const result = await vm.runInNewContext(`${refreshFunction}\nrefreshDesktopPairStatus()`, context);
  return { result, desktopPairStatus, desktopPairBtn };
}

test("a disconnected desktop companion clears the stale connected message and re-enables pairing", async () => {
  const { result, desktopPairStatus, desktopPairBtn } = await refreshWith({ connected: false });

  assert.equal(result, false);
  assert.equal(desktopPairStatus.hidden, false);
  assert.match(desktopPairStatus.textContent, /companion is disconnected/);
  assert.equal(desktopPairBtn.textContent, "Pair this PC");
  assert.equal(desktopPairBtn.disabled, false);
});

test("a pending pairing command stays visible while SIA is waiting for the companion", async () => {
  const { result, desktopPairStatus, desktopPairBtn } = await refreshWith({ connected: false, pending: true });

  assert.equal(result, false);
  assert.equal(desktopPairStatus.textContent, "Run the one-time pairing command");
  assert.equal(desktopPairBtn.textContent, "Pair this PC");
  assert.equal(desktopPairBtn.disabled, false);
});

test("an expired SIA sign-in does not leave a stale connected badge or disabled pair button", async () => {
  const { result, desktopPairStatus, desktopPairBtn } = await refreshWith({ status: 401 });

  assert.equal(result, false);
  assert.match(desktopPairStatus.textContent, /sign-in is required/);
  assert.equal(desktopPairBtn.textContent, "Pair this PC");
  assert.equal(desktopPairBtn.disabled, false);
});

test("a temporary status request failure clears stale pairing state without hiding an active command", async () => {
  const disconnected = await refreshWith({ fetchError: new Error("network unavailable") });
  assert.match(disconnected.desktopPairStatus.textContent, /companion is disconnected/);
  assert.equal(disconnected.desktopPairBtn.disabled, false);

  const pending = await refreshWith({ pending: true, fetchError: new Error("network unavailable") });
  assert.equal(pending.desktopPairStatus.textContent, "Run the one-time pairing command");
});
