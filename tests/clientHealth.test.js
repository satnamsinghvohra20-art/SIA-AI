const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const client = fs.readFileSync("client/app.js", "utf8");
const code = client.slice(client.indexOf("function showMemorySyncStatus"), client.indexOf("setInterval(updateHiltronTelemetry"));
const sample = (percent, version, ageMs = 0) => {
  const measured = Date.parse("2025-05-06T01:02:03Z");
  return new Response(JSON.stringify({
    status: "healthy", processMemoryMB: 120, memoryDatabase: "connected",
    serverCpuPercent: percent, serverCpuSampleMs: 1000, serverCpuProcessorCount: 4,
    serverCpuMeasuredAt: new Date(measured).toISOString(),
  }), { headers: { "X-SIA-Sampled-At": String(measured + ageMs), "X-SIA-Client-Version": version } });
};

function load(health, sentinel = async () => new Response("{}")) {
  const ui = {};
  const document = {
    getElementById(id) { return ui[id] ||= { hidden: true }; },
    querySelector(selector) {
      assert.equal(selector, 'script[src^="app.js?v="]');
      return { getAttribute: () => "app.js?v=1.2.3" };
    },
  };
  let calls = 0;
  const context = {
    document, performance: { now: () => 120 }, AbortSignal,
    fetch(url) {
      if (url === "/api/sentinel/status") return sentinel();
      assert.equal(url, "/api/health");
      return Promise.resolve(health(calls++));
    },
  };
  vm.runInNewContext(code, context);
  return { ui, update: context.updateHiltronTelemetry };
}

test("health uses server time despite client clock skew and rejects stale or future CPU samples", async () => {
  const { ui, update } = load(i => sample(0.1, "1.2.3", [256, 30_001, -1][i]));
  await update();
  assert.equal(ui["hud-cpu"].textContent, "0.1%");
  assert.equal(ui["hud-server-status"].textContent, "ONLINE");
  assert.equal(ui["client-update-notice"].hidden, true);
  for (let i = 0; i < 2; i++) {
    await update();
    assert.equal(ui["hud-cpu"].textContent, "Measuring");
  }
});

test("a delayed status response cannot overwrite a newer update or CPU reading", async () => {
  let finish;
  const { ui, update } = load(i => i ? sample(4, "1.2.4") : new Promise(r => { finish = r; }));
  const early = update();
  await update();
  finish(sample(2, "1.2.3"));
  await early;
  assert.equal(ui["hud-cpu"].textContent, "4.0%");
  assert.equal(ui["client-update-notice"].hidden, false);
});

test("a slow Sentinel response does not delay the health or update indicator", async () => {
  let finish;
  const { ui, update } = load(() => sample(0, "1.2.4"), () => new Promise(r => { finish = r; }));
  const waiting = update();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui["hud-cpu"].textContent, "0.0%");
  assert.equal(ui["client-update-notice"].hidden, false);
  finish(new Response("{}"));
  await waiting;
});
