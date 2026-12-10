const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const voiceActivity = require("../client/voiceActivity");

test("voice activity detects quieter speech while retaining an adaptive noise floor", () => {
  assert.ok(Math.abs(voiceActivity.getThreshold(0.003) - 0.0045) < 1e-12);
  assert.equal(voiceActivity.isVoiceActive(0.005, 0.003), true);
  assert.equal(voiceActivity.isVoiceActive(0.002, 0.003), false);
  assert.equal(voiceActivity.isVoiceActive(0.008, 0.006), false);
});

test("voice activity threshold stays bounded and available before the main app script", () => {
  assert.equal(voiceActivity.getThreshold(1), 0.03);
  assert.equal(voiceActivity.getThreshold(Number.NaN), 0.003);

  const context = {};
  context.window = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "client", "voiceActivity.js"), "utf8"), context);
  assert.equal(typeof context.SiaVoiceActivity?.isVoiceActive, "function");

  const html = fs.readFileSync(path.join(__dirname, "..", "client", "index.html"), "utf8");
  assert.ok(html.indexOf("voiceActivity.js?v=1.0.0") < html.indexOf("app.js?v=2.7.10"));
});
